---
name: agent-site
description: Set up, build, drift-check, and deploy an Agent Site (Markdown twins, grounded /ask, Streamable HTTP /mcp, and llms.txt discovery) for a web repository or live URL using @letterstory/letter, with optional Next.js first-party middleware and CI setup.
---

# Letter Agent Site Setup

Use this skill when adding an Agent Site (Markdown twins, grounded `/ask`, Streamable HTTP `/mcp`, and `llms.txt` / discovery bundle) to a web repository, or to a live site URL (passed in `$ARGUMENTS` or provided by the user) when there is no repo.

Always run the CLI as `npx @letterstory/letter`. Bare `npx letter` is an unrelated package.

## Integration Levels (1–3)

- **Level 1 — Hosted Agent Site (default):** Run steps 1–7 below (`init -> build -> test -> check -> deploy`) to host on Letter: first an unlisted preview link (`preview-<random>.letteraq.com`), then, once a signed-in Letter account claims it, a public address (`<slug>.agents.letter.dev` or a custom `letter.<domain>` CNAME). Never modifies application source files, middleware, or routing.
- **Level 2 — First-Party Proxy (opt-in):** Wire `createNextAgentSiteProxy` into `middleware.ts` so `/llms.txt`, `/agents.md`, `/ask`, `/mcp`, and `.md` twins serve directly on the primary domain.
- **Level 3 — CI / Build Hook (opt-in):** Add `npx @letterstory/letter build && npx @letterstory/letter check && npx @letterstory/letter deploy` to the repo's CI/CD workflow (using `LETTER_API_KEY`) so the Agent Site updates automatically on every release.

## Workflow (Level 1 — Default)

1. **Find the site's production URL and name**
   If the user passed a URL in `$ARGUMENTS` and there is no site repo in the current directory, use crawl mode in step 2. Otherwise read the production URL and name from the repo: Next.js `metadataBase` or a `SITE` constant in `app/layout.*` / `src/app/layout.*`, Astro `site` in `astro.config.*`, `homepage` in `package.json`, or the README. If the repo only has a starter placeholder (`example.com`), ask the user for their domain instead of guessing.

2. **Initialize configuration**
   Skip if `letter.config.mjs` already exists (unless switching between repo and crawl mode with `--force`).
   In a repo:
   ```bash
   npx @letterstory/letter init --url https://<your-domain> --name "<Site Name>"
   ```
   With no repo (Webflow, Framer, WordPress, Shopify, Squarespace, Wix, or custom), crawl the live site instead:
   ```bash
   npx @letterstory/letter init https://<your-domain>
   ```
   Always pass the URL (as above) or `--url`: that is the Agent Site `init`, unchanged since 0.9. A bare `init` with neither is Letter's onboarding door; inside an agent it exits with code 2 and asks "What do you want first?" (see the `start` skill, and "Exit code 2" below). `init --focus agents` is the door's own Agent Site path: it runs the AI visibility check, writes `letter.visibility.json`, and writes `letter.config.mjs` the same way when there isn't one.
   `init` probes the live site to detect the builder (or pass `--builder webflow|framer|wordpress|shopify|squarespace|wix|custom`). Step 7 links the Agent Site from the site (`--emit` on `install` writes a drop-in WordPress MU-plugin).
   Repo mode auto-detects the public web app across root apps, subfolder apps (e.g. `landing/`, `web/`, `site/`), and npm/yarn/pnpm workspace monorepos (`apps/*`, `packages/*`), supporting Next.js App & Pages Router (`app`, `src/app`, `pages`, `src/pages`), Astro, Remix/React Router (`app/routes`), SvelteKit (`src/routes`), Vite SPAs, static HTML, and pure `docs`/`content` repos, and finds `openapi.json` / `openapi.yaml`. In a monorepo with multiple web apps, pass `--app <subdir>` to target a specific app. To expose OpenAPI `GET` endpoints as read-only MCP tools, add `openApi: { registerGetTools: true }` to `letter.config.mjs`.

