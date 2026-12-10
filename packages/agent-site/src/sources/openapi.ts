import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { CustomActionConfig } from "../config.js";
import { sha256, type SourceDocument } from "./repo.js";

export interface OpenApiSourceOptions {
  /** Enable OpenAPI spec discovery (default: true). */
  enabled?: boolean;
  /** Explicit spec paths relative to rootDir (default: auto-discover openapi.{json,yaml,yml} in root and docs/). */
  specPaths?: string[];
  /** Route prefix for the generated API reference page (default: "/api-reference"). */
  route?: string;
  /** Auto-register read-only MCP tool schemas from GET endpoints (default: false). */
  registerGetTools?: boolean;
  /** Optional prefix for auto-registered MCP tool names (default: ""). */
  toolPrefix?: string;
}

export interface OpenApiExtractionResult {
  docs: SourceDocument[];
  tools: CustomActionConfig[];
}

interface OpenApiParameter {
  name?: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: Record<string, unknown>;
  $ref?: string;
}

interface OpenApiOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: OpenApiParameter[];
  requestBody?: {
    description?: string;
    required?: boolean;
    content?: Record<string, { schema?: Record<string, unknown> }>;
    $ref?: string;
  };
  responses?: Record<string, { description?: string; $ref?: string }>;
}

interface OpenApiDocument {
  openapi?: string;
  info?: {
    title?: string;
    version?: string;
    description?: string;
  };
  servers?: Array<{ url?: string; description?: string }>;
  paths?: Record<string, Record<string, unknown>>;
  components?: Record<string, unknown>;
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;
const DEFAULT_CANDIDATE_FILES = [
  "openapi.json",
  "openapi.yaml",
  "openapi.yml",
  "docs/openapi.json",
  "docs/openapi.yaml",
  "docs/openapi.yml",
];

function stripYamlComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line.trimEnd();
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && inDouble) {
      current += ch + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth--;
      else if (ch === delimiter && depth === 0) {
        parts.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function findMappingColon(text: string): number {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && inDouble) {
      i++;
      continue;
    }
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth--;
      else if (ch === ":" && depth === 0 && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
        return i;
      }
    }
  }
  return -1;
}

function parseYamlScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"')
      ? inner.replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\(["\\])/g, "$1")
      : inner.replace(/''/g, "'");
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",").map((item) => parseYamlScalar(item));
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return {};
    const obj: Record<string, unknown> = {};
    for (const pair of splitTopLevel(inner, ",")) {
      const idx = findMappingColon(pair);
      if (idx === -1) continue;
      const key = String(parseYamlScalar(pair.slice(0, idx)));
      obj[key] = parseYamlScalar(pair.slice(idx + 1));
    }
    return obj;
  }
  return s;
}

interface YamlLine {
  indent: number;
  text: string;
}

/**
 * Pure-TypeScript YAML subset parser covering OpenAPI 3.x documents
 * (mappings, sequences, flow arrays/objects, quoted scalars, and block scalars).
 */
