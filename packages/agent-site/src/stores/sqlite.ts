import { mkdir } from "node:fs/promises";
import path from "node:path";
import type {
  ConversationEvent,
  EventStore,
  EventStoreSummary,
  EventStoreSummaryOptions,
  ReadEvent,
} from "./interface.js";

export interface SqliteStatementLike {
  run(...params: unknown[]): unknown;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStatementLike;
  close?: () => void;
}

export interface SqliteStoreOptions {
  /** SQLite file path or ":memory:" (default: ":memory:"). Ignored when `db` is provided. */
  path?: string;
  /** Optional pre-opened SQLite handle (e.g. node:sqlite DatabaseSync, better-sqlite3, or mock). */
  db?: SqliteDatabaseLike;
  /** Optional custom database opener, e.g. `(filePath) => new Database(filePath)`. */
  open?: (filePath: string) => SqliteDatabaseLike | Promise<SqliteDatabaseLike>;
  /** Automatically create tables and indexes on first use (default: true). */
  autoMigrate?: boolean;
}

export interface SqliteEventStore extends EventStore {
  recordRead(event: ReadEvent): Promise<void>;
  recordConversation(event: ConversationEvent): Promise<void>;
  flush(): Promise<void>;
  querySummary(options?: EventStoreSummaryOptions): Promise<EventStoreSummary>;
  ensureSchema(): Promise<void>;
  close(): Promise<void>;
}

export const SQLITE_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS agent_site_reads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  user_agent TEXT NOT NULL,
  representation TEXT NOT NULL,
  latency_ms REAL NOT NULL,
  timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_site_reads_host_ts ON agent_site_reads (host, timestamp);

CREATE TABLE IF NOT EXISTS agent_site_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host TEXT NOT NULL,
  door TEXT NOT NULL,
  question_or_tool TEXT NOT NULL,
  outcome TEXT NOT NULL,
  answer_from TEXT NOT NULL,
  citations TEXT NOT NULL,
  latency_ms REAL NOT NULL,
  user_agent TEXT NOT NULL,
  timestamp TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_site_conversations_host_ts ON agent_site_conversations (host, timestamp);
