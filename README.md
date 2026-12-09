<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/benchmarked-hq/falseok/main/assets/hero-dark.svg">
    <img src="https://raw.githubusercontent.com/benchmarked-hq/falseok/main/assets/hero-light.svg" alt="falseok: catch the 200 OK that isn't" width="880">
  </picture>
</p>

# falseok-mcp

**Your agent fetched a page. Was it the page, or a captcha?**

An MCP server that gives AI agents one question they keep getting wrong: is this web page (or API answer) the real
content, or a block page, captcha, login wall, consent page, "not found" page or empty shell that came back
`200 OK`? It runs [falseok](https://github.com/benchmarked-hq/falseok) locally: no account, no key, nothing sent
anywhere except the one request `check_url` makes when you ask it to.

<!-- mcp-name: website.benchmarked/falseok -->

## Install

Any MCP client that starts local servers (Node 18 or newer):

```json
{
  "mcpServers": {
    "falseok": {
      "command": "npx",
      "args": ["-y", "falseok-mcp"]
    }
  }
}
```

VS Code (`.vscode/mcp.json`):

```json
{
  "servers": {
    "falseok": { "type": "stdio", "command": "npx", "args": ["-y", "falseok-mcp"] }
  }
}
```

## Tools

| tool | what it judges | arguments |
|---|---|---|
| `check_page` | an HTML page the agent already has | `html`, optional `url`, `final_url`, `status`, `headers`, `expect`, `allow` |
| `check_api` | a JSON answer the agent already has | `body`, optional `url`, `status`, `headers`, `expect`, `expect_keys`, `empty_is_error`, `expect_more` |
| `check_url` | fetches an address once (plain GET, no browser) and judges the answer | `url`, optional `expect`, `allow` |

Every tool answers with one line and the full result as JSON:

```text
challenge (high confidence) -> stop: cf-just-a-moment (title: "Just a moment...")
{
  "verdict": "challenge",
  "action": "stop",
  "confidence": "high",
  "vendor": "Cloudflare",
  ...
}
```

- `verdict`: `ok`, `challenge`, `captcha`, `rate_limited`, `login_wall`, `consent_wall`, `soft_block`, `soft_404`,
  `empty_shell`, `http_error`, `not_html`, or `missing_content` (only with `expect`).
- `action`: what to do next: `keep`, `retry`, `backoff`, `render_js`, `stop`, `drop`, `decompress`.
- `confidence`: `high` can be acted on; `medium` and `low` deserve a second look.

`expect` is the strongest hint you can give: the texts a good page holds (`["Add to cart"]`). A page that looks fine
but holds none of them is `missing_content` instead of `ok`. All verdicts, signals and what they mean:
[falseok docs](https://github.com/benchmarked-hq/falseok/blob/main/docs/verdicts.md).

## What it does not do

It recognises blocks; it never tries to get around them. `check_url` sends one honest request
(`User-Agent: falseok-mcp/<version>`), so a site may answer it differently than your own browser or scraper: to judge
what you already fetched, pass it to `check_page` or `check_api`. Pages that need JavaScript to show anything come
back as `empty_shell` with the action `render_js`. Limits of the detection: [limits](https://github.com/benchmarked-hq/falseok/blob/main/docs/limits.md).

## Also

- Python and JavaScript library and command line: [falseok](https://github.com/benchmarked-hq/falseok)
- In CI: [falseok-action](https://github.com/benchmarked-hq/falseok-action) fails the build when a scraper starts saving block pages.

MIT licence. Made by [Benchmarked](https://benchmarked.website).
