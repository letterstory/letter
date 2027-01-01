# Letter Agent Site (Codex Plugin)

Set up, verify, and deploy an Agent Site for any web repository or live URL using [`@letter-dev/letter`](https://github.com/thelettercompany/letter).

## What it builds

- Clean Markdown twins (`/pricing.md`, `Accept: text/markdown`) for every public page
- Grounded `/ask` endpoint that answers questions by quoting your pages with citations
- Streamable HTTP `/mcp` server with an `ask` tool (and optional read-only OpenAPI `GET` tools)
- Discovery files (`/llms.txt`, `/agents.md`, `/openapi.json`, `/.well-known/mcp.json`)

## Tools (no account needed)

- `check_agent_readiness(url)`: a score, a tier and the fixes that help most.
- `create_agent_site_preview(url)`: a 72-hour preview Agent Site built from the site's public pages, with a claim link to keep it.

Served from `https://app.letter.dev/api/agent-site-mcp`. Only public pages are read; nothing touches the site, its repo or its DNS.

## Install

From the Codex CLI (recommended):

```bash
codex plugin marketplace add thelettercompany/letter
codex plugin add letter-agent-site@letter
```

Or install the standalone skill without a marketplace:

```bash
git clone --depth 1 https://github.com/thelettercompany/letter /tmp/letter
mkdir -p ~/.agents/skills && cp -r /tmp/letter/plugins/codex/skills/letter-agent-site ~/.agents/skills/letter-agent-site
```

## Usage

To see whether ChatGPT, Claude and Perplexity cite your site, and open the first fix as a pull request, ask Codex in your website repository:

```
$letter-start check whether AI assistants cite this site
```

It asks "What do you want first?" with Letter's four choices, then runs `npx @letter-dev/letter init --focus <choice>`, logs in without blocking (`login --no-wait`, then `status --wait`) and opens the pull request with your own tools.

To set up an Agent Site, ask Codex:

```
$letter-agent-site set up an Agent Site for this repo and deploy it
```

By default, the skill runs Level 1 (hosted Agent Site: `init -> build -> test -> check -> deploy`) without changing your app's routing or middleware. Ask explicitly for Level 2 (first-party Next.js middleware via `createNextAgentSiteProxy`) or Level 3 (CI/CD auto-deploy).

## Requirements

- Node.js 20+ (runs `npx @letter-dev/letter`)

## Links

- Documentation: https://docs.letter.dev
- Source & issues: https://github.com/thelettercompany/letter
- Privacy policy: https://app.letter.dev/privacy
- Terms of service: https://app.letter.dev/terms
- License: MIT
