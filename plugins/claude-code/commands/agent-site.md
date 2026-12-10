---
description: Initialize, build, check, and deploy an Agent Site with @letterstory/letter (and optionally wire Next.js middleware)
---

Set up an Agent Site in the current repository using `@letterstory/letter`:

1. Inspect the repo to identify the site's production URL, name, framework (Next.js App/Pages Router, Astro, Docs/MDX), and any `openapi.json` / `openapi.yaml` specs.
2. Run `npx @letterstory/letter init --url <siteUrl> --name "<Site Name>"` (skip if `letter.config.mjs` already exists).
3. Run `npx @letterstory/letter build` and confirm pages + 7 discovery files are compiled into `.letter/dist`.
4. Run `npx @letterstory/letter check` to verify zero drift.
5. Run `npx @letterstory/letter deploy` to publish a zero-auth preview and report the preview URL and claim link back to the user.
6. If the user asks for first-party Next.js routing, wire `createNextAgentSiteProxy` from `@letterstory/agent-site/next` in `middleware.ts` without touching private routes (`/api`, `/auth`, `/dashboard`, `/admin`, `/login`, `/oauth`, `/invite`).
