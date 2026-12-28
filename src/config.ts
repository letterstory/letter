import type { BrandKitOverride } from "./sources/brand.js";
import type { CmsBuilderId } from "./cms/adapters.js";

const VALID_CMS_BUILDERS = new Set<string>([
  "webflow",
  "framer",
  "wordpress",
  "shopify",
  "squarespace",
  "wix",
  "custom",
]);

export type SourceMode = "repo" | "crawl";

export type InferenceProviderName =
  | "letter"
  | "openai"
  | "anthropic"
  | "openrouter"
  | "concentrate"
  | "extractive";

export interface CustomActionConfig {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Optional webhook URL to forward invocations to (POST JSON). */
  webhookUrl?: string;
}

export interface OpenApiConfig {
  /** Enable OpenAPI 3.x spec discovery in repo mode (default: true). */
  enabled?: boolean;
  /** Explicit spec paths relative to rootDir (default: auto-discover openapi.{json,yaml,yml} in root and docs/). */
  specPaths?: string[];
  /** Route for the generated Markdown API reference page (default: "/api-reference"). */
  route?: string;
  /** Auto-register read-only MCP tool schemas from GET endpoints (default: false). */
  registerGetTools?: boolean;
  /** Optional prefix for auto-registered MCP tool names (default: ""). */
  toolPrefix?: string;
}

export interface EvidenceConfig {
  /** Signed Evidence snapshot endpoint URL (defaults to "https://evidence.letter.dev" when enabled). */
  url?: string;
  /** Optional environment variable name containing a Bearer API key for the Evidence endpoint. */
  apiKeyEnv?: string;
  /** Optional Ed25519 public key (PEM, JWK JSON, or 32-byte raw base64url/base64/hex) for signature verification. */
  publicKey?: string;
  /** Fail closed on invalid or missing signatures when publicKey is present (default: true). */
  verifySignatures?: boolean;
  /** Request timeout in milliseconds (default: 10000). */
  timeoutMs?: number;
}

export interface ResolvedEvidenceConfig {
  url: string;
  apiKeyEnv?: string;
  publicKey?: string;
  verifySignatures: boolean;
  timeoutMs: number;
}

export const DEFAULT_EVIDENCE_URL = "https://evidence.letter.dev";
export const DEFAULT_VISITOR_SCRIPT_URL = "https://lettervisit.com/v.js";
export const VISITOR_KEY_RE = /^(?:lv_pub_|lp_live_)[A-Za-z0-9_-]{8,120}$/;

export interface AgentSiteConfig {
  /** Human-readable site/product name. */
  name: string;
  /** Canonical human website origin, e.g. "https://acme.com". */
  siteUrl: string;
  /** Agent site host, defaults to `letter.<hostname>`. */
  agentHost?: string;
  /** One authoritative primary ingestion mode (prevents silent drift). */
  source: SourceMode;
  /** Directories to scan in repo mode (relative to project root). */
  contentDirs?: string[];
  /** Directory containing curated Markdown overrides (default: "agent-site"). */
  overridesDir?: string;
  /** Output bundle directory (default: ".letter/dist"). */
  outDir?: string;
  /** Max pages to crawl in crawl mode (default: 100). */
  maxPages?: number;
  /** Private path prefixes excluded from first-party proxy middleware. */
  passthroughPrefixes?: string[];
  /** Custom MCP actions exposed alongside built-in `ask` and `send_feedback`. */
  actions?: CustomActionConfig[];
  /** Optional OpenAPI 3.x extraction and read-only GET MCP tool registration. */
  openApi?: OpenApiConfig;
  /** Optional signed Evidence snapshot overlay. Never called when unconfigured. */
  evidence?: EvidenceConfig;
  /** Optional CMS / site builder adapter for non-repo sites ("webflow", "framer", "wordpress", "shopify", "squarespace", "wix", "custom"). */
  builder?: CmsBuilderId;
  /** Optional Letter visitor public key (`lv_pub_...`) to embed `lettervisit.com/v.js` in compiled HTML. */
  visitorKey?: string;
  /**
   * The page's look. The build reads the site's own colours, fonts, logo and nav from its homepage; any field set
   * here wins over what it found (and is never overwritten). `false` uses the plain default look.
   */
  brand?: BrandKitOverride | false;
  /** Optional BYOK inference configuration. */
  inference?: {
    provider: InferenceProviderName;
    model?: string;
    apiKeyEnv?: string;
  };
}

export interface ResolvedAgentSiteConfig extends Required<
  Pick<
    AgentSiteConfig,
    "name" | "siteUrl" | "agentHost" | "source" | "contentDirs" | "overridesDir" | "outDir" | "maxPages" | "passthroughPrefixes" | "actions"
  >
> {
  openApi: Required<Pick<OpenApiConfig, "enabled" | "route" | "registerGetTools" | "toolPrefix">> & {
    specPaths?: string[];
  };
  evidence?: ResolvedEvidenceConfig;
  builder?: CmsBuilderId;
  visitorKey?: string;
  brand?: BrandKitOverride | false;
  inference: NonNullable<AgentSiteConfig["inference"]>;
}

