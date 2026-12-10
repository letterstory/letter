import type { PassageRecord } from "../compiler.js";
import type { AgentSiteManifest } from "../drift.js";
import type { EventStore } from "../stores/interface.js";
import { answerQuestion, type AskSynthesizer } from "./ask.js";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleMcpRequest(options: {
  request: Request;
  manifest: AgentSiteManifest;
  passages: PassageRecord[];
  eventStore?: EventStore;
  synthesizer?: AskSynthesizer;
  actionHandlers?: Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
}): Promise<Response> {
  let body: JsonRpcRequest;
  try {
    body = (await options.request.json()) as JsonRpcRequest;
  } catch {
    return Response.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 },
    );
  }

  const id = body.id ?? null;
  const method = body.method ?? "";

  // MCP Streamable HTTP notifications (e.g. notifications/initialized) expect HTTP 202 with empty body.
  if (method.startsWith("notifications/") || (body.id === undefined && method !== "")) {
    return new Response(null, { status: 202 });
  }

  if (method === "initialize") {
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-03-26",
        serverInfo: { name: options.manifest.name, version: "0.1.0" },
        capabilities: { tools: {} },
      },
    });
  }

  if (method === "tools/list") {
    return Response.json({
      jsonrpc: "2.0",
      id,
      result: { tools: options.manifest.actions },
    });
  }

  if (method === "tools/call") {
    const params = body.params ?? {};
    const toolName = String(params.name ?? "");
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const start = Date.now();

    if (toolName === "ask") {
      const question = String(args.query ?? args.question ?? "");
      const result = await answerQuestion({
        question,
        passages: options.passages,
        synthesizer: options.synthesizer,
      });
      void options.eventStore?.recordConversation({
        host: options.manifest.agentHost,
        door: "mcp",
        questionOrTool: `ask: ${question}`,
        outcome: result.outcome,
        answerFrom: result.answerFrom,
        citations: result.citations.map((c) => c.canonicalUrl),
        latencyMs: Date.now() - start,
        userAgent: options.request.headers.get("user-agent") ?? "",
        timestamp: new Date().toISOString(),
      });
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: result.answer }],
          structuredContent: result,
        },
      });
    }

    if (toolName === "send_feedback") {
      const message = String(args.message ?? "");
      void options.eventStore?.recordConversation({
        host: options.manifest.agentHost,
        door: "mcp",
        questionOrTool: `send_feedback: ${message.slice(0, 200)}`,
        outcome: "answered",
        answerFrom: "none",
        citations: [],
        latencyMs: Date.now() - start,
        userAgent: options.request.headers.get("user-agent") ?? "",
        timestamp: new Date().toISOString(),
      });
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: "Feedback recorded." }] },
      });
    }

    const custom = options.actionHandlers?.[toolName];
    if (custom) {
      const output = await custom(args);
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: typeof output === "string" ? output : JSON.stringify(output) }] },
      });
    }

    return Response.json(
      { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${toolName}` } },
      { status: 404 },
    );
  }

  return Response.json(
    { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } },
    { status: 404 },
  );
}
