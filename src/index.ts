export {
  defineConfig,
  resolveConfig,
  defaultAgentHost,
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

export {
  compileAgentSite,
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

export { extractRepoSources, sha256, type SourceDocument } from "./sources/repo.js";
export {
  detectRepoStructure,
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
export { crawlPublicSite, isSafePublicUrl } from "./sources/crawl.js";
export { loadCuratedOverrides } from "./sources/overrides.js";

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
