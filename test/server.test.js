'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

function talk(messages) {
  const input = messages.map((m) => JSON.stringify(m)).join('\n') + '\n';
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'index.js')], { input, encoding: 'utf8' });
  return r.stdout.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } };

test('handshake, tool list, a block page and an error dressed as 200', () => {
  const out = talk([
    init,
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'check_page', arguments: { html: '<title>Just a moment...</title>Checking your browser', status: 200 } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_api', arguments: { body: '{"error":"rate limit exceeded"}', status: 200 } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'check_url', arguments: { url: 'ftp://example.com/' } } },
    { jsonrpc: '2.0', id: 6, method: 'nope' },
  ]);
  assert.deepStrictEqual(out.map((m) => m.id), [1, 2, 3, 4, 5, 6]);
  assert.strictEqual(out[0].result.protocolVersion, '2025-06-18');
  assert.deepStrictEqual(out[1].result.tools.map((t) => t.name), ['check_url', 'check_page', 'check_api']);
  assert.strictEqual(out[2].result.structuredContent.verdict, 'challenge');
  assert.strictEqual(out[3].result.structuredContent.verdict, 'rate_limited');
  assert.strictEqual(out[4].result.isError, true);
  assert.strictEqual(out[5].error.code, -32601);
});

test('an unknown protocol version gets the latest one', () => {
  const out = talk([{ ...init, params: { ...init.params, protocolVersion: '1999-01-01' } }]);
  assert.strictEqual(out[0].result.protocolVersion, '2025-11-25');
});
