import { createAgentSiteHandler, type RuntimeHandlerOptions } from "../runtime/handler.js";

/**
 * Cloudflare Worker export adapter (`@letterstory/agent-site/worker`).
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
