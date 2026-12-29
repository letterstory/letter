import type { CompiledBundle } from "../compiler.js";
import type { EventStore } from "../stores/interface.js";
import { answerQuestion, formatNlwebResponse, type AskSynthesizer } from "./ask.js";
import { handleMcpRequest } from "./mcp.js";
import { DESIGNED_PAGE, homePage, PLAIN_PAGE } from "../home.js";

const DISCOVERY_CONTENT_TYPES: Record<string, string> = {
  "/llms.txt": "text/plain; charset=utf-8",
  "/agents.md": "text/markdown; charset=utf-8",
  "/openapi.json": "application/json; charset=utf-8",
  "/.well-known/mcp.json": "application/json; charset=utf-8",
  "/mcp/server-card": "application/mcp-server-card+json; charset=utf-8",
  "/.well-known/ai-catalog.json": "application/ai-catalog+json; charset=utf-8",
  "/.well-known/poppy.json": "application/json; charset=utf-8",
  "/sitemap.xml": "application/xml; charset=utf-8",
};

export interface RuntimeHandlerOptions {
  bundle: CompiledBundle;
  eventStore?: EventStore;
  synthesizer?: AskSynthesizer;
  actionHandlers?: Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
  /**
   * Serve this site as its preview (`letter dev`): the human format by default. Off for a self-hosted site, which
   * defaults to the bot format (home.ts). `?view=bot` and `?view=human` pick either one.
   */
  preview?: boolean;
}

function acceptQuality(acceptHeader: string, target: string): number {
  let best = 0;
  for (const part of acceptHeader.toLowerCase().split(",")) {
    const segments = part.trim().split(";").map((s) => s.trim());
    const mediaType = segments[0];
    if (mediaType !== target) continue;
    let q = 1;
    for (const param of segments.slice(1)) {
      if (param.startsWith("q=")) {
        const parsed = Number.parseFloat(param.slice(2));
        if (Number.isFinite(parsed)) q = Math.max(0, Math.min(1, parsed));
      }
    }
    if (q > best) best = q;
  }
  return best;
}

function wantsMarkdown(request: Request): boolean {
  const accept = request.headers.get("accept") ?? "";
  return acceptQuality(accept, "text/markdown") > 0;
}

function prefersMarkdownOverJson(request: Request, defaultJson: boolean): boolean {
  const accept = request.headers.get("accept") ?? "";
  const mdQ = acceptQuality(accept, "text/markdown");
  const jsonQ = acceptQuality(accept, "application/json");
  if (mdQ === 0 && jsonQ === 0) return !defaultJson;
  if (mdQ === jsonQ) return !defaultJson;
  return mdQ > jsonQ;
}