export function parseSimpleYaml(source: string): unknown {
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const lines: YamlLine[] = [];
  for (const rawLine of rawLines) {
    if (rawLine.trim() === "---" || rawLine.trim() === "...") continue;
    const cleaned = stripYamlComment(rawLine);
    if (!cleaned.trim()) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    lines.push({ indent, text: cleaned.trimStart() });
  }
  if (lines.length === 0) return {};

  const parseBlockScalar = (startIdx: number, parentIndent: number, folded: boolean): { value: string; nextIdx: number } => {
    const blockLines: string[] = [];
    let i = startIdx;
    let baseIndent = -1;
    while (i < lines.length) {
      if (lines[i].indent <= parentIndent) break;
      if (baseIndent === -1) baseIndent = lines[i].indent;
      const extraIndent = Math.max(0, lines[i].indent - baseIndent);
      blockLines.push(" ".repeat(extraIndent) + lines[i].text);
      i++;
    }
    return {
      value: folded ? blockLines.join(" ").trim() : blockLines.join("\n").trim(),
      nextIdx: i,
    };
  };

  const parseNode = (startIdx: number, minIndent: number): { value: unknown; nextIdx: number } => {
    if (startIdx >= lines.length) return { value: null, nextIdx: startIdx };
    const first = lines[startIdx];
    if (first.indent < minIndent) return { value: null, nextIdx: startIdx };

    if (first.text === "-" || first.text.startsWith("- ")) {
      return parseSequence(startIdx, first.indent);
    }
    if (findMappingColon(first.text) !== -1) {
      return parseMapping(startIdx, first.indent);
    }
    return { value: parseYamlScalar(first.text), nextIdx: startIdx + 1 };
  };

  const parseSequence = (startIdx: number, seqIndent: number): { value: unknown[]; nextIdx: number } => {
    const arr: unknown[] = [];
    let i = startIdx;
    while (i < lines.length) {
      const line = lines[i];
      if (line.indent < seqIndent) break;
      if (line.indent > seqIndent) break;
      if (!(line.text === "-" || line.text.startsWith("- "))) break;

      const rest = line.text === "-" ? "" : line.text.slice(2).trim();
      if (!rest) {
        if (i + 1 < lines.length && lines[i + 1].indent > seqIndent) {
          const child = parseNode(i + 1, lines[i + 1].indent);
          arr.push(child.value);
          i = child.nextIdx;
        } else {
          arr.push(null);
          i++;
        }
        continue;
      }

      const colonIdx = findMappingColon(rest);
      if (colonIdx !== -1) {
        // Inline mapping start on `- key: value`
        const itemIndent = seqIndent + 2;
        const obj: Record<string, unknown> = {};
        const key = String(parseYamlScalar(rest.slice(0, colonIdx)));
        const valPart = rest.slice(colonIdx + 1).trim();
        if (valPart === "|" || valPart === "|-" || valPart === "|+" || valPart === ">" || valPart === ">-" || valPart === ">+") {
          const scalar = parseBlockScalar(i + 1, itemIndent, valPart.startsWith(">"));
          obj[key] = scalar.value;
          i = scalar.nextIdx;
        } else if (valPart) {
          obj[key] = parseYamlScalar(valPart);
          i++;
        } else if (
          i + 1 < lines.length &&
          (lines[i + 1].indent > itemIndent ||
            (lines[i + 1].indent === itemIndent && (lines[i + 1].text === "-" || lines[i + 1].text.startsWith("- "))))
        ) {
          const child = parseNode(i + 1, lines[i + 1].indent);
          obj[key] = child.value;
          i = child.nextIdx;
        } else {
          obj[key] = null;
          i++;
        }

        // Consume sibling keys at >= itemIndent
        if (i < lines.length && lines[i].indent >= itemIndent && findMappingColon(lines[i].text) !== -1) {
          const siblingIndent = lines[i].indent;
          const restMap = parseMapping(i, siblingIndent);
          Object.assign(obj, restMap.value as Record<string, unknown>);
          i = restMap.nextIdx;
        }
        arr.push(obj);
      } else {
        arr.push(parseYamlScalar(rest));
        i++;
      }
    }
    return { value: arr, nextIdx: i };
  };

  const parseMapping = (startIdx: number, mapIndent: number): { value: Record<string, unknown>; nextIdx: number } => {
    const obj: Record<string, unknown> = {};
    let i = startIdx;
    while (i < lines.length) {
      const line = lines[i];
      if (line.indent < mapIndent) break;
      if (line.indent > mapIndent) break;
      if (line.text === "-" || line.text.startsWith("- ")) break;

      const colonIdx = findMappingColon(line.text);
      if (colonIdx === -1) break;
      const key = String(parseYamlScalar(line.text.slice(0, colonIdx)));
      const valPart = line.text.slice(colonIdx + 1).trim();

      if (valPart === "|" || valPart === "|-" || valPart === "|+" || valPart === ">" || valPart === ">-" || valPart === ">+") {
        const scalar = parseBlockScalar(i + 1, mapIndent, valPart.startsWith(">"));
        obj[key] = scalar.value;
        i = scalar.nextIdx;
      } else if (valPart) {
        obj[key] = parseYamlScalar(valPart);
        i++;
      } else if (
        i + 1 < lines.length &&
        (lines[i + 1].indent > mapIndent ||
          (lines[i + 1].indent === mapIndent && (lines[i + 1].text === "-" || lines[i + 1].text.startsWith("- "))))
      ) {
        const child = parseNode(i + 1, lines[i + 1].indent);
        obj[key] = child.value;
        i = child.nextIdx;
      } else {
        obj[key] = null;
        i++;
      }
    }
    return { value: obj, nextIdx: i };
  };

  return parseNode(0, lines[0].indent).value;
}

