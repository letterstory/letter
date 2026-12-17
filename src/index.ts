export {
  defineConfig,
  resolveConfig,
  defaultAgentHost,
  AGENT_SITE_LABELS,
  AGENT_SITE_LABEL,
  DEFAULT_PASSTHROUGH_PREFIXES,
  DEFAULT_EVIDENCE_URL,
  DEFAULT_VISITOR_SCRIPT_URL,
  VISITOR_KEY_RE,
  type AgentSiteConfig,
  type ResolvedAgentSiteConfig,
  type CustomActionConfig,
  type OpenApiConfig,
  type EvidenceConfig,
  type ResolvedEvidenceConfig,
  type SourceMode,
  type InferenceProviderName,
} from "./config.js";

export { homePage, viewOf, acceptsHtml, PLAIN_PAGE, DESIGNED_PAGE, VIEW_LINKS, type AgentSiteView } from "./home.js";
export {
  compileAgentSite,
  buildPageBundle,
  buildVisitorScriptTag,
  VISITORS_TAG_WAIT_MS,
  type CompiledBundle,
  type PassageRecord,
} from "./compiler.js";
export {
  detectSourceDrift,
  checkManifestEvidence,
  type AgentSiteManifest,
  type ManifestPageEntry,
  type DriftReport,
  type StaleOverrideFinding,
  type EvidenceCheckFinding,
} from "./drift.js";

export { extractRepoSources, sha256, staticParamPaths, type DynamicRoute, type SourceDocument } from "./sources/repo.js";
export {
  detectRepoStructure,
  inferRepoSiteUrl,
  type DetectedApp,
  type DetectedFramework,
  type RepoStructureDetection,
} from "./sources/detect.js";
export {
  fetchEvidenceSources,
  verifyEvidenceSignature,
  canonicalizeEvidencePayload,
  parseEd25519PublicKey,
  EvidenceVerificationError,
  type EvidenceSnapshot,
  type EvidenceDocument,
} from "./sources/evidence.js";
export {
  extractNextJsxPage,
  extractNextMetadata,
  extractAstroPage,
  extractSveltePage,
  extractHtmlPage,
  extractHeadMetadata,
  jsxFragmentToMarkdown,
  type ExtractedPage,
} from "./sources/jsx.js";
export {
  extractOpenApiSources,
  extractOpenApiGetTools,
  parseSimpleYaml,
  type OpenApiSourceOptions,
  type OpenApiExtractionResult,
} from "./sources/openapi.js";
export { crawlDynamicRoutes, crawlPublicSite, isSafePublicUrl, MIN_PAGE_TEXT_CHARS, routePatternRegex } from "./sources/crawl.js";
export type { RenderedPage, RenderPage, ThinPage } from "./sources/crawl.js";
export {
  extractBrandKit,
  analyzeBrand,
  applyBrandOverride,
  finalizeKit,
  describeBrandKit,
  fetchSiteName,
  siteNameFromHtml,
  sanitizeSvg,
  parseColor,
  DEFAULT_BRAND_KIT,
  type BrandKit,
  type BrandKitOverride,
  type BrandFont,
  type BrandLink,
  type BrandLogo,
} from "./sources/brand.js";
export { buildAgentSitePage, buildPlainPage, escapeHtml, jsonForScript, type AgentSitePageInput, type PageEntry, type ExampleAnswer } from "./page.js";
export { loadCuratedOverrides } from "./sources/overrides.js";
export {
  SITE_BUILDER_IDS,
  SITE_FRAMEWORK_IDS,
  SITE_PLATFORM_IDS,
  SITE_BUILDERS,
  PLATFORM_HTML_CHARS,
  isSiteBuilderId,
  detectSitePlatform,
  probeSitePlatform,
  CMS_BUILDER_IDS,
  isCmsBuilderId,
  getCmsBuilderName,
  listCmsBuilders,
  agentSiteEntryPoints,
  buildWordPressPluginPhp,
  buildCodingAgentLinkPrompt,
  buildSetupPrompt,
  getCmsInstallGuide,
  formatCmsInstallGuide,
  LINK_SPOTS,
  linksToIndex,
  linksTo,
  showsDiscoveryLinkTo,
  linkSpotOf,
  showsLinkTo,
  namesAgentSite,
  placementsOf,
  linkedBy,
  LINK_PLACEMENTS,
  LINK_PLACEMENT_KEYS,
  checkSiteLinks,
  type LinkPlacements,
  type LinkPlacementKey,
  type LinkPlacementConfig,
  type LinkWordingConfig,
  type LinkConfig,
  type LinkPromptOptions,
  type AgentSiteEntryPoints,
  type SiteBuilderId,
  type SiteFrameworkId,
  type SitePlatformId,
  type PlatformKind,
  type DetectedPlatform,
  type PlatformReading,
  type CmsBuilderId,
  type CmsInstallStep,
  type CmsInstallGuide,
  type LinkSpot,
  type SiteLinkCheckResult,
} from "./cms/index.js";

export {
  GITHUB_WORKFLOW_REL_PATH,
  PACKAGE_MANAGERS,
  isPackageManager,
  isValidBranchName,
  detectDefaultBranch,
  detectPackageManager,
  renderGithubActionWorkflow,
  hasGithubActionWorkflow,
  writeGithubActionWorkflow,
  type PackageManager,
  type GithubActionWorkflowOptions,
  type WriteGithubActionWorkflowOptions,
  type WriteGithubActionWorkflowResult,
} from "./ci.js";

export {
  answerQuestion,
  retrievePassages,
  formatNlwebResponse,
  type AskResult,
  type Citation,
  type AskSynthesizer,
} from "./runtime/ask.js";
export { handleMcpRequest } from "./runtime/mcp.js";
export { createAgentSiteHandler, type RuntimeHandlerOptions } from "./runtime/handler.js";
export { signActionWebhook, type SignedWebhookHeaders } from "./runtime/webhook.js";

export type {
  EventStore,
  EventStoreSummary,
  EventStoreSummaryOptions,
  ReadEvent,
  ConversationEvent,
} from "./stores/interface.js";
export { createJsonlEventStore } from "./stores/jsonl.js";
export { createClickHouseEventStore, type ClickHouseStoreOptions } from "./stores/clickhouse.js";
export {
  createSqliteEventStore,
  SQLITE_SCHEMA_DDL,
  type SqliteStoreOptions,
  type SqliteEventStore,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from "./stores/sqlite.js";
export {
  createPostgresEventStore,
  bootstrapPostgresEventStore,
  getPostgresSchemaDdl,
  type PostgresStoreOptions,
  type PostgresEventStore,
  type PostgresClientLike,
  type PostgresQueryResult,
} from "./stores/postgres.js";
