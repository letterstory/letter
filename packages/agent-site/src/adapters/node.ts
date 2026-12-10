import http from "node:http";
import { createAgentSiteHandler, type RuntimeHandlerOptions } from "../runtime/handler.js";

/**
 * Standalone Node/Docker HTTP server adapter (`@letterstory/agent-site/node`).
 */
export function createNodeServer(options: RuntimeHandlerOptions): http.Server {
  const handle = createAgentSiteHandler(options);

  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || options.bundle.manifest.agentHost;
      const url = `http://${host}${req.url || "/"}`;
      const headers = new Headers();
      for (const [key, val] of Object.entries(req.headers)) {
        if (Array.isArray(val)) headers.set(key, val.join(", "));
        else if (val !== undefined) headers.set(key, val);
      }

      let body: Buffer | undefined;
      if (req.method && req.method !== "GET" && req.method !== "HEAD") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        body = Buffer.concat(chunks);
      }

      const webReq = new Request(url, {
        method: req.method,
        headers,
        body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      });

      const webRes = await handle(webReq);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => res.setHeader(key, value));
      const buf = Buffer.from(await webRes.arrayBuffer());
      res.end(buf);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end(err instanceof Error ? err.message : "Internal Server Error");
    }
  });
}
