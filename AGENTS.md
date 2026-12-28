# AGENTS.md

`@letterstory/letter` builds an **Agent Site** from a repo or a public URL: every page as Markdown, a grounded `/ask`, a Streamable HTTP `/mcp` server and the discovery files agents read (`llms.txt`, `agents.md`, `openapi.json`, `.well-known/*`). Docs: <https://docs.letter.dev>. Product: <https://letter.dev>.

## Install and run checks

Needs Node 20 or later.

```bash
npm ci
npm run typecheck   # tsc --noEmit
npm test            # builds to dist/, then runs test/*.test.mjs with node --test
```

CI runs exactly these two. Run both before opening a pull request. `npm test` sets `LETTER_BRAND_FETCH=0` and `LETTER_PAGE_FETCH=0`, so tests make no network calls; keep it that way.

Try the CLI from a checkout after `npm run build`:

```bash
node bin/letter.mjs init https://acme.com   # or: init --url https://acme.com inside a site's repo
node bin/letter.mjs build                   # writes .letter/dist
node bin/letter.mjs dev                     # serves it on http://localhost:4321
node bin/letter.mjs test "How much does it cost?"
```

`deploy` uploads the build to Letter (an unlisted preview works signed out; claiming a public address needs an account), so don't run it while testing a change.

## Where things live

| Path | What it is |
|---|---|
| `src/` | The library, in TypeScript, compiled to `dist/` (never edit `dist/`). |
| `src/sources/` | Reads a site: `repo.ts` (Markdown, MDX, Next.js, Astro), `crawl.ts` (a public URL), `openapi.ts`, `brand.ts`. |
| `src/runtime/` | What a built site answers: `ask.ts`, `mcp.ts`, `handler.ts`. |
| `src/adapters/` | Where it runs: `node`, `worker` (Cloudflare), `vercel`, `next` (middleware). |
| `src/stores/` | Where events go: `jsonl`, `sqlite`, `postgres`, `clickhouse`. |
| `lib/cli.mjs`, `bin/letter.mjs` | The `letter` command. |
| `test/` | `node:test` suites (`*.test.mjs`) and `test/fixtures/`. |
| `skills/` | Skills for coding agents. Each has a `SKILL.md` with a `name` and a `description` that says when to use it. |
| `plugins/claude-code/`, `plugins/codex/` | The Claude Code and Codex plugins that set an Agent Site up for a user's repo. |
| `.claude-plugin/` | `plugin.json` for this repo's own skills, and `marketplace.json` listing the Claude Code plugin. |
| `.agents/plugins/` | `marketplace.json` listing the Codex plugin. |

## Conventions

- `/ask` may only quote text that is on the site's pages today. Never make it answer from anything else.
- Hand-written pages in a site's `agent-site/*.md` are never overwritten by a build; `letter check` flags them as stale instead.
- Add or change a test in `test/` with every behaviour change. Use `test/fixtures/` rather than the network.
- Use Conventional Commit subjects (`feat(cli): …`, `fix(crawl): …`).

## Using Letter on another site

If you are here to set Letter up on a different site rather than change this repo, install a plugin instead of reading the source:

- Claude Code: `/plugin install letter-agent-site --marketplace letterstory/letter`
- Codex: `codex plugin marketplace add letterstory/letter`, then `codex plugin add letter-agent-site@letter`
