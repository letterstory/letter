<p align="center">
  <img alt="Letter: your website, ready for agents" src=".github/assets/hero.svg" width="100%">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@letterstory/letter"><img alt="npm" src="https://img.shields.io/npm/v/@letterstory/letter?color=ff4a1c&label=npm"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-111111"></a>
  <a href="https://docs.letter.dev/"><img alt="Docs" src="https://img.shields.io/badge/docs-docs.letter.dev-111111"></a>
</p>

AI agents read your website before they recommend you. Letter gives them a version built for them: every page as clean Markdown, an `/ask` endpoint that answers with quotes from your own pages, an MCP server, and the discovery files agents look for.

It builds from your repo or from your public URL, and it runs anywhere. Host it free on Letter, or on your own servers.

## Quickstart

```bash
npx @letterstory/letter init https://acme.com
npx @letterstory/letter build
npx @letterstory/letter deploy
```

Inside your site's repo, run `init --url https://acme.com` instead. It reads your pages from the code (Markdown, MDX, Next.js, Astro, Blood Web, OpenAPI) and doesn't miss any that a crawl can't reach. If the repo has no public pages (a Shopify theme, a Worker, a login-only or browser-rendered app), `build` reads the live site instead. A live page whose HTML has almost no text (an app that renders in the browser) is read as a browser renders it when you're signed in with `letter login`; signed out, `build` warns about it instead.

Then link the Agent Site from your site, so agents find it. `install` prints what to add, for a repo or a site builder alike: a visually hidden first line in the layout, a footer link (with `/llms.txt` linked too) and a link plus ask line in `/llms.txt`, all in one prompt for your coding agent:

```bash
npx @letterstory/letter install --host <host from the deployed URL>
npx @letterstory/letter check --links --host <host from the deployed URL>   # which of the four placements your site carries
```

### Site builders and CMSs (no repo)

For Webflow, Framer, WordPress, Shopify, Squarespace, or Wix sites, `init https://acme.com` detects the builder (or asks how the site is built) and crawls your public site including `/sitemap.xml`:

```bash
npx @letterstory/letter init https://acme.com            # auto-detects builder, or pass --builder webflow
npx @letterstory/letter build
npx @letterstory/letter deploy
npx @letterstory/letter install                          # prints builder-specific install steps
npx @letterstory/letter install --builder wordpress --emit  # also writes .letter/wordpress/letter-agent-site.php
```

`deploy` gives you a live preview right away, with no account needed:

```
Deployed: https://preview-f6775c1d27.letteraq.com
Claim it to keep it: https://app.letterstory.com/agent-sites/claim?...
```

Claim it to keep it, then point `letter.acme.com` at it with one CNAME.

## What agents get

| Address | What it is |
|---|---|
| `/ask?q=…` | Answers a question by quoting your pages, with a link to each source. No AI key needed: hosted on Letter, 10,000 questions a month are free, or set your own key and every question runs on it. |
| `/mcp` | An MCP server (Streamable HTTP) with an `ask` tool. |
| `/pricing.md` | Every page as clean Markdown, without the nav, scripts and styling. |
| `/llms.txt` | The index agents read first. |
| `/agents.md` | How an agent should use this site. |
| `/openapi.json` | The API for `/ask`, plus your own API's read-only endpoints if you have an OpenAPI file. |
| `/.well-known/mcp.json` · `/mcp/server-card` · `/.well-known/ai-catalog.json` · `/.well-known/poppy.json` | Where agents look to find your MCP server. |
| WebMCP | The `ask` tool, registered for agents browsing the page. |

Every Agent Site has two formats. **Bot**, the default on a live address, is a plain page: the site's name, one line on asking with a GET to `/ask?q=`, each question with its answer and sources, and every page's Markdown as a link, with no script. **Human** is the designed page in your site's brand, the default on the preview link a deploy prints before you claim the site, and in `letter dev`. Add `?view=bot` or `?view=human` to any address to get either one.

