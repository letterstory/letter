---
name: letter-agent-site
description: Add and deploy an Agent Site (Markdown twins, /ask, /mcp, discovery bundle) to a repository using @letterstory/letter, with optional Next.js middleware proxy setup.
---

# Letter Agent Site Skill (Codex)

Follow these steps to add an Agent Site to a repository using `@letterstory/letter`:

## 1. Initialize

Run in the repository root:

```bash
npx @letterstory/letter init --url https://<your-domain> --name "<Site Name>"
```

`letter.config.mjs` scans `docs`, `content`, `src/content`, `pages`, `src/pages`, `app`, `src/app`, and OpenAPI 3.x specs (`openapi.json` / `openapi.yaml` in repo root or `docs/`).
To expose OpenAPI `GET` endpoints as read-only MCP tool schemas, set `openApi: { registerGetTools: true }` in `letter.config.mjs`.

## 2. Build

```bash
npx @letterstory/letter build
```

Generates `.letter/dist/` containing Markdown twins, discovery files (`llms.txt`, `agents.md`, `openapi.json`, `/.well-known/mcp.json`, `/mcp/server-card`, `/.well-known/ai-catalog.json`, `/.well-known/poppy.json`), passages index, and `manifest.json`.

## 3. Check Drift

```bash
npx @letterstory/letter check
```

Verifies SHA-256 source-hash lineage and fails if any curated override in `agent-site/*.md` is stale.

## 4. Deploy

```bash
npx @letterstory/letter deploy
```

Publishes a zero-auth preview on Letter hosting and returns a claim link. Use `--target node|worker|vercel` for self-hosted bundles.

## 5. Optional Level 2: Next.js Middleware

If requested on a Next.js app, wire `createNextAgentSiteProxy` from `@letterstory/agent-site/next` in `middleware.ts`:

```ts
import { NextResponse, type NextRequest } from "next/server";
import { createNextAgentSiteProxy } from "@letterstory/agent-site/next";

const agentProxy = createNextAgentSiteProxy({
  agentOrigin: "https://letter.<your-domain>",
});

export async function middleware(request: NextRequest) {
  const proxied = await agentProxy(request);
  if (proxied) return proxied;
  return NextResponse.next();
}
```

Never touch or proxy private routes (`/api`, `/auth`, `/dashboard`, `/admin`, `/login`, `/oauth`, `/invite`). Pass additional private prefixes via `passthroughPrefixes` if the app defines custom private paths.
