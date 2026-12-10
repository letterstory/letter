---
name: letter-agent-site
description: Initialize, build, drift-check, and deploy an Agent Site with @letterstory/letter, plus optional Next.js middleware wiring via createNextAgentSiteProxy.
---

# Letter Agent Site Setup

Use this skill when adding an Agent Site (Markdown twins, grounded `/ask`, Streamable HTTP `/mcp`, and `llms.txt` / discovery bundle) to a web repository.

## Workflow

1. **Initialize configuration**
   Run in the repository root:
   ```bash
   npx @letterstory/letter init --url https://<your-domain> --name "<Site Name>"
   ```
   This creates `letter.config.mjs` in repo mode (`docs`, `content`, `src/content`, `pages`, `src/pages`, `app`, `src/app`, plus automatic `openapi.json` / `openapi.yaml` discovery).
   To auto-register read-only MCP tool schemas from OpenAPI `GET` endpoints, add `openApi: { registerGetTools: true }` to `letter.config.mjs`.

2. **Build the bundle**
   ```bash
   npx @letterstory/letter build
   ```
   Compiles `.letter/dist/` with Markdown twins, discovery files (`llms.txt`, `agents.md`, `openapi.json`, `/.well-known/mcp.json`, `/mcp/server-card`, `/.well-known/ai-catalog.json`, `/.well-known/poppy.json`), passages index, and `manifest.json` with SHA-256 `source_hashes`.

3. **Verify lineage and drift**
   ```bash
   npx @letterstory/letter check
   ```
   Ensures no curated overrides in `agent-site/*.md` are stale relative to their source files and no routes are unbuilt.

4. **Deploy (zero-auth preview + claim link)**
   ```bash
   npx @letterstory/letter deploy
   ```
   Deploys to Letter hosting with zero-auth preview and prints a permanent claim URL. For self-hosting, pass `--target node`, `--target worker`, or `--target vercel`.

## Optional Level 2: Next.js First-Party Middleware

Only wire `createNextAgentSiteProxy` when the user wants first-party agent content negotiation on their primary domain (in addition to `letter.<domain>`).

Install `@letterstory/agent-site` and wrap `middleware.ts` (or `proxy.ts`):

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

### Safety Rules
- **Never** proxy private or authenticated routes. `createNextAgentSiteProxy` automatically bypasses `/api`, `/auth`, `/dashboard`, `/admin`, `/login`, `/oauth`, `/invite`, and `/.well-known/oauth-authorization-server`. Add any app-specific private prefixes to `passthroughPrefixes`.
- Keep the proxy fail-open: if upstream times out or errors, `agentProxy` returns `null` so normal origin requests are unaffected.
- Do not modify existing auth or API middleware logic.