## Set it up from your coding agent

**Claude Code**

```
/plugin install letter-agent-site --marketplace letterstory/letter
```

Then run `/letter-agent-site:agent-site` in your site's repo. On older versions, run `/plugin marketplace add letterstory/letter` first, then `/plugin install letter-agent-site@letter`.

**Codex**

```bash
codex plugin marketplace add letterstory/letter
codex plugin add letter-agent-site@letter
```

Then ask Codex: `Set up an Agent Site for this repo and deploy it.` (Or install the standalone skill directly into `~/.agents/skills/letter-agent-site` from `plugins/codex/skills/letter-agent-site`.)

The agent writes the config, builds, checks what it built and deploys. It doesn't change your app unless you ask for level 2 or 3.

## Three ways to run it

| | What it does | Changes your app? |
|---|---|---|
| **1. Hosted** (default) | The Agent Site lives at `letter.acme.com`. | No |
| **2. On your own domain** | Next.js middleware serves `/llms.txt`, `/ask`, `/mcp` and the `.md` pages on `acme.com` itself. | Adds `middleware.ts` |
| **3. Always up to date** | A CI step rebuilds and deploys on every release. | Adds one CI job |

Level 2 in Next.js:

```ts
// middleware.ts
import { createNextAgentSiteProxy } from "@letterstory/letter/next";

const agentSite = createNextAgentSiteProxy({ agentOrigin: "https://letter.acme.com" });

export async function middleware(request: Request) {
  return (await agentSite(request)) ?? undefined;
}
```

