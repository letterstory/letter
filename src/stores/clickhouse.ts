import type { ConversationEvent, EventStore, ReadEvent } from "./interface.js";

export interface ClickHouseStoreOptions {
  /** ObsessionDB or ClickHouse HTTP endpoint, e.g. https://... */
  url: string;
  token?: string;
  database?: string;
  fetchImpl?: typeof fetch;
}

/**
 * ClickHouse / ObsessionDB HTTP EventStore adapter (zero external dependencies).
 * Inserts via JSONEachRow and swallows network failures so serving never blocks.
 */
export function createClickHouseEventStore(options: ClickHouseStoreOptions): EventStore {
  const fetchFn = options.fetchImpl ?? fetch;
  const baseUrl = options.url.replace(/\/+$/, "");
  const db = options.database ?? "default";

  async function insertRow(table: string, row: Record<string, unknown>): Promise<void> {
    const query = encodeURIComponent(`INSERT INTO ${db}.${table} FORMAT JSONEachRow`);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.token) headers["authorization"] = `Bearer ${options.token}`;
    try {
      await fetchFn(`${baseUrl}/?query=${query}`, {
        method: "POST",
        headers,
        body: `${JSON.stringify(row)}\n`,
      });
    } catch {
      // Non-blocking telemetry: never fail serving.
    }
  }

  return {
    async recordRead(event: ReadEvent) {
      await insertRow("agent_site_reads", { ...event });
    },
    async recordConversation(event: ConversationEvent) {
      await insertRow("agent_site_conversations", { ...event });
    },
  };
}
