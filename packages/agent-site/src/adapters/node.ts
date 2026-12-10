import http from "node:http";
import { createAgentSiteHandler, type RuntimeHandlerOptions } from "../runtime/handler.js";

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB

export interface NodeServerOptions extends RuntimeHandlerOptions {
  /** Maximum request body size in bytes before returning 413 (default: 1 MiB). */
  maxBodyBytes?: number;
}

/**
 * Standalone Node/Docker HTTP server adapter (`@letterstory/agent-site/node`).
 */
export function createNodeServer(options: NodeServerOptions): http.Server {
  const handle = createAgentSiteHandler(options);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;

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
        const declaredLength = Number(req.headers["content-length"]);
        if (Number.isFinite(declaredLength) && declaredLength > maxBodyBytes) {
          res.statusCode = 413;
          res.setHeader("content-type", "text/plain; charset=utf-8");
          res.end("Payload Too Large");
          req.resume();
          return;
        }
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.length;
          if (totalBytes > maxBodyBytes) {
            res.statusCode = 413;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Payload Too Large");
            req.destroy();
            return;
          }
          chunks.push(buf);
        }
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
