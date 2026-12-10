export interface ReadEvent {
  host: string;
  path: string;
  status: number;
  userAgent: string;
  representation: string;
  latencyMs: number;
  timestamp: string;
}

export interface ConversationEvent {
  host: string;
  door: "ask_http" | "ask_nlweb" | "mcp" | "webmcp";
  questionOrTool: string;
  outcome: "answered" | "not_in_sources" | "error";
  answerFrom: "curated" | "website" | "none";
  citations: string[];
  latencyMs: number;
  userAgent: string;
  timestamp: string;
}

export interface EventStore {
  recordRead(event: ReadEvent): Promise<void> | void;
  recordConversation(event: ConversationEvent): Promise<void> | void;
}
