import assert from "node:assert/strict";
import test from "node:test";
import {
  bootstrapPostgresEventStore,
  createPostgresEventStore,
  createSqliteEventStore,
  getPostgresSchemaDdl,
  SQLITE_SCHEMA_DDL,
} from "../dist/index.js";
import { createSqliteEventStore as createSqliteFromSubpath } from "../dist/stores/sqlite.js";
import { createPostgresEventStore as createPostgresFromSubpath } from "../dist/stores/postgres.js";

test("SQLite EventStore works with built-in node:sqlite (:memory:) and computes filtered summaries", async () => {
  assert.equal(createSqliteFromSubpath, createSqliteEventStore);
  assert.match(SQLITE_SCHEMA_DDL, /CREATE TABLE IF NOT EXISTS agent_site_reads/);
  assert.match(SQLITE_SCHEMA_DDL, /CREATE TABLE IF NOT EXISTS agent_site_conversations/);

  const store = createSqliteEventStore({ path: ":memory:" });
  try {
    await store.recordRead({
      host: "letter.acme.com",
      path: "/docs/pricing.md",
      status: 200,
      userAgent: "ClaudeBot/1.0",
      representation: "markdown",
      latencyMs: 10,
      timestamp: "2026-12-10T10:00:00Z",
    });
    await store.recordRead({
      host: "letter.acme.com",
      path: "/docs/pricing.md",
      status: 200,
      userAgent: "GPTBot/1.0",
      representation: "markdown",
      latencyMs: 20,
      timestamp: "2026-12-11T10:00:00Z",
    });
    await store.recordRead({
      host: "letter.other.com",
      path: "/llms.txt",
      status: 200,
      userAgent: "PerplexityBot/1.0",
      representation: "discovery",
      latencyMs: 5,
      timestamp: "2026-12-11T12:00:00Z",
    });

    await store.recordConversation({
      host: "letter.acme.com",
      door: "ask_http",
      questionOrTool: "What does Acme cost?",
      outcome: "answered",
      answerFrom: "curated",
      citations: ["/docs/pricing"],
      latencyMs: 40,
      userAgent: "ClaudeBot/1.0",
      timestamp: "2026-12-11T10:05:00Z",
    });
    await store.recordConversation({
      host: "letter.acme.com",
      door: "mcp",
      questionOrTool: "quantum_drive",
      outcome: "not_in_sources",
      answerFrom: "none",
      citations: [],
      latencyMs: 20,
      userAgent: "ClaudeBot/1.0",
      timestamp: "2026-12-11T10:06:00Z",
    });
    await store.flush();

    const all = await store.querySummary();
    assert.equal(all.totalReads, 3);
    assert.equal(all.totalConversations, 2);
    assert.equal(all.answeredCount, 1);
    assert.equal(all.notInSourcesCount, 1);
    assert.equal(all.errorCount, 0);
    assert.equal(all.avgConversationLatencyMs, 30);
    assert.deepEqual(all.topPaths[0], { path: "/docs/pricing.md", count: 2 });

    const filtered = await store.querySummary({
      host: "letter.acme.com",
      since: "2026-12-11T10:00:00Z",
      topLimit: 1,
    });
    assert.equal(filtered.totalReads, 1);
    assert.equal(filtered.avgReadLatencyMs, 20);
    assert.equal(filtered.totalConversations, 2);
    assert.equal(filtered.topPaths.length, 1);
    assert.equal(filtered.topQuestions.length, 1);

    // Inclusive boundary with .000Z vs Z and timezone offset
    await store.recordRead({
      host: "letter.acme.com",
      path: "/docs/offset.md",
      status: 200,
      userAgent: "ClaudeBot/1.0",
      representation: "markdown",
      latencyMs: 12,
      timestamp: "2026-12-11T12:00:00.000+02:00",
    });
    const atCutoff = await store.querySummary({
      host: "letter.acme.com",
      since: "2026-12-11T10:00:00Z",
    });
    assert.equal(atCutoff.totalReads, 2);
  } finally {
    await store.close();
  }
});

test("SQLite EventStore supports injectable db handle with parameterized queries and manual ensureSchema", async () => {
  const executedDdl = [];
  const preparedCalls = [];
  const mockDb = {
    exec(sql) {
      executedDdl.push(sql);
    },
    prepare(sql) {
      return {
        run(...params) {
          preparedCalls.push({ op: "run", sql, params });
        },
        get(...params) {
          preparedCalls.push({ op: "get", sql, params });
          if (sql.includes("agent_site_reads")) {
            return { total_reads: 1, avg_latency_ms: 15 };
          }
          return {
            total_conversations: 1,
            answered_count: 1,
            not_in_sources_count: 0,
            error_count: 0,
            avg_latency_ms: 25,
          };
        },
        all(...params) {
          preparedCalls.push({ op: "all", sql, params });
          return [];
        },
      };
    },
  };

  const store = createSqliteEventStore({ db: mockDb, autoMigrate: false });
  assert.equal(executedDdl.length, 0);
  await store.ensureSchema();
  assert.equal(executedDdl.length, 1);

  const sqliHost = "acme.com'; DROP TABLE agent_site_reads; --";
  await store.recordRead({
    host: sqliHost,
    path: "/docs",
    status: 200,
    userAgent: "Agent/1.0",
    representation: "markdown",
    latencyMs: 15,
    timestamp: "2026-12-11T00:00:00Z",
  });
  await store.flush();

  const insertCall = preparedCalls.find((c) => c.op === "run");
  assert.ok(insertCall);
  assert.doesNotMatch(insertCall.sql, /DROP TABLE/);
  assert.equal(insertCall.params[0], sqliHost);

  const summary = await store.querySummary({ host: sqliHost });
  assert.equal(summary.totalReads, 1);
  assert.equal(summary.answeredCount, 1);
});

