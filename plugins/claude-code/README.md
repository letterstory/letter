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

To see whether ChatGPT, Claude and Perplexity cite your site, and open the first fix as a pull request, run this in your website repository:

```
/letter-agent-site:start
```

It asks "What do you want first?" with Letter's four choices, then runs `npx @letterstory/letter init --focus <choice>`, logs in without blocking (`login --no-wait`, then `status --wait`) and opens the pull request with your own `gh`.

To set up an Agent Site, run:

```
/letter-agent-site:agent-site
```

Or pass a live URL when there is no repository:

```
/letter-agent-site:agent-site https://example.com
```

By default, the skill runs Level 1 (hosted Agent Site: `init -> build -> test -> check -> deploy`) without changing your app's routing or middleware. Ask explicitly for Level 2 (first-party Next.js middleware via `createNextAgentSiteProxy`) or Level 3 (CI/CD auto-deploy).

## Data sent off your machine

The plugin declares no connectors. These commands contact Letter's servers:

- `init` and crawl mode fetch your live site's public pages.
- `deploy` uploads the built Agent Site (public page text, Markdown twins, discovery files) to Letter hosting. Signed out, that is an unlisted preview link (`preview-<random>.letteraq.com`, `noindex`, listed nowhere). A public address (`<slug>.agents.letter.dev` or your own domain) needs a signed-in Letter account: claim the preview or run `letter login` first.
- `/ask` and `/mcp` on the hosted site answer agent questions from those pages.

Only public pages are sent; `noindex` pages and private routes (`/api`, `/auth`, `/dashboard`, `/admin`, `/login`, `/oauth`, `/invite`) are skipped. No personal data is read or stored. An unclaimed preview is deleted after 72 hours; a claimed site stays hosted until you delete it. Self-hosting (`deploy --target docker|node|worker|vercel`) sends nothing to Letter.

## Credentials

- **Your Letter key** (`letter login`, or `LETTER_API_KEY` in CI) is sent only to Letter's API at `app.letterstory.com`.
- **An Evidence key**, only if you set `evidence.apiKeyEnv` in `letter.config.mjs`: sent only to your Evidence URL (`evidence.letter.dev` by default), over HTTPS.
- **A model key** (OpenAI, Anthropic, OpenRouter or Typesafe), only if you run `letter keys set`: Letter receives it at `app.letterstory.com` and keeps it for your org so your Agent Site answers on it. It is read from the prompt, stdin, `--key`, or with `--from-env` from Letter's own variable (`LETTER_OPENAI_API_KEY`, `LETTER_ANTHROPIC_API_KEY`, `LETTER_OPENROUTER_API_KEY`, `LETTER_TYPESAFE_API_KEY`). The plugin never reads `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or any other tool's key.

## Requirements

- Node.js 20+ (runs `npx @letterstory/letter`)

## Links

- Documentation: https://docs.letter.dev
- Source & issues: https://github.com/letterstory/letter
- Privacy policy: https://app.letterstory.com/privacy
- License: MIT