function resolveRef<T>(doc: OpenApiDocument, value: unknown, seen = new Set<string>()): T | undefined {
  if (!value || typeof value !== "object") return value as T | undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.$ref !== "string") return value as T;
  const ref = record.$ref;
  if (!ref.startsWith("#/") || seen.has(ref)) return undefined;
  seen.add(ref);
  const segments = ref
    .slice(2)
    .split("/")
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
  let cur: unknown = doc;
  for (const seg of segments) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return resolveRef<T>(doc, cur, seen);
}

function parseOpenApiSpec(raw: string, ext: string): OpenApiDocument | null {
  try {
    const parsed = ext === ".json" ? (JSON.parse(raw) as OpenApiDocument) : (parseSimpleYaml(raw) as OpenApiDocument);
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.openapi !== "string" || !parsed.openapi.startsWith("3.")) return null;
    if (!parsed.paths || typeof parsed.paths !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function summarizeSchemaType(
  doc: OpenApiDocument,
  schema: Record<string, unknown> | undefined,
  seen = new Set<object>(),
): string {
  if (!schema) return "any";
  const resolved = resolveRef<Record<string, unknown>>(doc, schema);
  if (!resolved || seen.has(resolved)) return "any";
  seen.add(resolved);
  if (typeof resolved.type === "string") {
    if (resolved.type === "array" && resolved.items && typeof resolved.items === "object") {
      return `${summarizeSchemaType(doc, resolved.items as Record<string, unknown>, seen)}[]`;
    }
    return resolved.format ? `${resolved.type} (${String(resolved.format)})` : resolved.type;
  }
  if (Array.isArray(resolved.enum)) {
    return `enum(${resolved.enum.map(String).join(" | ")})`;
  }
  return "object";
}

function collectOperationParameters(
  doc: OpenApiDocument,
  pathItem: Record<string, unknown>,
  op: OpenApiOperation,
): OpenApiParameter[] {
  const rawParams = [
    ...(Array.isArray(pathItem.parameters) ? (pathItem.parameters as OpenApiParameter[]) : []),
    ...(Array.isArray(op.parameters) ? op.parameters : []),
  ];
  const byKey = new Map<string, OpenApiParameter>();
  for (const rawParam of rawParams) {
    const param = resolveRef<OpenApiParameter>(doc, rawParam);
    if (!param?.name || !param?.in) continue;
    byKey.set(`${param.in}:${param.name}`, param);
  }
  return [...byKey.values()];
}

function renderOpenApiMarkdown(doc: OpenApiDocument): { title: string; markdown: string } {
  const title = doc.info?.title?.trim() || "API Reference";
  const lines: string[] = [`# ${title}`];

  if (doc.info?.version) {
    lines.push("", `Version: \`${doc.info.version}\` (OpenAPI ${doc.openapi})`);
  }
  if (doc.info?.description) {
    lines.push("", doc.info.description.trim());
  }
  if (Array.isArray(doc.servers) && doc.servers.length > 0) {
    lines.push("", "## Base URLs", "");
    for (const srv of doc.servers) {
      if (!srv?.url) continue;
      lines.push(srv.description ? `- \`${srv.url}\` — ${srv.description}` : `- \`${srv.url}\``);
    }
  }

  lines.push("", "## Endpoints");
  const pathEntries = Object.entries(doc.paths ?? {}).sort(([a], [b]) => a.localeCompare(b));
  for (const [routePath, rawPathItem] of pathEntries) {
    if (!rawPathItem || typeof rawPathItem !== "object") continue;
    for (const method of HTTP_METHODS) {
      const rawOp = rawPathItem[method];
      if (!rawOp || typeof rawOp !== "object") continue;
      const op = rawOp as OpenApiOperation;

      lines.push("", `### ${method.toUpperCase()} ${routePath}`);
      if (op.summary) lines.push("", op.summary.trim());
      if (op.description && op.description.trim() !== op.summary?.trim()) {
        lines.push("", op.description.trim());
      }
      if (op.operationId) {
        lines.push("", `Operation ID: \`${op.operationId}\``);
      }

      const params = collectOperationParameters(doc, rawPathItem, op);
      if (params.length > 0) {
        lines.push("", "**Parameters:**", "");
        for (const p of params) {
          const reqLabel = p.required || p.in === "path" ? "required" : "optional";
          const typeLabel = summarizeSchemaType(doc, p.schema);
          const desc = p.description ? ` — ${p.description.trim()}` : "";
          lines.push(`- \`${p.name}\` (${p.in}, ${typeLabel}, ${reqLabel})${desc}`);
        }
      }

      if (op.requestBody) {
        const rb = resolveRef<NonNullable<OpenApiOperation["requestBody"]>>(doc, op.requestBody);
        const jsonSchema = resolveRef<Record<string, unknown>>(doc, rb?.content?.["application/json"]?.schema);
        if (rb?.description || jsonSchema) {
          lines.push("", "**Request Body (`application/json`):**", "");
          if (rb?.description) lines.push(rb.description.trim());
          const props = jsonSchema?.properties as Record<string, Record<string, unknown>> | undefined;
          const requiredSet = new Set(Array.isArray(jsonSchema?.required) ? (jsonSchema.required as string[]) : []);
          if (props && typeof props === "object") {
            for (const [propName, propSchema] of Object.entries(props)) {
              const typeLabel = summarizeSchemaType(doc, propSchema);
              const reqLabel = requiredSet.has(propName) ? "required" : "optional";
              const desc = typeof propSchema?.description === "string" ? ` — ${propSchema.description}` : "";
              lines.push(`- \`${propName}\` (${typeLabel}, ${reqLabel})${desc}`);
            }
          }
        }
      }

      if (op.responses && typeof op.responses === "object") {
        const respEntries = Object.entries(op.responses);
        if (respEntries.length > 0) {
          lines.push("", "**Responses:**", "");
          for (const [status, rawResp] of respEntries) {
            const resp = resolveRef<{ description?: string }>(doc, rawResp);
            lines.push(`- \`${status}\`: ${resp?.description?.trim() || "Response"}`);
          }
        }
      }
    }
  }

  return { title, markdown: lines.join("\n").replace(/\n{3,}/g, "\n\n").trim() };
}

function toToolName(operationId: string | undefined, routePath: string, prefix: string): string {
  const base = operationId
    ? operationId
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/[^a-zA-Z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .toLowerCase()
    : `get_${routePath
        .replace(/[{}]/g, "")
        .replace(/[^a-zA-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .toLowerCase() || "root"}`;
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_]/g, "");
  return cleanPrefix ? `${cleanPrefix}${base}` : base;
}

/**
 * Extracts read-only MCP tool schemas from `GET` endpoints in an OpenAPI 3.x document.
 */
export function extractOpenApiGetTools(doc: OpenApiDocument, toolPrefix = ""): CustomActionConfig[] {
  const tools: CustomActionConfig[] = [];
  const usedNames = new Set<string>(["ask", "send_feedback"]);

  for (const [routePath, rawPathItem] of Object.entries(doc.paths ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!rawPathItem || typeof rawPathItem !== "object") continue;
    const rawGet = rawPathItem.get;
    if (!rawGet || typeof rawGet !== "object") continue;
    const op = rawGet as OpenApiOperation;

    let name = toToolName(op.operationId, routePath, toolPrefix);
    let suffix = 2;
    while (usedNames.has(name)) {
      name = `${toToolName(op.operationId, routePath, toolPrefix)}_${suffix++}`;
    }
    usedNames.add(name);

    const params = collectOperationParameters(doc, rawPathItem, op).filter(
      (p) => p.in === "path" || p.in === "query",
    );

    const properties: Record<string, Record<string, unknown>> = {};
    const required: string[] = [];
    for (const p of params) {
      if (!p.name) continue;
      const schema = resolveRef<Record<string, unknown>>(doc, p.schema) ?? { type: "string" };
      const prop: Record<string, unknown> = {
        type: typeof schema.type === "string" ? schema.type : "string",
      };
      if (p.description) prop.description = p.description.trim();
      else if (typeof schema.description === "string") prop.description = schema.description.trim();
      if (Array.isArray(schema.enum)) prop.enum = schema.enum;
      if (schema.default !== undefined) prop.default = schema.default;
      if (typeof schema.format === "string") prop.format = schema.format;
      if (schema.type === "array" && schema.items && typeof schema.items === "object") {
        const itemSchema = resolveRef<Record<string, unknown>>(doc, schema.items);
        if (itemSchema) {
          prop.items = { type: typeof itemSchema.type === "string" ? itemSchema.type : "string" };
        }
      }
      properties[p.name] = prop;

      if (p.required || p.in === "path") {
        required.push(p.name);
      }
    }

    const summaryText = op.summary?.trim() || op.description?.trim() || `Read ${routePath}`;
    tools.push({
      name,
      description: `${summaryText} (Read-only GET ${routePath})`,
      inputSchema: {
        type: "object",
        properties,
        ...(required.length > 0 ? { required } : {}),
      },
    });
  }

  return tools;
}

/**
 * Discovers OpenAPI 3.x specs in repo root or `docs/` (or configured paths),
 * generates structured Markdown API reference pages, and optionally extracts
 * read-only MCP tool schemas from `GET` endpoints.
 */
export async function extractOpenApiSources(options: {
  rootDir: string;
  siteUrl: string;
  openApi?: OpenApiSourceOptions;
}): Promise<OpenApiExtractionResult> {
  if (options.openApi?.enabled === false) {
    return { docs: [], tools: [] };
  }

  const candidates = options.openApi?.specPaths?.length ? options.openApi.specPaths : DEFAULT_CANDIDATE_FILES;
  const baseRoute = (options.openApi?.route || "/api-reference").replace(/\/+$/, "") || "/api-reference";
  const seenFiles = new Set<string>();
  const usedRoutes = new Set<string>();
  const docs: SourceDocument[] = [];
  const tools: CustomActionConfig[] = [];

  for (const relCandidate of candidates) {
    const absPath = path.resolve(options.rootDir, relCandidate);
    if (seenFiles.has(absPath)) continue;
    try {
      const info = await stat(absPath);
      if (!info.isFile()) continue;
    } catch {
      continue;
    }
    seenFiles.add(absPath);

    const raw = await readFile(absPath, "utf8");
    const ext = path.extname(absPath).toLowerCase();
    const spec = parseOpenApiSpec(raw, ext);
    if (!spec) continue;

    const { title, markdown } = renderOpenApiMarkdown(spec);
    const relRef = path.relative(options.rootDir, absPath).replace(/\\/g, "/");
    let route: string;
    if (!usedRoutes.has(baseRoute)) {
      route = baseRoute;
    } else {
      const relWithoutExt = relRef.slice(0, relRef.length - ext.length);
      const slug = relWithoutExt
        .replace(/[^a-zA-Z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .toLowerCase();
      route = `${baseRoute}/${slug || "spec"}`;
      let suffix = 2;
      while (usedRoutes.has(route)) {
        route = `${baseRoute}/${slug || "spec"}-${suffix++}`;
      }
    }
    usedRoutes.add(route);

    docs.push({
      route,
      title,
      markdown,
      canonicalUrl: new URL(route, options.siteUrl).toString(),
      sourceRef: relRef,
      sourceHash: sha256(raw),
      owner: "generated",
    });

    if (options.openApi?.registerGetTools) {
      tools.push(...extractOpenApiGetTools(spec, options.openApi.toolPrefix ?? ""));
    }
  }

  return { docs, tools };
}