`.trim();

function normalizeTimestamp(ts: string): string {
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? ts : new Date(parsed).toISOString();
}

function buildWhereClause(options: EventStoreSummaryOptions = {}): { clause: string; params: unknown[] } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.host) {
    conditions.push("host = ?");
    params.push(options.host);
  }
  if (options.since) {
    conditions.push("julianday(timestamp) >= julianday(?)");
    params.push(normalizeTimestamp(options.since));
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
 * SQLite EventStore adapter (zero mandatory runtime dependencies).
 * Accepts an injectable `db` or `open` handle, or lazily uses Node's built-in `node:sqlite` (`DatabaseSync`).
 */
export function createSqliteEventStore(options: SqliteStoreOptions = {}): SqliteEventStore {
  const dbPath = options.path ?? ":memory:";
  const autoMigrate = options.autoMigrate ?? true;
  const ownsDb = !options.db;

  let dbPromise: Promise<SqliteDatabaseLike> | null = null;
  let migrated = false;
  const pending = new Set<Promise<void>>();

  async function openBuiltinSqlite(targetPath: string): Promise<SqliteDatabaseLike> {
    if (targetPath !== ":memory:" && !targetPath.startsWith("file:")) {
      await mkdir(path.dirname(targetPath), { recursive: true });
    }
    const specifier = "node:sqlite";
    let mod: { DatabaseSync?: new (location: string) => SqliteDatabaseLike };
    try {
      mod = (await import(specifier)) as { DatabaseSync?: new (location: string) => SqliteDatabaseLike };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Built-in node:sqlite is unavailable in this runtime (${msg}). Upgrade to Node >=22.5 or pass \`db\` / \`open\` to createSqliteEventStore.`,
      );
    }
    if (!mod?.DatabaseSync) {
      throw new Error(
        "Built-in node:sqlite DatabaseSync export is unavailable. Pass `db` or `open` to createSqliteEventStore.",
      );
    }
    return new mod.DatabaseSync(targetPath);
  }

  async function getDb(): Promise<SqliteDatabaseLike> {
    if (!dbPromise) {
      dbPromise = (async () => {
        if (options.db) return options.db;
        if (options.open) {
          if (dbPath !== ":memory:" && !dbPath.startsWith("file:")) {
            await mkdir(path.dirname(dbPath), { recursive: true });
          }
          return await options.open(dbPath);
        }
        return await openBuiltinSqlite(dbPath);
      })();
      dbPromise.catch(() => {
        dbPromise = null;
      });
    }
    const db = await dbPromise;
    if (autoMigrate && !migrated) {
      db.exec(SQLITE_SCHEMA_DDL);
      migrated = true;
    }
    return db;
  }

  function track(op: Promise<void>): Promise<void> {
    pending.add(op);
    op.finally(() => {
      pending.delete(op);
    }).catch(() => {});
    return op;
  }

  return {
    async ensureSchema() {
      const db = await getDb();
      if (!migrated) {
        db.exec(SQLITE_SCHEMA_DDL);
        migrated = true;
      }
    },

    recordRead(event: ReadEvent) {
      return track(
        (async () => {
          const db = await getDb();
          db.prepare(
            `INSERT INTO agent_site_reads (host, path, status, user_agent, representation, latency_ms, timestamp)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            event.host,
            event.path,
            event.status,
            event.userAgent ?? "",
            event.representation ?? "other",
            event.latencyMs ?? 0,
            normalizeTimestamp(event.timestamp),
          );
        })(),
      );
    },

    recordConversation(event: ConversationEvent) {
      return track(
        (async () => {
          const db = await getDb();
          db.prepare(
            `INSERT INTO agent_site_conversations (host, door, question_or_tool, outcome, answer_from, citations, latency_ms, user_agent, timestamp)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            event.host,
            event.door,
            event.questionOrTool,
            event.outcome,
            event.answerFrom ?? "",
            JSON.stringify(event.citations ?? []),
            event.latencyMs ?? 0,
            event.userAgent ?? "",
            normalizeTimestamp(event.timestamp),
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
      const db = await getDb();
      const { clause, params } = buildWhereClause(queryOptions);
      const topLimit = Math.max(1, Math.min(100, Math.floor(queryOptions.topLimit ?? 10)));

      const readAgg = db
        .prepare(
          `SELECT COUNT(*) AS total_reads, COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
           FROM agent_site_reads ${clause}`,
        )
        .get(...params);

      const convAgg = db
        .prepare(
          `SELECT
             COUNT(*) AS total_conversations,
             SUM(CASE WHEN outcome = 'answered' THEN 1 ELSE 0 END) AS answered_count,
             SUM(CASE WHEN outcome = 'not_in_sources' THEN 1 ELSE 0 END) AS not_in_sources_count,
             SUM(CASE WHEN outcome = 'error' THEN 1 ELSE 0 END) AS error_count,
             COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
           FROM agent_site_conversations ${clause}`,
        )
        .get(...params);

      const topPathRows = db
        .prepare(
          `SELECT path, COUNT(*) AS count
           FROM agent_site_reads ${clause}
           GROUP BY path
           ORDER BY count DESC, path ASC
           LIMIT ?`,
        )
        .all(...params, topLimit);

      const topQuestionRows = db
        .prepare(
          `SELECT question_or_tool, outcome, COUNT(*) AS count
           FROM agent_site_conversations ${clause}
           GROUP BY question_or_tool, outcome
           ORDER BY count DESC, question_or_tool ASC
           LIMIT ?`,
        )
        .all(...params, topLimit);

      return {
        totalReads: toNumber(readAgg?.total_reads),
        totalConversations: toNumber(convAgg?.total_conversations),
        answeredCount: toNumber(convAgg?.answered_count),
        notInSourcesCount: toNumber(convAgg?.not_in_sources_count),
        errorCount: toNumber(convAgg?.error_count),
        avgReadLatencyMs: toNumber(readAgg?.avg_latency_ms),
        avgConversationLatencyMs: toNumber(convAgg?.avg_latency_ms),
        topPaths: topPathRows.map((r) => ({
          path: String(r.path ?? ""),
          count: toNumber(r.count),
        })),
        topQuestions: topQuestionRows.map((r) => ({
          questionOrTool: String(r.question_or_tool ?? ""),
          outcome: String(r.outcome ?? ""),
          count: toNumber(r.count),
        })),
      };
    },

    async close() {
      await this.flush();
      if (ownsDb && dbPromise) {
        const db = await dbPromise;
        db.close?.();
        dbPromise = null;
        migrated = false;
      }
    },
  };
}