export function createAgentSiteHandler(options: RuntimeHandlerOptions): (request: Request) => Promise<Response> {
  const { bundle, eventStore, synthesizer, actionHandlers, preview = false } = options;
  const pageByRoute = new Map(bundle.manifest.pages.map((p) => [p.route, p]));
  const pageByMarkdownPath = new Map(bundle.manifest.pages.map((p) => [p.markdownPath, p]));

  return async (request: Request): Promise<Response> => {
    const start = Date.now();
    const url = new URL(request.url);
    const pathname = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");

    const emitRead = (status: number, representation: string) => {
      void eventStore?.recordRead({
        host: url.hostname || bundle.manifest.agentHost,
        path: pathname,
        status,
        userAgent: request.headers.get("user-agent") ?? "",
        representation,
        latencyMs: Date.now() - start,
        timestamp: new Date().toISOString(),
      });
    };

    // 0. Health check
    if (pathname === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
      return Response.json(
        { ok: true },
        {
          status: 200,
          headers: {
            "x-letter-served": "1",
            "cache-control": "no-store",
          },
        },
      );
    }

    // Every crawler may read an Agent Site, and is told where its pages are listed. Not a read: crawlers ask before a visit.
    if (pathname === "/robots.txt" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(`User-agent: *\nAllow: /\n\nSitemap: https://${bundle.manifest.agentHost}/sitemap.xml\n`, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "x-letter-served": "1",
          "cache-control": "public, max-age=300",
        },
      });
    }

    // 1. Discovery artifacts
    if (pathname in DISCOVERY_CONTENT_TYPES) {
      const fileKey = pathname.replace(/^\//, "");
      const content = bundle.files[fileKey];
      if (content !== undefined) {
        emitRead(200, "discovery");
        return new Response(content, {
          status: 200,
          headers: {
            "content-type": DISCOVERY_CONTENT_TYPES[pathname],
            "x-letter-served": "1",
            "cache-control": "public, max-age=300",
          },
        });
      }
    }

    // 2. Grounded /ask (GET ?q=... or POST NLWeb JSON)
    if (pathname === "/ask") {
      let question = "";
      let isPost = request.method === "POST";
      if (isPost) {
        try {
          const body = (await request.json()) as { query?: { text?: string } | string; question?: string };
          question =
            typeof body.query === "string"
              ? body.query
              : body.query?.text ?? body.question ?? "";
        } catch {
          return Response.json({ error: "Invalid JSON body" }, { status: 400 });
        }
      } else {
        question = url.searchParams.get("q") ?? url.searchParams.get("question") ?? "";
      }

      const result = await answerQuestion({ question, passages: bundle.passages, synthesizer });
      void eventStore?.recordConversation({
        host: url.hostname || bundle.manifest.agentHost,
        door: isPost ? "ask_nlweb" : "ask_http",
        questionOrTool: question,
        outcome: result.outcome,
        answerFrom: result.answerFrom,
        citations: result.citations.map((c) => c.canonicalUrl),
        latencyMs: result.latencyMs,
        userAgent: request.headers.get("user-agent") ?? "",
        timestamp: new Date().toISOString(),
      });

      if (prefersMarkdownOverJson(request, isPost)) {
        return new Response(result.answer, {
          status: 200,
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "x-letter-served": "1",
            "vary": "Accept",
          },
        });
      }
      return Response.json(formatNlwebResponse(question, result), {
        status: 200,
        headers: { "x-letter-served": "1", "vary": "Accept" },
      });
    }

    // 3. Streamable HTTP /mcp
    if (pathname === "/mcp") {
      if (request.method !== "POST") {
        return new Response("Method Not Allowed", {
          status: 405,
          headers: {
            allow: "POST",
            "x-letter-served": "1",
          },
        });
      }
      return handleMcpRequest({
        request,
        manifest: bundle.manifest,
        passages: bundle.passages,
        eventStore,
        synthesizer,
        actionHandlers,
      });
    }

    // 4. Explicit Markdown twin (/index.md or /<route>.md)
    if (pathname.endsWith(".md")) {
      const targetRoute = pathname === "/index.md" ? "/" : pathname.slice(0, -3);
      const entry = pageByRoute.get(targetRoute) ?? pageByMarkdownPath.get(`pages${pathname}`);
      if (entry && bundle.files[entry.markdownPath] !== undefined) {
        emitRead(200, "markdown");
        return new Response(bundle.files[entry.markdownPath], {
          status: 200,
          headers: {
            "content-type": "text/markdown; charset=utf-8",
            "x-letter-served": "1",
            "x-letter-representation": "markdown",
            "link": `<${entry.canonicalUrl}>; rel="canonical"`,
            "vary": "Accept, Accept-Encoding",
          },
        });
      }
    }

    // 5. Content-negotiated Markdown (Accept: text/markdown)
    const entry = pageByRoute.get(pathname);
    if (entry && wantsMarkdown(request) && bundle.files[entry.markdownPath] !== undefined) {
      emitRead(200, "markdown");
      return new Response(bundle.files[entry.markdownPath], {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "x-letter-served": "1",
          "x-letter-representation": "markdown",
          "link": `<${entry.canonicalUrl}>; rel="canonical"`,
          "vary": "Accept, Accept-Encoding",
        },
      });
    }

    // 6. The format on / (home.ts), and the human format on any page's route when it is the one asked for (it opens
    // that page's panel). Otherwise a page's route is its Markdown twin (7).
    const page = homePage({ preview, url });
    const file = bundle.files[page] !== undefined ? page : PLAIN_PAGE;
    if ((pathname === "/" || (entry && page === DESIGNED_PAGE)) && bundle.files[file] !== undefined) {
      emitRead(200, "html");
      return new Response(bundle.files[file], {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "x-letter-served": "1",
          "vary": "Accept, Accept-Encoding",
        },
      });
    }

    // 7. Direct route fallback to Markdown twin if present
    if (entry && bundle.files[entry.markdownPath] !== undefined) {
      emitRead(200, "markdown");
      return new Response(bundle.files[entry.markdownPath], {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "x-letter-served": "1",
          "x-letter-representation": "markdown",
          "link": `<${entry.canonicalUrl}>; rel="canonical"`,
        },
      });
    }

    emitRead(404, "not_found");
    return new Response("Not found", { status: 404, headers: { "x-letter-served": "1" } });
  };
}
