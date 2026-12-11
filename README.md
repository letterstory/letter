# Letter (`@letterstory/letter`)

Open-source CLI and Agent Site framework for building and hosting agent-native websites — clean Markdown twins, grounded `/ask` Q&A, a Streamable HTTP `/mcp` server, WebMCP tools, Letter visitor analytics (`lettervisit.com/v.js`), and standard discovery files (`llms.txt`, `agents.md`, `openapi.json`, `/.well-known/mcp.json`, `/mcp/server-card`, `/.well-known/ai-catalog.json`, `/.well-known/poppy.json`).

Host anywhere (Cloudflare Workers, Vercel, Node/Docker) with your own LLM key and event store, or run `letter deploy` to host free on Letter (`letter.<domain>`).

## Quickstart

```bash
# In your site repo (repo-native extraction, zero scrape loss):
npx @letterstory/letter init
npx @letterstory/letter build
npx @letterstory/letter dev
npx @letterstory/letter deploy          # free Letter hosting (zero-auth preview + claim link)

# Or from any live public URL:
npx @letterstory/letter init https://acme.com
npx @letterstory/letter build
npx @letterstory/letter deploy --target node
```

## Packages

- **`packages/cli` (`@letterstory/letter`):** Standalone zero-dependency ESM CLI exposing the `letter` binary (`init`, `build`, `dev`, `deploy`, `connect`, `test`, `check`, `login`).
- **`packages/agent-site` (`@letterstory/agent-site`):** Zero-dependency TypeScript core — config schema, repo-native extractors (Markdown/MDX, Next.js App & Pages Router, Astro, OpenAPI 3.x + optional read-only `GET` MCP tools), public-URL crawler, anti-drift content-hash compiler, Letter visitor script loader (`visitorKey`), grounded `/ask` + `/mcp` runtime, and subpath adapters (`/next`, `/worker`, `/vercel`, `/node`, `/stores/jsonl`, `/stores/sqlite`, `/stores/postgres`, `/stores/clickhouse`).

## Coding Agent Plugins

Install the bundled skill/plugin to let Claude Code or Codex run `init -> build -> check -> deploy` (and optional fail-open Next.js `createNextAgentSiteProxy` middleware wiring):

**Claude Code** (2.1.275 or later), inside Claude Code:

```
/plugin install letter-agent-site --marketplace letterstory/letter
```

Older versions: `/plugin marketplace add letterstory/letter`, then `/plugin install letter-agent-site@letter`. Then run `/agent-site` in your site's repo.

**Codex:**

```bash
git clone --depth 1 https://github.com/letterstory/letter /tmp/letter
mkdir -p ~/.agents/skills && cp -r /tmp/letter/plugins/codex ~/.agents/skills/letter-agent-site
```

Restart Codex, then ask `$letter-agent-site set up an Agent Site for this repo and deploy it`. For one repo only, copy into `.agents/skills/letter-agent-site` there instead.

## Integration Levels (1–3)

- **Level 1 — Hosted Agent Site (default):** Creates `letter.config.mjs`, builds, drift-checks, and deploys the Agent Site to Letter hosting (instant preview at `preview-<id>.letteraq.com`, then `letter.<domain>` after claiming + CNAME). Never touches app middleware or routing.
- **Level 2 — First-Party Proxy (opt-in):** Wires `createNextAgentSiteProxy` from `@letterstory/agent-site/next` into `middleware.ts` with private-path exclusions so `/llms.txt`, `/agents.md`, `/ask`, `/mcp`, and `.md` twins serve directly on your primary domain (`acme.com`).
- **Level 3 — CI / Build Hook (opt-in):** Adds `npx @letterstory/letter build && npx @letterstory/letter check && npx @letterstory/letter deploy` to your CI/CD workflow (with `LETTER_API_KEY`) so repo-native content updates automatically on every release.

## Anti-Drift Contract

1. Each site declares one primary source (`repo` or `crawl`) in `letter.config.mjs`.
2. Every compiled page records SHA-256 `source_hashes` in `.letter/dist/manifest.json`.
3. Curated overrides (`agent-site/*.md`) record `based_on_hashes` and are flagged `stale` by `letter check` whenever an underlying source changes — never silently overwritten.
4. Grounded `/ask` verifies citations against current passage text and refuses unsupported claims.

## Development

```bash
npm install
npm test
```
