import type {
  ConversationEvent,
  EventStore,
  EventStoreSummary,
  EventStoreSummaryOptions,
  ReadEvent,
} from "./interface.js";

export interface PostgresQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount?: number | null;
}

export interface PostgresClientLike {
  query<Row = Record<string, unknown>>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PostgresQueryResult<Row>>;
}

export interface PostgresStoreOptions {
  /** Standard `pg`-compatible Client or Pool implementing `{ query(sql, params) }`. */
  client: PostgresClientLike;
  /** Postgres schema name (default: "public"). Must be a valid unquoted SQL identifier. */
  schema?: string;
  /** Automatically run table bootstrap DDL before first write or query (default: false). */
  autoMigrate?: boolean;
}

export interface PostgresEventStore extends EventStore {
  recordRead(event: ReadEvent): Promise<void>;
  recordConversation(event: ConversationEvent): Promise<void>;
  flush(): Promise<void>;
  querySummary(options?: EventStoreSummaryOptions): Promise<EventStoreSummary>;
  ensureSchema(): Promise<void>;
}

const SAFE_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function validateSchemaName(schema: string): string {
  if (!SAFE_IDENT_RE.test(schema)) {
    throw new Error(`Invalid Postgres schema name: ${JSON.stringify(schema)}`);
  }
  return schema;
}

/**
 * Returns the idempotent DDL statements required for the Postgres EventStore tables.
 */
export function getPostgresSchemaDdl(schema = "public"): string {
  const s = validateSchemaName(schema);
  return `
CREATE TABLE IF NOT EXISTS "${s}"."agent_site_reads" (
  id BIGSERIAL PRIMARY KEY,
  host TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  user_agent TEXT NOT NULL,
  representation TEXT NOT NULL,
  latency_ms DOUBLE PRECISION NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_${s}_agent_site_reads_host_ts"
  ON "${s}"."agent_site_reads" (host, timestamp);

CREATE TABLE IF NOT EXISTS "${s}"."agent_site_conversations" (
  id BIGSERIAL PRIMARY KEY,
  host TEXT NOT NULL,
  door TEXT NOT NULL,
  question_or_tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  answer_from TEXT NOT NULL,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  latency_ms DOUBLE PRECISION NOT NULL,
  user_agent TEXT NOT NULL,
  timestamp TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_${s}_agent_site_conversations_host_ts"
  ON "${s}"."agent_site_conversations" (host, timestamp);
`.trim();
}

/**
 * Bootstraps the `agent_site_reads` and `agent_site_conversations` tables in Postgres.
 */
export async function bootstrapPostgresEventStore(
  client: PostgresClientLike,
  schema = "public",
): Promise<void> {
  const ddl = getPostgresSchemaDdl(schema);
  const statements = ddl
    .split(";")
    .map((stmt) => stmt.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await client.query(stmt);
  }
}

function buildWhereClause(options: EventStoreSummaryOptions = {}): { clause: string; params: unknown[] } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.host) {
    params.push(options.host);
    conditions.push(`host = $${params.length}`);
  }
  if (options.since) {
    params.push(options.since);
    conditions.push(`timestamp >= $${params.length}::timestamptz`);
  }
  return {
    clause: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
    params,
  };
}

