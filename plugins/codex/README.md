# Letter Agent Site (Codex Plugin)

Set up, verify, and deploy an Agent Site for any web repository or live URL using [`@letterstory/letter`](https://github.com/letterstory/letter).

## What it builds

- Clean Markdown twins (`/pricing.md`, `Accept: text/markdown`) for every public page
- Grounded `/ask` endpoint that answers questions by quoting your pages with citations
- Streamable HTTP `/mcp` server with an `ask` tool (and optional read-only OpenAPI `GET` tools)
- Discovery files (`/llms.txt`, `/agents.md`, `/openapi.json`, `/.well-known/mcp.json`)

## Install

From the Codex CLI (recommended):

```bash
codex plugin marketplace add letterstory/letter
codex plugin add letter-agent-site@letter
```

Or install the standalone skill without a marketplace:

```bash
git clone --depth 1 https://github.com/letterstory/letter /tmp/letter
mkdir -p ~/.agents/skills && cp -r /tmp/letter/plugins/codex/skills/letter-agent-site ~/.agents/skills/letter-agent-site
```

## Usage

In your website repository, ask Codex:

```
$letter-agent-site set up an Agent Site for this repo and deploy a preview
```

By default, the skill runs Level 1 (hosted Agent Site: `init -> build -> test -> check -> deploy`) without changing your app's routing or middleware. Ask explicitly for Level 2 (first-party Next.js middleware via `createNextAgentSiteProxy`) or Level 3 (CI/CD auto-deploy).

## Requirements

- Node.js 20+ (runs `npx @letterstory/letter`)

## Links

- Documentation: https://docs.letter.dev
- Source & issues: https://github.com/letterstory/letter
- Privacy policy: https://app.letterstory.com/privacy
- Terms of service: https://app.letterstory.com/terms
- License: MIT
