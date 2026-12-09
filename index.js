#!/usr/bin/env node
'use strict';
// falseok-mcp: an MCP server (stdio, JSON-RPC 2.0, one message per line) that asks falseok whether a web page or an
// API answer is the real thing or a block, a login wall, a "not found" page or an empty shell dressed as 200 OK.
// No dependency besides falseok itself; the protocol part is small enough to write out.

const falseok = require('falseok');
const PKG = require('./package.json');

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BYTES = 5 * 1024 * 1024;   // what check_url reads at most
const FETCH_MS = 20000;
const UA = `falseok-mcp/${PKG.version} (+https://github.com/benchmarked-hq/falseok-mcp)`;
const VERDICTS = ['ok', 'not_html', 'challenge', 'captcha', 'rate_limited', 'login_wall', 'consent_wall', 'soft_block',
  'soft_404', 'empty_shell', 'http_error', 'missing_content'];
const CATEGORIES = ['challenge', 'captcha', 'rate_limited', 'login_wall', 'consent_wall', 'soft_block', 'soft_404'];

const RESULT_NOTE = 'Returns one JSON object: verdict (' + VERDICTS.join(', ') + '), action (keep, retry, backoff, ' +
  'render_js, stop, drop, decompress), confidence (high, medium, low), reason, the signals that fired, title, ' +
  'text_length, retry_after. High confidence can be acted on; medium or low deserve a second look.';

const EXPECT = {
  type: 'array', items: { type: 'string' },
  description: 'Texts a good answer contains (any one of them is enough). An answer that looks fine but holds none of ' +
    'them gets the verdict missing_content. Example: ["Add to cart"] for a product page.',
};
const ALLOW = {
  type: 'array', items: { type: 'string', enum: CATEGORIES },
  description: 'Categories you accept as fine, e.g. ["login_wall"] when the page is meant to sit behind a login.',
};
const HEADERS = {
  type: 'object', additionalProperties: { type: 'string' },
  description: 'The response headers you got, as {"name": "value"}. Some anti-bot services mark a block only there.',
};
const STATUS = { type: 'integer', minimum: 100, maximum: 599, description: 'The HTTP status you got.' };
const URL_IN = { type: 'string', description: 'The address you asked for.' };
const FINAL = { type: 'string', description: 'The address you ended up at after redirects.' };

const TOOLS = [
  {
    name: 'check_url',
    title: 'Check a URL',
    description: 'Fetch a web address once (a plain GET, no browser, no JavaScript) and say whether the answer is ' +
      'real content or a block page, captcha, login wall, consent page, "not found" page or empty shell, even when ' +
      'the server says 200 OK. JSON answers are checked as API responses. Your own browser or scraper may get a ' +
      'different answer from the same site; to judge what you already fetched, use check_page or check_api. ' +
      RESULT_NOTE,
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string', description: 'An http or https address.' }, expect: EXPECT, allow: ALLOW },
      required: ['url'], additionalProperties: false,
    },
    annotations: { title: 'Check a URL', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: 'check_page',
    title: 'Check an HTML page',
    description: 'Say whether an HTML page you already fetched is real content or a block page, captcha, login ' +
      'wall, consent page, "not found" page or empty shell dressed as 200 OK. Pass the url and status when you have ' +
      'them: redirects to a sign-in or home page and error statuses are strong signals. ' + RESULT_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        html: { type: 'string', description: 'The page source, as received.' },
        url: URL_IN, final_url: FINAL, status: STATUS, headers: HEADERS, expect: EXPECT, allow: ALLOW,
      },
      required: ['html'], additionalProperties: false,
    },
    annotations: { title: 'Check an HTML page', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'check_api',
    title: 'Check a JSON API answer',
    description: 'Say whether a JSON answer is the data or an error, block or empty result dressed as 200 OK (for ' +
      'example {"error": "rate limited"} with status 200, or an empty list where items were expected). ' + RESULT_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'The response body, as received.' },
        url: URL_IN, status: STATUS, headers: HEADERS, expect: EXPECT,
        expect_keys: {
          type: 'array', items: { type: 'string' },
          description: 'Dotted paths that must exist and not be null, e.g. ["data.items", "items.0.id"].',
        },
        empty_is_error: { type: 'boolean', description: 'Treat an empty answer ([], {}, {"data": []}) as empty_shell instead of a low-confidence ok.' },
        expect_more: { type: 'boolean', description: 'The previous page of this list said there was more: an answer with no items is then suspect.' },
      },
      required: ['body'], additionalProperties: false,
    },
    annotations: { title: 'Check a JSON API answer', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

function options(a) {
  const o = {};
  if (a.url != null) o.url = String(a.url);
  if (a.final_url != null) o.finalUrl = String(a.final_url);
  if (a.status != null) o.status = a.status;
  if (a.headers != null) o.headers = a.headers;
  if (Array.isArray(a.expect) && a.expect.length) o.expect = a.expect.map(String);
  if (Array.isArray(a.allow) && a.allow.length) o.allowCategories = a.allow;
  return o;
}

function apiOptions(a) {
  const o = options(a);
  delete o.allowCategories;
  if (Array.isArray(a.expect_keys) && a.expect_keys.length) {
    o.expect = o.expect ? { any: o.expect, keys: a.expect_keys.map(String) } : { keys: a.expect_keys.map(String) };
  }
  if (a.empty_is_error) o.emptyIsError = true;
  if (a.expect_more) o.expectMore = true;
  return o;
}

function looksJson(type, bytes) {
  if (/\bjson\b/i.test(type || '')) return true;
  if (/html|xml/i.test(type || '')) return false;
  let i = 0;
  while (i < bytes.length && i < 64 && (bytes[i] === 0x20 || bytes[i] === 0x0a || bytes[i] === 0x0d || bytes[i] === 0x09)) i++;
  return bytes[i] === 0x7b || bytes[i] === 0x5b;   // { or [
}

async function readCapped(res) {
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size >= MAX_BYTES) { await reader.cancel().catch(() => {}); break; }
  }
  const out = new Uint8Array(Math.min(size, MAX_BYTES));
  let at = 0;
  for (const p of parts) {
    const take = Math.min(p.length, out.length - at);
    out.set(p.subarray(0, take), at);
    at += take;
    if (at >= out.length) break;
  }
  return out;
}