function toNumber(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Postgres EventStore adapter (zero mandatory runtime dependencies).
 * Accepts any `pg`-compatible `{ query(sql, params) }` client/pool and uses parameterized `$1..$N` queries exclusively.
 */
export function createPostgresEventStore(options: PostgresStoreOptions): PostgresEventStore {
  if (!options?.client || typeof options.client.query !== "function") {
    throw new Error("createPostgresEventStore requires a `client` with a `query(sql, params)` method.");
  }
  const client = options.client;
  const schema = validateSchemaName(options.schema ?? "public");
  const autoMigrate = options.autoMigrate ?? false;
  const readsTable = `"${schema}"."agent_site_reads"`;
  const conversationsTable = `"${schema}"."agent_site_conversations"`;

  let migrated = false;
  let migratePromise: Promise<void> | null = null;
  const pending = new Set<Promise<void>>();

  async function ensureSchema(): Promise<void> {
    if (migrated) return;
    if (!migratePromise) {
      migratePromise = bootstrapPostgresEventStore(client, schema).then(
        () => {
          migrated = true;
        },
        (err) => {
          migratePromise = null;
          throw err;
        },
      );
    }
    await migratePromise;
  }

  async function maybeMigrate(): Promise<void> {
    if (autoMigrate && !migrated) {
      await ensureSchema();
    }
  }

  function track(op: Promise<void>): Promise<void> {
    pending.add(op);
    op.finally(() => {
      pending.delete(op);
    }).catch(() => {});
    return op;
  }

  return {
    ensureSchema,

    recordRead(event: ReadEvent) {
      return track(
        (async () => {
          await maybeMigrate();
          await client.query(
            `INSERT INTO ${readsTable} (host, path, status, user_agent, representation, latency_ms, timestamp)
             VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)`,
            [
              event.host,
              event.path,
              event.status,
              event.userAgent ?? "",
              event.representation ?? "other",
              event.latencyMs ?? 0,
              event.timestamp,
            ],
          );
        })(),
      );
    },

    recordConversation(event: ConversationEvent) {
      return track(
        (async () => {
          await maybeMigrate();
          await client.query(
            `INSERT INTO ${conversationsTable} (host, door, question_or_tool, outcome, answer_from, citations, latency_ms, user_agent, timestamp)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::timestamptz)`,
            [
              event.host,
              event.door,
              event.questionOrTool,
              event.outcome,
              event.answerFrom ?? "",
              JSON.stringify(event.citations ?? []),
              event.latencyMs ?? 0,
              event.userAgent ?? "",
              event.timestamp,
            ],
          );
        })(),
      );
    },

    async flush() {
      if (pending.size === 0) return;
      await Promise.all([...pending]);
    },

    async querySummary(queryOptions: EventStoreSummaryOptions = {}): Promise<EventStoreSummary> {
      await this.flush();
      await maybeMigrate();
      const { clause, params } = buildWhereClause(queryOptions);
      const topLimit = Math.max(1, Math.min(100, Math.floor(queryOptions.topLimit ?? 10)));
      const limitParamIndex = params.length + 1;

      const [readAggRes, convAggRes, topPathsRes, topQuestionsRes] = await Promise.all([
        client.query(
          `SELECT COUNT(*) AS total_reads, COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
           FROM ${readsTable} ${clause}`,
          params,
        ),
        client.query(
          `SELECT
             COUNT(*) AS total_conversations,
             SUM(CASE WHEN outcome = 'answered' THEN 1 ELSE 0 END) AS answered_count,
             SUM(CASE WHEN outcome = 'not_in_sources' THEN 1 ELSE 0 END) AS not_in_sources_count,
             SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END) AS error_count,
             COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
           FROM ${conversationsTable} ${clause}`,
          params,
        ),
        client.query(
          `SELECT path, COUNT(*) AS count
           FROM ${readsTable} ${clause}
           GROUP BY path
           ORDER BY count DESC, path ASC
           LIMIT $${limitParamIndex}`,
          [...params, topLimit],
        ),
        client.query(
          `SELECT question_or_tool, outcome, COUNT(*) AS count
           FROM ${conversationsTable} ${clause}
           GROUP BY question_or_tool, outcome
           ORDER BY count DESC, question_or_tool ASC
           LIMIT $${limitParamIndex}`,
          [...params, topLimit],
        ),
      ]);

      const readAgg = readAggRes.rows[0];
      const convAgg = convAggRes.rows[0];

      return {
        totalReads: toNumber(readAgg?.total_reads),
        totalConversations: toNumber(convAgg?.total_conversations),
        answeredCount: toNumber(convAgg?.answered_count),
        notInSourcesCount: toNumber(convAgg?.not_in_sources_count),
        errorCount: toNumber(convAgg?.error_count),
        avgReadLatencyMs: toNumber(readAgg?.avg_latency_ms),
        avgConversationLatencyMs: toNumber(convAgg?.avg_latency_ms),
        topPaths: topPathsRes.rows.map((r) => ({
          path: String(r.path ?? ""),
          count: toNumber(r.count),
        })),
        topQuestions: topQuestionsRes.rows.map((r) => ({
          questionOrTool: String(r.question_or_tool ?? ""),
          outcome: String(r.outcome ?? ""),
          count: toNumber(r.count),
        })),
      };
    },
  };
}
