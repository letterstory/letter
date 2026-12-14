import { DEFAULT_PASSTHROUGH_PREFIXES } from "../config.js";

export interface NextProxyOptions {
  /** Upstream agent site origin, e.g. "https://letter.acme.com". */
  agentOrigin: string;
  /** Prefixes that always bypass the proxy and hit the main Next.js app. */
  passthroughPrefixes?: string[];
  /** Timeout in milliseconds before failing open to origin (default: 4000). */
  timeoutMs?: number;
  /** Maximum request body size in bytes for proxied POSTs (default: 1 MiB). */
  maxBodyBytes?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_MAX_PROXY_BODY_BYTES = 1024 * 1024;

async function readBoundedBody(request: Request, maxBodyBytes: number): Promise<Uint8Array | "too_large"> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBodyBytes) return "too_large";
  const cloned = request.clone();
  if (!cloned.body) return new Uint8Array(0);
  const reader = cloned.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBodyBytes) {
      // Do not await cancel() on a tee'd clone: it can block waiting for the unread original branch.
      void reader.cancel().catch(() => {});
      reader.releaseLock();
      return "too_large";
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const PROXY_EXACT_PATHS = new Set([
  "/llms.txt",
  "/agents.md",
  "/openapi.json",
  "/.well-known/mcp.json",
  "/mcp/server-card",
  "/.well-known/ai-catalog.json",
  "/.well-known/poppy.json",
  "/ask",
  "/mcp",
]);

function isPassthrough(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function shouldProxy(request: Request, pathname: string): boolean {
  if (PROXY_EXACT_PATHS.has(pathname)) return true;
  if (pathname.endsWith(".md")) return true;
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("text/markdown")) return true;
  return false;
}

/**
 * Opt-in Level 2 Next.js middleware helper.
 * Returns a Response when handled by the Agent Site, or `null` to fall through to origin.
 */
export function createNextAgentSiteProxy(options: NextProxyOptions): (request: Request) => Promise<Response | null> {
  const origin = options.agentOrigin.replace(/\/+$/, "");
  const prefixes = options.passthroughPrefixes ?? DEFAULT_PASSTHROUGH_PREFIXES;
  const timeoutMs = options.timeoutMs ?? 4000;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_PROXY_BODY_BYTES;
  const fetchFn = options.fetchImpl ?? fetch;

  return async (request: Request): Promise<Response | null> => {
    if (request.headers.get("x-letter-origin-fetch") === "1") return null;
    const url = new URL(request.url);
    const pathname = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");

    if (isPassthrough(pathname, prefixes)) return null;
    if (!shouldProxy(request, pathname)) return null;

    let reqBody: Uint8Array | undefined;
    if (request.method !== "GET" && request.method !== "HEAD") {
      const bounded = await readBoundedBody(request, maxBodyBytes);
      if (bounded === "too_large") {
        return new Response("Payload Too Large", { status: 413 });
      }
      if (bounded.byteLength > 0) reqBody = bounded;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const targetUrl = `${origin}${url.pathname}${url.search}`;
      const headers = new Headers();
      for (const h of [
        "accept",
        "content-type",
        "user-agent",
        "accept-language",
        "signature",
        "signature-input",
        "signature-agent",
        "mcp-session-id",
        "mcp-protocol-version",
        "last-event-id",
      ]) {
        const val = request.headers.get(h);
        if (val) headers.set(h, val);
      }
      const forwardedHost = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
      if (forwardedHost) headers.set("x-forwarded-host", forwardedHost);
      headers.set("x-letter-origin-fetch", "1");

      const upstream = await fetchFn(targetUrl, {
        method: request.method,
        headers,
        body: reqBody ? (reqBody as BodyInit) : undefined,
        redirect: "manual",
        signal: controller.signal,
      });

      const isProtocolRoute = pathname === "/mcp" || pathname === "/ask";
      const preserveStatus =
        upstream.ok ||
        upstream.status === 304 ||
        upstream.status === 405 ||
        (isProtocolRoute && (upstream.status === 400 || upstream.status === 413 || upstream.status === 429));
      if (!preserveStatus) return null;
      const outHeaders = new Headers(upstream.headers);
      // fetch() transparently decompresses the response body, so drop stale encoding/length headers.
      outHeaders.delete("content-encoding");
      outHeaders.delete("content-length");
      outHeaders.delete("transfer-encoding");
      outHeaders.set("x-letter-served", "1");
      outHeaders.set("vary", "Accept, Accept-Encoding");
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    } catch {
      // Fail open to customer origin on any timeout or network error.
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}
