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

export interface EventStoreSummaryOptions {
  host?: string;
  since?: string;
  topLimit?: number;
}

export interface EventStoreSummary {
  totalReads: number;
  totalConversations: number;
  answeredCount: number;
  notInSourcesCount: number;
  errorCount: number;
  avgReadLatencyMs: number;
  avgConversationLatencyMs: number;
  topPaths: Array<{ path: string; count: number }>;
  topQuestions: Array<{ questionOrTool: string; count: number; outcome: string }>;
}

export interface EventStore {
  recordRead(event: ReadEvent): Promise<void> | void;
  recordConversation(event: ConversationEvent): Promise<void> | void;
  flush?(): Promise<void> | void;
  querySummary?(options?: EventStoreSummaryOptions): Promise<EventStoreSummary>;
}
