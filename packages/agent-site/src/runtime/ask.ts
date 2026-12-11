import type { PassageRecord } from "../compiler.js";

export interface Citation {
  route: string;
  title: string;
  canonicalUrl: string;
  quote: string;
  owner: "generated" | "curated" | "evidence";
  origin: "curated" | "website" | "evidence";
  source_hash?: string;
  verified?: boolean;
  signed_at?: string;
  evidence_hash?: string;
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
  "a", "about", "an", "and", "are", "as", "at", "be", "by", "can", "could", "do", "does",
  "for", "from", "had", "has", "have", "how", "in", "is", "it", "many", "me", "much", "of",
  "on", "or", "should", "tell", "that", "the", "this", "to", "what", "when", "where",
  "which", "who", "why", "will", "with", "would", "you", "your",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s.-]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

export function retrievePassages(question: string, passages: PassageRecord[], limit = 6): PassageRecord[] {
  const qTokens = [...new Set(tokenize(question))];
  if (qTokens.length === 0) return [];
  const qLower = question.toLowerCase();
  const minMatchedTokens = qTokens.length === 1 ? 1 : Math.max(2, Math.ceil(qTokens.length * 0.5));

  const scored = passages
    .map((p) => {
      const hay = `${p.title}\n${p.text}`.toLowerCase();
      const hayTokens = new Set(tokenize(hay));
      const titleTokens = new Set(tokenize(p.title));
      let matchedTokens = 0;
      let titleMatchedTokens = 0;
      let score = 0;
      for (const tok of qTokens) {
        if (hayTokens.has(tok)) {
          matchedTokens += 1;
          score += 2;
        }
        if (titleTokens.has(tok)) {
          titleMatchedTokens += 1;
          score += 1.5;
        }
      }
      const exactPhrase = hay.includes(qLower);
      if (exactPhrase) score += 5;
      // Signed evidence takes highest trust provenance, followed by curated overrides, then generated pages.
      if (p.owner === "evidence") score += p.verified ? 1.0 : 0.75;
      else if (p.owner === "curated") score += 0.5;
      const strongTitleCoverage = titleMatchedTokens >= 1 && matchedTokens / qTokens.length >= 0.5;
      return { passage: p, score, matchedTokens, exactPhrase, strongTitleCoverage };
    })
    .filter((s) => s.exactPhrase || s.matchedTokens >= minMatchedTokens || s.strongTitleCoverage)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, limit).map((s) => s.passage);
}

function extractSignedNumbers(text: string): string[] {
  const out: string[] = [];
  const regex = /(?:^|[^a-z0-9])(-?\d+(?:[.,]\d+)*)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    out.push(match[1].replace(/,/g, ""));
  }
  return out;
}

function isSynthesizedAnswerGrounded(synthesized: string, passages: PassageRecord[]): boolean {
  const sourceText = passages.map((p) => `${p.title}\n${p.text}`).join("\n");
  const sourceTokens = new Set(tokenize(sourceText));
  const answerTokens = [...new Set(tokenize(synthesized))];
  if (answerTokens.length === 0) return false;

  // Every signed numeric claim (prices, limits, deltas, versions) must appear in sources with the same sign.
  const sourceNumbers = new Set(extractSignedNumbers(sourceText));
  const answerNumbers = extractSignedNumbers(synthesized);
  if (answerNumbers.some((n) => !sourceNumbers.has(n))) return false;

  const supported = answerTokens.filter((t) => sourceTokens.has(t)).length;
  return supported / answerTokens.length >= 0.6;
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
    origin: p.origin ?? (p.owner === "curated" ? "curated" : p.owner === "evidence" ? "evidence" : "website"),
    ...(p.sourceHash ? { source_hash: p.sourceHash } : {}),
    ...(p.owner === "evidence" || p.verified !== undefined ? { verified: Boolean(p.verified) } : {}),
    ...(p.signedAt ? { signed_at: p.signedAt } : {}),
    ...(p.evidenceHash ? { evidence_hash: p.evidenceHash } : {}),
  }));

  let answer = citations.map((c) => `${c.quote} (${c.canonicalUrl})`).join("\n\n");
  if (options.synthesizer) {
    try {
      const synthesized = await options.synthesizer(q, hits);
      if (synthesized && synthesized.trim().length > 0 && isSynthesizedAnswerGrounded(synthesized.trim(), hits)) {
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
        origin: c.origin,
        ...(c.source_hash ? { source_hash: c.source_hash } : {}),
        ...(c.verified !== undefined ? { verified: c.verified } : {}),
        ...(c.signed_at ? { signed_at: c.signed_at } : {}),
        ...(c.evidence_hash ? { evidence_hash: c.evidence_hash } : {}),
        evidence: c.quote,
      },
    })),
  };
}
