# Letter Agent Site (Claude Code Plugin)

Set up, verify, and deploy an Agent Site for any web repository or live URL using [`@letterstory/letter`](https://github.com/letterstory/letter).

## What it builds

- Clean Markdown twins (`/pricing.md`, `Accept: text/markdown`) for every public page
- Grounded `/ask` endpoint that answers questions by quoting your pages with citations
- Streamable HTTP `/mcp` server with an `ask` tool (and optional read-only OpenAPI `GET` tools)
- Discovery files (`/llms.txt`, `/agents.md`, `/openapi.json`, `/.well-known/mcp.json`)

## Install

In Claude Code (v2.1.275+):

```
/plugin install letter-agent-site --marketplace letterstory/letter
```

Or from your shell:

```bash
claude plugin marketplace add letterstory/letter
claude plugin install letter-agent-site@letter
```

## Usage

In your website repository, run:

```
/letter-agent-site:agent-site
```

Or pass a live URL when there is no repository:

```
/letter-agent-site:agent-site https://example.com
```

By default, the skill runs Level 1 (hosted Agent Site: `init -> build -> test -> check -> deploy`) without changing your app's routing or middleware. Ask explicitly for Level 2 (first-party Next.js middleware via `createNextAgentSiteProxy`) or Level 3 (CI/CD auto-deploy).

## Requirements

- Node.js 20+ (runs `npx @letterstory/letter`)

## Links

- Documentation: https://docs.letter.dev
- Source & issues: https://github.com/letterstory/letter
- Privacy policy: https://app.letterstory.com/privacy
- License: MIT