Level 2 in a Cloudflare Worker (including [`blood-web`](https://github.com/anomalyco/blood-web) `blood-worker.js` sites):

```ts
// worker.js
import { createWorkerAgentSiteProxy } from "@letterstory/letter/worker";

const agentSite = createWorkerAgentSiteProxy({ agentOrigin: "https://letter.acme.com" });

export default {
  async fetch(request, env, ctx) {
    return (await agentSite(request)) ?? handleBloodWorker(request, env, ctx);
  },
};
```

Level 2 serves `/llms.txt` from the Agent Site instead of your own file, so your own `llms.txt` (and the Agent Site link line in it) is no longer served. Keep the footer link, and the head link, on your pages.

Level 3 in CI:

```bash
npx @letterstory/letter ci   # writes .github/workflows/letter-agent-site.yml (or pass --ci to `letter init`)
```

Set `LETTER_API_KEY` in your GitHub Actions secrets so every push rebuilds and deploys automatically.

`deploy` never uploads a model key from your environment. It reads only Letter's own variables, never another tool's key: if it finds `LETTER_OPENAI_API_KEY`, `LETTER_ANTHROPIC_API_KEY`, `LETTER_OPENROUTER_API_KEY` or `LETTER_TYPESAFE_API_KEY` and your org has no key for that provider, it prints the `letter keys set` line to run; pass `--use-env-key` to set it.

## Host it yourself

```bash
npx @letterstory/letter deploy --target node     # or docker, worker (Cloudflare), vercel
```

`--target node` builds `.letter/dist` and writes `letter-server.mjs` beside your config (once: a file already there is kept). Start it:

```bash
npm install @letterstory/letter
PORT=4321 node letter-server.mjs   # serves /, /llms.txt, /ask and /mcp
```

`--target docker` writes the same server into `.letter/docker/` with a Dockerfile.

Adapters ship in the package: `@letterstory/letter/node`, `/worker`, `/vercel` and `/next`. Events (what agents read and ask) go to the store you pick: `/stores/jsonl`, `/stores/sqlite`, `/stores/postgres` or `/stores/clickhouse`. Hosted on Letter, you see them in the Letter app for free.

## How it stays accurate

1. Each site has one source: your repo or your public URL.
2. Every built page records a hash of the source it came from.
3. Pages you write by hand in `agent-site/*.md` record what they were based on. When that source changes, `letter check` flags them as stale. Nothing is overwritten.
4. `/ask` only quotes text that is on your pages today. If your pages don't answer a question, it says so.

## Commands

| Command | What it does |
|---|---|
| `letter init [url] [--ci]` | Writes `letter.config.mjs`. With a URL it crawls the site; with `--url` or nothing it reads your repo. Pass `--ci` to also add the GitHub Action workflow. |
| `letter ci` | Writes `.github/workflows/letter-agent-site.yml` to rebuild and deploy on push. |
| `letter build` | Builds the Agent Site into `.letter/dist`. |
| `letter dev` | Runs it locally on port 4321. |
| `letter test "question"` | Asks the built site a question. |
| `letter check` | Flags hand-written pages whose source changed. |
| `letter deploy [--target …]` | Deploys to Letter, or builds for Node, Docker, Cloudflare or Vercel. |
| `letter connect [host]` | Connects your own domain and checks its DNS and certificate. |
| `letter login` | Signs in (browser, `--device` or `--key`). |
| `letter keys` | Which model key your hosted Agent Site answers on. `letter keys set openai` (or `anthropic`, `openrouter`, `typesafe`: answers with quotes from your sources only) reads the key from stdin, a hidden prompt, `--from-env` (`LETTER_OPENAI_API_KEY` etc.) or `--key`; `letter keys remove <provider>` takes it off. |

## Configuration

`letter init` writes this for you:

```js
// letter.config.mjs
export default {
  name: "Acme",
  siteUrl: "https://acme.com",
  agentHost: "letter.acme.com",
  source: "repo",          // or "crawl"
  overridesDir: "agent-site",
  outDir: ".letter/dist",
};
```

### The page

Opening an Agent Site in a browser shows a page in your own look: `letter build` reads your homepage's colours,
fonts, button, logo and nav, and writes what it found to `.letter/dist/brand.json`. Set any field under `brand:`
to change it; what you set always wins.

```js
brand: {
  colors: { bg: "#08090a", ink: "#f7f8f8", accent: "#5e6ad2", button: { bg: "#e5e5e6", ink: "#08090a", radius: "999px" } },
  fonts: { heading: { family: "Inter", weight: 600 }, body: { family: "Inter" } },
  logo: { src: "https://acme.com/logo.svg" },
  nav: [{ text: "Pricing", href: "https://acme.com/pricing" }],
  cta: { text: "Sign up", href: "https://acme.com/signup" },
},
```

A strong colour behind your homepage's main heading becomes `colors.hero`, the band behind the ask box; set
`hero: null` to turn it off. A font the page can't load (self-hosted without CORS, or licensed) is drawn in the
closest Google Font after your own family name.

`brand: false` uses the plain default look.

## Which Letter package do I need?

This repository is **`@letterstory/letter`**, the open-source Agent Site package. Letterstory also maintains separate packages and MCP servers for the hosted platform:

| Package / CLI | MCP endpoint | What it does | Docs |
|---|---|---|---|
| **`@letterstory/letter`** (`letter`, this repo) | `https://letter.<yourdomain>/mcp` (public, per-site) | Open-source Agent Site compiler, CLI, runtime, and edge adapters. | [docs.letter.dev](https://docs.letter.dev) |
| **`@letterstory/letterpress`** (`letterpress`) | `https://app.letterstory.com/api/letterpress/mcp` (authenticated) | Letterpress terminal agent that plans site changes, builds in a cloud sandbox, and opens PRs. | [Letterpress docs](https://app.letterstory.com/docs/letterpress) |
| **`@letterstory/cli`** (`letterstory`, `phantom`) | `https://app.letterstory.com/api/mcp` (authenticated) | Authenticated platform CLI and MCP for managing your Letterstory account, sites, Visitors, Evidence, and Phantom blogs. | [Platform docs](https://app.letterstory.com/docs) |

## Development

```bash
npm install
npm test
```

Requires Node 20 or later. Issues and pull requests are welcome.

## License

MIT
