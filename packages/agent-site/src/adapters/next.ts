import { DEFAULT_PASSTHROUGH_PREFIXES } from "../config.js";

export interface NextProxyOptions {
  /** Upstream agent site origin, e.g. "https://letter.acme.com". */
  agentOrigin: string;
  /** Prefixes that always bypass the proxy and hit the main Next.js app. */
  passthroughPrefixes?: string[];
  /** Timeout in milliseconds before failing open to origin (default: 4000). */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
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
  const fetchFn = options.fetchImpl ?? fetch;

  return async (request: Request): Promise<Response | null> => {
    if (request.headers.get("x-letter-origin-fetch") === "1") return null;
    const url = new URL(request.url);
    const pathname = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");

    if (isPassthrough(pathname, prefixes)) return null;
    if (!shouldProxy(request, pathname)) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const targetUrl = `${origin}${url.pathname}${url.search}`;
      const headers = new Headers();
      for (const h of ["accept", "content-type", "user-agent", "accept-language"]) {
        const val = request.headers.get(h);
        if (val) headers.set(h, val);
      }
      headers.set("x-letter-origin-fetch", "1");

      const reqBody =
        request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();

      const upstream = await fetchFn(targetUrl, {
        method: request.method,
        headers,
        body: reqBody && reqBody.byteLength > 0 ? reqBody : undefined,
        redirect: "manual",
        signal: controller.signal,
      });

      if (!upstream.ok && upstream.status !== 304) return null;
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
