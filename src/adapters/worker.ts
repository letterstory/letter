import { createAgentSiteHandler, type RuntimeHandlerOptions } from "../runtime/handler.js";
import { createNextAgentSiteProxy, type NextProxyOptions } from "./next.js";

export type WorkerProxyOptions = NextProxyOptions;

/**
 * Cloudflare Worker export adapter (`@letterstory/letter/worker`).
 */
export function createWorkerHandler(options: RuntimeHandlerOptions): {
  fetch(request: Request): Promise<Response>;
} {
  const handle = createAgentSiteHandler(options);
  return {
    fetch(request: Request) {
      return handle(request);
    },
  };
}

/**
 * Opt-in Level 2 Cloudflare Worker proxy helper (`@letterstory/letter/worker`).
 * Delegates `/llms.txt`, `/ask`, `/mcp`, `*.md`, and `Accept: text/markdown` to the hosted Agent Site
 * and returns `null` to fall through to your Worker (e.g. a Blood Web `blood-worker.js` handler).
 */
export function createWorkerAgentSiteProxy(
  options: WorkerProxyOptions,
): (request: Request) => Promise<Response | null> {
  return createNextAgentSiteProxy(options);
}
