import type { PassageRecord } from "../compiler.js";

export interface Citation {
  route: string;
  title: string;
  canonicalUrl: string;
  quote: string;
  owner: "generated" | "curated" | "evidence";
}

export interface AskResult {
  outcome: "answered" | "not_in_sources";
  answer: string;
  answerFrom: "curated" | "website" | "none";
  citations: Citation[];
  latencyMs: number;
}

export interface AskSynthesizer {
  (question: string, passages: PassageRecord[]): Promise<string | null>;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "do", "does", "for", "from", "how",
  "in", "is", "it", "of", "on", "or", "that", "the", "this", "to", "what", "when", "where",
  "which", "who", "why", "with", "you", "your",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s.-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

export function retrievePassages(question: string, passages: PassageRecord[], limit = 6): PassageRecord[] {
  const qTokens = tokenize(question);
  if (qTokens.length === 0) return [];
  const qLower = question.toLowerCase();

  const scored = passages
    .map((p) => {
      const hay = `${p.title}\n${p.text}`.toLowerCase();
      let score = 0;
      for (const tok of qTokens) {
        if (hay.includes(tok)) score += 2;
        if (p.title.toLowerCase().includes(tok)) score += 1.5;
      }
      if (hay.includes(qLower)) score += 5;
      // Curated overrides and signed evidence rank ahead of generated pages on ties.
      if (p.owner === "curated" || p.owner === "evidence") score += 0.5;
      return { passage: p, score };
    })
    .filter((s) => s.score >= 2)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((s) => s.passage);
}

function bestQuote(passage: PassageRecord, question: string): string {
  const tokens = tokenize(question);
  const lines = passage.text
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, "").trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return passage.text.slice(0, 220);

  let best = lines[0];
  let bestScore = -1;
  for (const line of lines) {
    const low = line.toLowerCase();
    const score = tokens.reduce((acc, t) => acc + (low.includes(t) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = line;
    }
  }
  return best.slice(0, 280);
}

/**
 * Grounded Q&A engine: answers strictly from retrieved passages with exact quotes.
 * Optional BYOK synthesizer may compose prose, but every citation is verified against
 * the retrieved passage text.
 */
export async function answerQuestion(options: {
  question: string;
  passages: PassageRecord[];
  synthesizer?: AskSynthesizer;
}): Promise<AskResult> {
  const start = Date.now();
  const q = options.question.trim();
  if (!q) {
    return {
      outcome: "not_in_sources",
      answer: "No question provided.",
      answerFrom: "none",
      citations: [],
      latencyMs: Date.now() - start,
    };
  }

  const hits = retrievePassages(q, options.passages, 5);
  if (hits.length === 0) {
    return {
      outcome: "not_in_sources",
      answer: "Not covered in published site sources.",
      answerFrom: "none",
      citations: [],
      latencyMs: Date.now() - start,
    };
  }

  const citations: Citation[] = hits.slice(0, 3).map((p) => ({
    route: p.route,
    title: p.title,
    canonicalUrl: p.canonicalUrl,
    quote: bestQuote(p, q),
    owner: p.owner,
  }));

  let answer = citations.map((c) => `${c.quote} (${c.canonicalUrl})`).join("\n\n");
  if (options.synthesizer) {
    try {
      const synthesized = await options.synthesizer(q, hits);
      if (synthesized && synthesized.trim().length > 0) {
        answer = synthesized.trim();
      }
    } catch {
      // Fall back to grounded extractive quotes on provider error.
    }
  }

  const hasCurated = citations.some((c) => c.owner === "curated" || c.owner === "evidence");
  return {
    outcome: "answered",
    answer,
    answerFrom: hasCurated ? "curated" : "website",
    citations,
    latencyMs: Date.now() - start,
  };
}

export function formatNlwebResponse(question: string, result: AskResult): Record<string, unknown> {
  return {
    _meta: {
      version: "0.55",
      outcome: result.outcome,
      answer_from: result.answerFrom,
      latency_ms: result.latencyMs,
    },
    query: { text: question },
    answer: result.answer,
    results: result.citations.map((c, idx) => ({
      rank: idx + 1,
      name: c.title,
      url: c.canonicalUrl,
      description: c.quote,
      grounding: {
        owner: c.owner,
        evidence: c.quote,
      },
    })),
  };
}