3. **Build and review the pages**
   ```bash
   npx @letterstory/letter build
   ```
   List what was built:
   ```bash
   node -e "for (const p of require('./.letter/dist/manifest.json').pages) console.log(p.route)"
   ```
   Compare the built routes with the site's public pages (its sitemap or nav):
   - Repo mode resolves local imported components and skips `noindex` and standard private/auth routes (`/api`, `/auth`, `/dashboard`, `/admin`, `/login`, `/oauth`, `/invite`).
   - If key pages are still missing (for example, CMS-driven routes) or any internal/draft/unlisted route appears, switch directly to crawl mode — set `source: "crawl"` in `letter.config.mjs` so existing settings (`agentHost`, `overridesDir`, `visitorKey`) are preserved (only use `npx @letterstory/letter init https://<your-domain> --force` if starting from a fresh default config) — or narrow `contentDirs` before deploying. Do not edit application source files to filter routes. Everything deployed is public.

4. **Test locally**
   ```bash
   npx @letterstory/letter test "<a question the site answers>"
   ```
   Prints the grounded answer and citations. `npx @letterstory/letter dev` serves `/ask` and `/mcp` at `http://127.0.0.1:4321`.

5. **Verify lineage and drift**
   ```bash
   npx @letterstory/letter check
   ```

6. **Deploy (unlisted preview link + claim link)**
   ```bash
   npx @letterstory/letter deploy
   ```
   Signed out, `deploy` makes an unlisted preview: a random address only the user is given, marked `noindex`, listed nowhere. Publishing at a public address takes a signed-in Letter account: the user claims the preview (or runs `letter login` first). Report the preview link and claim link to the user. Tell them:
   - Share the preview link only with people who should see it. It lasts 72 hours unless claimed. Do not claim it for them.
   - Markdown twins, discovery files (`llms.txt`, `agents.md`, `/.well-known/mcp.json`), grounded `/ask`, and Streamable HTTP `/mcp` all work immediately on the preview URL.
   - Claiming signs them in to Letter; the site then gets a hosted live URL (`*.agents.letter.dev`), and they can run `npx @letterstory/letter connect letter.<domain>` to attach a custom domain via CNAME to `cname.letteraq.com`.

   For self-hosting, pass `--target docker`, `--target node`, `--target worker`, or `--target vercel`.

7. **Link the Agent Site from the site**
   Agents only find the Agent Site if the site points to it. After `deploy`, in the site's repository (any mode), run:
   ```bash
   npx @letterstory/letter install --host <host from the deployed URL>
   ```
   Follow the coding-agent prompt it prints, exactly, on a new branch. It adds three things: a visually hidden first line in the shared layout, a footer link (with `/llms.txt` linked from the footer too) and a link plus ask line in `/llms.txt`. Change nothing else. Open a pull request; do not deploy the site.
   After the pull request is merged and the site deployed, run `npx @letterstory/letter check --links --host <host from the deployed URL>` and report which placements it found.
   Without a repo (Webflow, Framer, WordPress, Shopify, Squarespace, Wix), the same command prints the builder's own steps for each of the three.

8. **Letter visitor script (`lettervisit.com/v.js`)**
   When authenticated (via `letter login` or `LETTER_API_KEY`), `deploy` and `connect` print the site's Letter visitor script loader and publishable key (`lv_pub_...`).
   - Set `visitorKey: "<lv_pub_...>"` in `letter.config.mjs` (or pass `--visitor-key <lv_pub_...>` to `init`) so compiled Agent Site HTML includes it.
   - Check the repo's root HTML/layout (`app/layout.*`, `src/app/layout.*`, `pages/_document.*`, `index.html`, or Astro layout) for `lettervisit.com/v.js`. If it is not already installed, report the printed `<script>` snippet and ask before editing the app's root layout (Level 1 default setup does not modify application source files unless the user explicitly asks).
   - On an unclaimed preview, there is no `lv_pub_...` key yet — tell the user that claiming the preview provides their Letter visitor script.