test("Postgres EventStore uses parameterized $1..$N queries, validates schema, and bootstraps DDL", async () => {
  assert.equal(createPostgresFromSubpath, createPostgresEventStore);

  assert.throws(
    () => getPostgresSchemaDdl('public"; DROP TABLE users; --'),
    /Invalid Postgres schema name/,
  );

  const queries = [];
  const mockClient = {
    async query(sql, params = []) {
      queries.push({ sql: sql.trim(), params });
      if (sql.includes("total_reads")) {
        return { rows: [{ total_reads: "4", avg_latency_ms: "12.5" }] };
      }
      if (sql.includes("total_conversations")) {
        return {
          rows: [
            {
              total_conversations: "3",
              answered_count: "2",
              not_in_sources_count: "1",
              error_count: "0",
              avg_latency_ms: "45.5",
            },
          ],
        };
      }
      if (sql.includes("GROUP BY path")) {
        return { rows: [{ path: "/docs/pricing.md", count: "3" }] };
      }
      if (sql.includes("GROUP BY question_or_tool")) {
        return { rows: [{ question_or_tool: "pricing?", outcome: "answered", count: "2" }] };
      }
      return { rows: [], rowCount: 1 };
    },
  };

  await bootstrapPostgresEventStore(mockClient, "analytics");
  assert.equal(queries.length, 4);
  assert.match(queries[0].sql, /CREATE TABLE IF NOT EXISTS "analytics"\."agent_site_reads"/);
  assert.match(queries[2].sql, /CREATE TABLE IF NOT EXISTS "analytics"\."agent_site_conversations"/);

  queries.length = 0;
  const store = createPostgresEventStore({ client: mockClient, schema: "analytics", autoMigrate: true });
  const hostileQuestion = "'; DELETE FROM agent_site_conversations; --";

  await store.recordRead({
    host: "letter.acme.com",
    path: "/docs/pricing.md",
    status: 200,
    userAgent: "ClaudeBot/1.0",
    representation: "markdown",
    latencyMs: 12.5,
    timestamp: "2026-12-11T10:00:00Z",
  });
  await store.recordConversation({
    host: "letter.acme.com",
    door: "ask_http",
    questionOrTool: hostileQuestion,
    outcome: "answered",
    answerFrom: "website",
    citations: ["/docs/pricing"],
    latencyMs: 45.5,
    userAgent: "ClaudeBot/1.0",
    timestamp: "2026-12-11T10:01:00Z",
  });
  await store.flush();

  const readInsert = queries.find((q) => q.sql.startsWith('INSERT INTO "analytics"."agent_site_reads"'));
  assert.ok(readInsert);
  assert.match(readInsert.sql, /VALUES \(\$1, \$2, \$3, \$4, \$5, \$6, \$7::timestamptz\)/);
  assert.equal(readInsert.params[0], "letter.acme.com");

  const convInsert = queries.find((q) => q.sql.startsWith('INSERT INTO "analytics"."agent_site_conversations"'));
  assert.ok(convInsert);
  assert.doesNotMatch(convInsert.sql, /DELETE FROM/);
  assert.equal(convInsert.params[2], hostileQuestion);
  assert.equal(convInsert.params[5], JSON.stringify(["/docs/pricing"]));

  const summary = await store.querySummary({
    host: "letter.acme.com",
    since: "2026-12-11T00:00:00Z",
    topLimit: 5,
  });
  assert.equal(summary.totalReads, 4);
  assert.equal(summary.avgReadLatencyMs, 12.5);
  assert.equal(summary.totalConversations, 3);
  assert.equal(summary.answeredCount, 2);
  assert.equal(summary.notInSourcesCount, 1);
  assert.deepEqual(summary.topPaths, [{ path: "/docs/pricing.md", count: 3 }]);
  assert.deepEqual(summary.topQuestions, [{ questionOrTool: "pricing?", outcome: "answered", count: 2 }]);

  const topPathsQuery = queries.find((q) => q.sql.includes("GROUP BY path"));
  assert.ok(topPathsQuery);
  assert.match(topPathsQuery.sql, /host = \$1 AND timestamp >= \$2::timestamptz/);
  assert.match(topPathsQuery.sql, /LIMIT \$3/);
  assert.deepEqual(topPathsQuery.params, ["letter.acme.com", "2026-12-11T00:00:00Z", 5]);
});

test("createSqliteEventStore coalesces omitted optional fields without throwing", async () => {
  const store = createSqliteEventStore({ path: ":memory:" });
  try {
    await store.recordRead({
      host: "letter.acme.com",
      path: "/llms.txt",
      status: 200,
      timestamp: "2026-12-11T10:00:00Z",
    });
    await store.recordConversation({
      host: "letter.acme.com",
      door: "ask_http",
      questionOrTool: "What is Acme?",
      outcome: "answered",
      timestamp: "2026-12-11T10:01:00Z",
    });
    const summary = await store.querySummary({ host: "letter.acme.com" });
    assert.equal(summary.totalReads, 1);
    assert.equal(summary.totalConversations, 1);
    assert.equal(summary.answeredCount, 1);
  } finally {
    await store.close();
  }
});
