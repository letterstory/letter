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
];

export function defaultAgentHost(siteUrl: string): string {
  const host = new URL(siteUrl).hostname.replace(/^www\./, "");
  return `letter.${host}`;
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
  return {
    name: raw.name.trim(),
    siteUrl: normalizedSiteUrl,
    agentHost: raw.agentHost?.trim() || defaultAgentHost(normalizedSiteUrl),
    source: raw.source,
    contentDirs: raw.contentDirs?.length ? raw.contentDirs : ["docs", "content", "src/content", "pages", "app"],
    overridesDir: raw.overridesDir || "agent-site",
    outDir: raw.outDir || ".letter/dist",
    maxPages: raw.maxPages ?? 100,
    passthroughPrefixes: raw.passthroughPrefixes?.length ? raw.passthroughPrefixes : DEFAULT_PASSTHROUGH_PREFIXES,
    actions: raw.actions ?? [],
    inference: raw.inference ?? { provider: "extractive" },
  };
}
