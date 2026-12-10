import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { ConversationEvent, EventStore, ReadEvent } from "./interface.js";

export function createJsonlEventStore(filePath?: string): EventStore & {
  reads: ReadEvent[];
  conversations: ConversationEvent[];
} {
  const reads: ReadEvent[] = [];
  const conversations: ConversationEvent[] = [];

  async function append(kind: string, payload: unknown): Promise<void> {
    if (!filePath) return;
    await mkdir(path.dirname(filePath), { recursive: true });
    await appendFile(filePath, `${JSON.stringify({ kind, ...payload as object })}\n`, "utf8");
  }

  return {
    reads,
    conversations,
    async recordRead(event) {
      reads.push(event);
      await append("read", event);
    },
    async recordConversation(event) {
      conversations.push(event);
      await append("conversation", event);
    },
  };
}