9. **Model key (hosted only, optional)**
   Letter answers the first 10,000 `/ask` and `/mcp` questions a month free. With the org's own key set, every question runs on it from the first, with no monthly limit: `npx @letterstory/letter keys set <openai|anthropic|openrouter|typesafe>` (signed in; pipe the key in or paste it at the prompt rather than `--key`, so it stays out of shell history). `letter keys` shows which are set; `letter keys remove <provider>` removes one. The key is sent to Letter (`app.letterstory.com`) and kept for the org's Agent Site. `--from-env` reads only Letter's own variable (`LETTER_OPENAI_API_KEY`, `LETTER_ANTHROPIC_API_KEY`, `LETTER_OPENROUTER_API_KEY`, `LETTER_TYPESAFE_API_KEY`), never `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Never pass `--use-env-key` or `--from-env` on your own, and never copy another tool's key into a `LETTER_*` variable for the user.

## Optional Level 2: Next.js First-Party Middleware

Only wire `createNextAgentSiteProxy` when the user asks for agent content on their primary domain. `agentOrigin` must already serve the site (claimed, CNAME live); until then the proxy fails open and does nothing.

It serves `/llms.txt`, `/agents.md`, `/openapi.json`, `/ask`, `/mcp`, `/.well-known/mcp.json`, every `*.md` path and any request with `Accept: text/markdown` from the Agent Site. If the app already serves any of those paths itself (its own `openapi.json` or `llms.txt`), tell the user before wiring. It does not switch on User-Agent; agent crawlers that don't send `Accept: text/markdown` still get HTML.

Install `@letterstory/letter`. If there is no `middleware.ts` (or `proxy.ts`), create:

```ts
import { NextResponse, type NextRequest } from "next/server";
import { createNextAgentSiteProxy } from "@letterstory/letter/next";

const agentProxy = createNextAgentSiteProxy({
  agentOrigin: "https://letter.<your-domain>",
});

export async function middleware(request: NextRequest) {
  const proxied = await agentProxy(request);
  if (proxied) return proxied;
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpg|jpeg|gif|webp|svg|ico|css|js|woff2?)$).*)"],
};
```

If one exists, keep it and its `config` and add the two `agentProxy` lines inside the existing function, before any catch-all rewrite. Redirects in `next.config.*` run before middleware, so a redirect on `/mcp` or `/ask` hides them.

### Safety Rules
- **Never** proxy private or authenticated routes. The proxy bypasses `/api`, `/auth`, `/dashboard`, `/admin`, `/login`, `/oauth`, `/invite`, `/.well-known/oauth-authorization-server` and `/.well-known/acme-challenge`. Read the existing middleware for every other signed-in or staff prefix and pass the full list as `passthroughPrefixes` (it replaces the defaults, so include them).
- Keep the proxy fail-open: on timeout or error `agentProxy` returns `null` and the app serves the request.
- Do not modify existing auth or API middleware logic.

## Exit code 2

Since 1.0, a command that needs an answer from the user exits with code 2 and prints JSON on stdout, for example `{"needs":"focus","question":"What do you want first?","choices":[...]}` from a bare `init`, `{"needs":"url","question":"Production URL?"}` when only a preview or localhost address was found, or `{"needs":"login",...}` when a login still waits on the browser. It is not a failure: ask the user the `question` (the focus choices word for word: Get found on Google and AI · See who visits · Edit pages with ⌘L · Make my site agent-ready), then run the command again with the answer (`--focus <id>`, `--url https://…`, or `status --wait`). Inside an agent, log in with `npx @letterstory/letter login --no-wait`, show the user the code and link, then run `npx @letterstory/letter status --wait` (100 seconds at most). Other codes: 3 limit reached, 4 site unreachable, 5 offline; each error prints one `Next:` line to follow.