export const DEFAULT_PASSTHROUGH_PREFIXES = [
  "/api",
  "/auth",
  "/dashboard",
  "/admin",
  "/login",
  "/oauth",
  "/invite",
  "/.well-known/oauth-authorization-server",
  "/.well-known/acme-challenge",
];

export const AGENT_SITE_LABELS = ["letter", "agents"] as const;
export const AGENT_SITE_LABEL = AGENT_SITE_LABELS[0];

export function defaultAgentHost(siteUrl: string): string {
  const host = new URL(siteUrl).hostname.replace(/^www\./, "");
  return `${AGENT_SITE_LABEL}.${host}`;
}

export function defineConfig(config: AgentSiteConfig): AgentSiteConfig {
  return config;
}

export function resolveConfig(raw: AgentSiteConfig): ResolvedAgentSiteConfig {
  if (!raw.name || typeof raw.name !== "string") {
    throw new Error("letter.config: `name` is required");
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(raw.siteUrl);
  } catch {
    throw new Error(`letter.config: invalid siteUrl "${raw.siteUrl}"`);
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error(`letter.config: siteUrl must use http(s): "${raw.siteUrl}"`);
  }
  if (raw.source !== "repo" && raw.source !== "crawl") {
    throw new Error(`letter.config: source must be "repo" or "crawl"`);
  }
  const normalizedSiteUrl = parsedUrl.origin;
  let evidence: ResolvedEvidenceConfig | undefined;
  if (raw.evidence !== undefined) {
    const rawEvidenceUrl = raw.evidence.url?.trim() || DEFAULT_EVIDENCE_URL;
    let parsedEvidenceUrl: URL;
    try {
      parsedEvidenceUrl = new URL(rawEvidenceUrl);
    } catch {
      throw new Error(`letter.config: invalid evidence.url "${rawEvidenceUrl}"`);
    }
    if (parsedEvidenceUrl.protocol !== "https:" && parsedEvidenceUrl.protocol !== "http:") {
      throw new Error(`letter.config: evidence.url must use http(s): "${rawEvidenceUrl}"`);
    }
    const timeoutMs = raw.evidence.timeoutMs ?? 10_000;
    if (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error(`letter.config: evidence.timeoutMs must be a positive number`);
    }
    evidence = {
      url: parsedEvidenceUrl.toString().replace(/\/+$/, ""),
      ...(raw.evidence.apiKeyEnv?.trim() ? { apiKeyEnv: raw.evidence.apiKeyEnv.trim() } : {}),
      ...(raw.evidence.publicKey?.trim() ? { publicKey: raw.evidence.publicKey.trim() } : {}),
      verifySignatures: raw.evidence.verifySignatures ?? true,
      timeoutMs,
    };
  }

  let builder: CmsBuilderId | undefined;
  if (raw.builder !== undefined) {
    const trimmedBuilder = typeof raw.builder === "string" ? raw.builder.trim().toLowerCase() : "";
    if (!VALID_CMS_BUILDERS.has(trimmedBuilder)) {
      throw new Error(
        `letter.config: invalid builder "${String(raw.builder)}"; expected one of webflow, framer, wordpress, shopify, squarespace, wix, custom`,
      );
    }
    builder = trimmedBuilder as CmsBuilderId;
  }

  let visitorKey: string | undefined;
  if (raw.visitorKey !== undefined) {
    const trimmedKey = typeof raw.visitorKey === "string" ? raw.visitorKey.trim() : "";
    if (!VISITOR_KEY_RE.test(trimmedKey)) {
      throw new Error("letter.config: invalid visitorKey; expected a Letter publishable key (e.g. lv_pub_...)");
    }
    visitorKey = trimmedKey;
  }

  return {
    name: raw.name.trim(),
    siteUrl: normalizedSiteUrl,
    agentHost: raw.agentHost?.trim() || defaultAgentHost(normalizedSiteUrl),
    source: raw.source,
    contentDirs: Array.isArray(raw.contentDirs)
      ? raw.contentDirs
      : ["docs", "content", "src/content", "pages", "src/pages", "app", "src/app"],
    overridesDir: raw.overridesDir || "agent-site",
    outDir: raw.outDir || ".letter/dist",
    maxPages: raw.maxPages ?? 100,
    passthroughPrefixes: raw.passthroughPrefixes?.length ? raw.passthroughPrefixes : DEFAULT_PASSTHROUGH_PREFIXES,
    actions: raw.actions ?? [],
    openApi: {
      enabled: raw.openApi?.enabled ?? true,
      route: raw.openApi?.route || "/api-reference",
      registerGetTools: raw.openApi?.registerGetTools ?? false,
      toolPrefix: raw.openApi?.toolPrefix ?? "",
      ...(raw.openApi?.specPaths?.length ? { specPaths: raw.openApi.specPaths } : {}),
    },
    ...(evidence ? { evidence } : {}),
    ...(builder ? { builder } : {}),
    ...(visitorKey ? { visitorKey } : {}),
    ...(raw.brand !== undefined ? { brand: raw.brand } : {}),
    inference: raw.inference ?? { provider: "extractive" },
  };
}