async function checkUrl(a) {
  let u;
  try { u = new URL(String(a.url)); } catch { throw new UserError('url is not a valid address'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new UserError('url must start with http:// or https://');
  let res;
  try {
    res = await fetch(u.href, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_MS),
      headers: { 'user-agent': UA, accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
    });
  } catch (e) {
    const why = e && e.name === 'TimeoutError' ? `no answer within ${FETCH_MS / 1000} s` : String((e && e.cause && e.cause.message) || (e && e.message) || e);
    throw new UserError(`could not fetch the address: ${why}`);
  }
  const bytes = await readCapped(res);
  const o = options(a);
  o.url = u.href;
  o.finalUrl = res.url || u.href;
  o.status = res.status;
  o.headers = res.headers;
  if (looksJson(res.headers.get('content-type'), bytes)) {
    delete o.allowCategories;
    return Object.assign(falseok.checkApi(bytes, o), { checked_as: 'api', status: res.status, final_url: o.finalUrl });
  }
  return Object.assign(falseok.checkPage(bytes, o), { checked_as: 'page', status: res.status, final_url: o.finalUrl });
}

class UserError extends Error {}

async function callTool(name, a) {
  if (!a || typeof a !== 'object') a = {};
  if (name === 'check_url') {
    if (typeof a.url !== 'string') throw new UserError('url is required');
    return checkUrl(a);
  }
  if (name === 'check_page') {
    if (typeof a.html !== 'string') throw new UserError('html is required');
    return falseok.checkPage(a.html, options(a));
  }
  if (name === 'check_api') {
    if (typeof a.body !== 'string') throw new UserError('body is required');
    return falseok.checkApi(a.body, apiOptions(a));
  }
  return null;
}

function summary(r) {
  let line = `${r.verdict} (${r.confidence} confidence) -> ${r.action}`;
  if (r.reason) line += `: ${r.reason}`;
  return line;
}

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  if (method === 'initialize') {
    const asked = params && params.protocolVersion;
    return {
      protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'falseok', title: 'falseok', version: PKG.version },
      instructions: 'Use these tools when a scraped page or API answer may be a block, captcha, login wall, ' +
        '"not found" page or empty shell even though the status said 200 OK. check_page and check_api judge what ' +
        'you already fetched; check_url fetches once with a plain request.',
    };
  }
  if (method === 'ping') return {};
  if (method === 'tools/list') return { tools: TOOLS };
  if (method === 'tools/call') {
    const name = params && params.name;
    if (!TOOLS.some((t) => t.name === name)) throw Object.assign(new Error(`unknown tool: ${name}`), { code: -32602 });
    try {
      const r = await callTool(name, params.arguments);
      const plain = JSON.parse(JSON.stringify(r));
      return {
        content: [{ type: 'text', text: summary(plain) + '\n' + JSON.stringify(plain, null, 2) }],
        structuredContent: plain,
        isError: false,
      };
    } catch (e) {
      if (!(e instanceof UserError) && !(e instanceof TypeError) && !(e instanceof RangeError)) throw e;
      return { content: [{ type: 'text', text: String(e.message || e) }], isError: true };
    }
  }
  if (!isRequest) return undefined;   // notifications (initialized, cancelled, ...) need no answer
  throw Object.assign(new Error(`method not found: ${method}`), { code: -32601 });
}

function send(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

async function onLine(line) {
  line = line.trim();
  if (!line) return;
  let msg;
  try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); return; }
  if (Array.isArray(msg)) { for (const m of msg) await onOne(m); return; }
  await onOne(msg);
}

async function onOne(msg) {
  if (!msg || typeof msg !== 'object' || typeof msg.method !== 'string') {
    if (msg && msg.id != null && (msg.result !== undefined || msg.error !== undefined)) return;   // a reply to us: none expected
    send({ jsonrpc: '2.0', id: (msg && msg.id) ?? null, error: { code: -32600, message: 'invalid request' } });
    return;
  }
  const isRequest = msg.id !== undefined && msg.id !== null;
  try {
    const result = await handle(msg);
    if (isRequest) send({ jsonrpc: '2.0', id: msg.id, result: result === undefined ? {} : result });
  } catch (e) {
    if (isRequest) send({ jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: String(e.message || e) } });
    else process.stderr.write(`falseok-mcp: ${e && e.stack || e}\n`);
  }
}

if (require.main === module) {
  if (process.argv.includes('--version')) { process.stdout.write(PKG.version + '\n'); process.exit(0); }
  let buf = '';
  let chain = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      chain = chain.then(() => onLine(line));
    }
  });
  process.stdin.on('end', () => { chain = chain.then(() => onLine(buf)).then(() => process.exit(0)); });
}

module.exports = { handle, TOOLS };
