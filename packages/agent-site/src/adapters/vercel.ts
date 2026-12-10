import { createAgentSiteHandler, type RuntimeHandlerOptions } from "../runtime/handler.js";

/**
 * Vercel Edge / Web Standard Route Handler adapter (`@letterstory/agent-site/vercel`).
 */
export function createVercelHandler(options: RuntimeHandlerOptions): (request: Request) => Promise<Response> {
  return createAgentSiteHandler(options);
}
