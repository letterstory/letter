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
  // Filler a question carries and a page rarely says: "Is there a free plan?" is about "free" and "plan".
  "there", "any", "some", "get", "i", "we", "our", "us", "my", "if", "was", "were", "been", "being", "may", "might",
  "know", "need", "want", "please", "also", "just", "really", "they", "them", "their", "its", "into", "than", "then",
]);

function tokenize(text: string): string[] {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/\p{M}+/gu, "")
    .replace(/[^\p{L}\p{N}\s.-]/gu, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

/** Words a question and a page use for the same thing; each group matches as one term. */
const SAME_TERM: string[][] = [["cost", "costs", "price", "prices", "pricing", "priced", "fee", "fees"]];
const TERM_OF = new Map(SAME_TERM.flatMap((group) => group.map((w) => [w, group[0]] as const)));

/**
 * A word's stem, so "compliant" meets "compliance", "integrate" meets "integrations" and "certification" meets
 * "certified": a common ending comes off, and a stem up to nine letters is read by its first seven. A longer one
 * stays whole, so "internationalization" never meets "internal".
 */
function stem(word: string): string {
  if (/\d/.test(word) || /[^a-z.-]/.test(word) || word.length <= 4) return word;
  const cut = (s: string) => (s.length > 9 ? s : s.slice(0, 7));
  for (const suffix of ["ations", "ation", "ances", "ance", "ants", "ant", "ents", "ent", "ings", "ing", "ated", "ates", "ate", "ies", "ed", "es", "s"]) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 4) return cut(word.slice(0, -suffix.length));
  }
  return cut(word);
}

function terms(text: string): string[] {
  return tokenize(text).map((w) => TERM_OF.get(w) ?? stem(w));
}

/**
 * What a question is about, when the words say so: the routes that usually answer it and what a line
 * that answers it looks like. "Is there a free plan?" is a pricing question even where the pricing page
 * never says "plan".
 */
interface Intent {
  words: Set<string>;
  route: RegExp;
  answers: RegExp;
}

const INTENTS: Intent[] = [
  {
    words: stems(["cost", "plan", "plans", "free", "paid", "pay", "subscription", "tier", "tiers", "trial", "billing", "cheap", "expensive", "afford", "discount"]),
    route: /pric|plans?\b|billing/i,
    answers: /[$€£]\s?\d|\b\d[\d,.]*\s?(?:usd|eur)\b|\bfree\b|\bper (?:user|seat|member|month|year)\b|\/\s?(?:mo|month|user|seat|yr|year)\b|\bcustom\b/i,
  },
  {
    words: stems(["secure", "security", "soc", "soc2", "gdpr", "hipaa", "iso", "compliance", "compliant", "encrypt", "encryption", "sso", "saml", "pentest"]),
    route: /security|trust|compliance/i,
    answers: /\bsoc ?2\b|\biso ?27001\b|\bgdpr\b|\bhipaa\b|\bencrypt|\bsaml\b|\bsso\b|\bcomplian/i,
  },
  {
    words: stems(["job", "jobs", "hiring", "hire", "career", "careers", "role", "roles", "openings"]),
    route: /careers?|jobs?|hiring/i,
    answers: /\bhiring\b|\brole|\bjoin\b|\bopen positions?\b/i,
  },
  {
    words: stems(["integrate", "integrates", "integration", "integrations", "connect", "connects"]),
    route: /integrations?/i,
    answers: /\bintegrat|\bconnect/i,
  },
];

function stems(words: string[]): Set<string> {
  return new Set(words.map((w) => TERM_OF.get(w) ?? stem(w)));
}

/** Words that ask what the site is, rather than about one thing on it ("What does Acme offer?"). */
const OVERVIEW_WORDS = stems(["offer", "offers", "overview", "product", "products", "service", "services", "company", "business", "summary"]);

/** The site's own address as a question writes it ("acme.com", "acme"), from the passages' canonical URLs. */
function siteTerms(passages: PassageRecord[]): Set<string> {
  const out = new Set<string>();
  for (const p of passages) {
    let host: string;
    try {
      host = new URL(p.canonicalUrl).hostname.replace(/^www\./, "");
    } catch {
      continue;
    }
    for (const t of terms(host)) out.add(t);
    for (const t of terms(host.split(".")[0])) out.add(t);
  }
  return out;
}

/**
 * A question that names only the site and what it is ("What does acme.com offer?", "What is Acme?" once the
 * brand is dropped) is answered by the site's home page: the page where a site says what it is, whether or not
 * it repeats its own domain or the word "offer".
 */
function overviewIntent(passages: PassageRecord[]): Intent {
  return {
    words: new Set([...OVERVIEW_WORDS, ...siteTerms(passages)]),
    route: /^\/(?:index(?:\.html?)?|about(?:-us)?)?\/?$/i,
    answers: /\S+(?:\s+\S+){5,}[.!?](?:\s|$)/,
  };
}

function intentsOf(question: string, passages: PassageRecord[] = []): Intent[] {
  const words = terms(question);
  const found = INTENTS.filter((i) => words.some((w) => i.words.has(w)));
  const overview = overviewIntent(passages);
  if (words.length > 0 && words.every((w) => overview.words.has(w))) found.push(overview);
  return found;
}

/** True when every term of the question only names what it is about ("How much does it cost?"). */
function onlyIntentWords(qTerms: string[], intents: Intent[]): boolean {
  return qTerms.length > 0 && qTerms.every((t) => intents.some((i) => i.words.has(t)));
}

/** How much a term tells pages apart: rare terms count more than ones on every passage. */
function termWeights(qTerms: string[], passages: PassageRecord[]): Map<string, number> {
  const df = new Map(qTerms.map((t) => [t, 0]));
  for (const p of passages) {
    const pTerms = new Set(terms(`${p.title}\n${p.text}`));
    for (const t of qTerms) if (pTerms.has(t)) df.set(t, df.get(t)! + 1);
  }
  const n = Math.max(passages.length, 1);
  return new Map(qTerms.map((t) => [t, Math.log(1 + n / (df.get(t)! + 1))]));
}

/**
 * The question's terms, minus ones on most of the site's pages (usually the brand name), which can't
 * tell a page that answers from one that doesn't. All are kept when nothing else is left.
 */
function questionTerms(question: string, passages: PassageRecord[]): string[] {
  const qTerms = [...new Set(terms(question))];
  const routes = new Set(passages.map((p) => p.route));
  if (qTerms.length < 2 || routes.size < 4) return qTerms;
  const routesWith = new Map(qTerms.map((t) => [t, new Set<string>()]));
  for (const p of passages) {
    const pTerms = new Set(terms(`${p.title}\n${p.text}`));
    for (const t of qTerms) if (pTerms.has(t)) routesWith.get(t)!.add(p.route);
  }
  const telling = qTerms.filter((t) => routesWith.get(t)!.size / routes.size <= 0.6);
  return telling.length > 0 ? telling : qTerms;
}

export function retrievePassages(question: string, passages: PassageRecord[], limit = 6): PassageRecord[] {
  const qTokens = questionTerms(question, passages);
  if (qTokens.length === 0) return [];
  const qLower = question.toLowerCase();
  const minMatchedTokens = qTokens.length === 1 ? 1 : Math.max(2, Math.ceil(qTokens.length * 0.5));
  const weights = termWeights(qTokens, passages);
  const intents = intentsOf(question, passages);
  const intentOnly = onlyIntentWords(qTokens, intents);

  const scored = passages
    .map((p) => {
      const hay = `${p.title}\n${p.text}`.toLowerCase();
      const hayTokens = new Set(terms(hay));
      const titleTokens = new Set(terms(p.title));
      let matchedTokens = 0;
      let titleMatchedTokens = 0;
      let score = 0;
      for (const tok of qTokens) {
        const w = weights.get(tok) ?? 1;
        if (hayTokens.has(tok)) {
          matchedTokens += 1;
          score += 2 * w;
        }
        if (titleTokens.has(tok)) {
          titleMatchedTokens += 1;
          score += 1.5 * w;
        }
      }
      const exactPhrase = hay.includes(qLower);
      if (exactPhrase) score += 5;
      // The page a question of this kind is usually answered on (pricing for "is there a free plan?") counts
      // as naming every word that only says what the question is about.
      const onIntentRoute = intents.some((i) => i.route.test(p.route) && i.answers.test(p.text));
      if (onIntentRoute) {
        score += 2;
        for (const tok of qTokens) if (intents.some((i) => i.words.has(tok))) score += 2 * (weights.get(tok) ?? 1);
      }
      // Signed evidence takes highest trust provenance, followed by curated overrides, then generated pages.
      if (p.owner === "evidence") score += p.verified ? 1.0 : 0.75;
      else if (p.owner === "curated") score += 0.5;
      const strongTitleCoverage = titleMatchedTokens >= 1 && matchedTokens / qTokens.length >= 0.5;
      return { passage: p, score, matchedTokens, exactPhrase, strongTitleCoverage, onIntentRoute };
    })
    .filter(
      (s) =>
        s.exactPhrase ||
        s.matchedTokens >= minMatchedTokens ||
        s.strongTitleCoverage ||
        (s.onIntentRoute && (s.matchedTokens >= 1 || intentOnly)),
    )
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

/**
 * The line of a passage that answers the question: the one naming the question's rarest terms, or for a
 * question of a known kind, one that looks like its answer (a price for a pricing question). A bare figure
 * ("$10 per user/month") is quoted with the heading it sits under ("Basic: $10 per user/month").
 * Null when no line has any of it: the passage only matched on its other lines' words, so quoting it would
 * quote something unrelated.
 */
function bestQuote(passage: PassageRecord, qTerms: string[], weights: Map<string, number>, intents: Intent[]): { quote: string; score: number } | null {
  let heading = "";
  let headingScore = 0;
  let best: string | null = null;
  let bestScore = 0;
  let intentWeight = 0;
  for (const t of qTerms) if (intents.some((i) => i.words.has(t))) intentWeight += 2 * (weights.get(t) ?? 1);
  const termScore = (text: string) => {
    const set = new Set(terms(text));
    let s = 0;
    for (const t of qTerms) if (set.has(t)) s += 2 * (weights.get(t) ?? 1);
    return s;
  };
  let fence = false;
  for (const raw of passage.text.split(/\r?\n/)) {
    // A code sample shows how to call something; it is not a statement to quote.
    if (/^\s*```/.test(raw)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const line = raw.replace(/^#+\s*/, "").replace(/^[-*]\s+/, "").trim();
    if (!line) continue;
    // A heading names the topic; it is the context of the lines under it, never the answer itself,
    // unless it is a value ("#### $20/seat/month" under "### Team").
    const isValue = line.split(/\s+/).length <= 5 && /^(?:[$€£]\s?\d.*|\d[\d,.]*\s?(?:usd|eur).*)$/i.test(line);
    if (/^#{1,6}\s/.test(raw) && !isValue) {
      heading = line === passage.title ? "" : line;
      headingScore = heading ? termScore(heading) : 0;
      continue;
    }
    let score = termScore(line);
    const answers = intents.some((i) => i.answers.test(line));
    // Looking like the answer counts as much as naming what the question is about.
    if (answers) score += Math.max(intentWeight, 1.5) + (/\d/.test(line) ? 1 : 0);
    if (score === 0) continue;
    const words = line.split(/\s+/).length;
    // A short value ("$500 / month") is about the heading it sits under ("Pro"), so it shares its words.
    const isValueLine = words < 6 && (answers || /\d/.test(line));
    score += headingScore * (isValueLine ? 1 : 0.5);
    if (words >= 6 && /[.!?](\s|$)/.test(line)) score += 0.75;
    // A short line that is neither a sentence nor a value ("Agent Site agents.letter.dev") is a label.
    else if (words < 6 && !isValueLine) score *= 0.5;
    // A bare figure ("$500 / month") says nothing without its heading ("Pro"); any other line is quoted as written.
    const quote = isValueLine && heading && /^[$€£\d]/.test(line) ? `${heading.replace(/[.:]$/, "")}: ${line}` : line;
    if (score > bestScore) {
      bestScore = score;
      best = quote;
    }
  }
  return best ? { quote: best.slice(0, 280), score: bestScore } : null;
}

/** The text's first `max` characters, back to a line's end, or to a word's when that would lose most of it. */
function cutText(text: string, max: number): string {
  const cut = text.slice(0, max);
  const line = cut.lastIndexOf("\n");
  const end = line > max / 2 ? line : cut.lastIndexOf(" ");
  return (end > 0 ? cut.slice(0, end) : cut).trim();
}

/** Room for five passages of the usual size. */
const ANSWER_MAX_CHARS = 6000;

/**
 * The answer when no model writes one: the passages themselves, each under its page's address. The reader is an agent,
 * so it picks the line. Picking it here gave the wrong one more often than not: over 25 real questions the lines held
 * the fact for 7, the passages for 19.
 */
function passagesAnswer(found: PassageRecord[]): { answer: string; used: PassageRecord[] } {
  const parts: string[] = [];
  let left = ANSWER_MAX_CHARS;
  for (const p of found) {
    const text = p.text.trim();
    // A passage is about 900 characters, but one long paragraph or code block is never split.
    const kept = text.length > left ? `${cutText(text, left)} …` : text;
    parts.push(`From ${p.canonicalUrl}\n\n${kept}`);
    left -= kept.length;
    if (left < 200) break;
  }
  return { answer: parts.join("\n\n---\n\n"), used: found.slice(0, parts.length) };
}

/**
 * Grounded Q&A engine: answers with the retrieved passages, and cites each page with an exact short quote.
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
  const qTerms = questionTerms(q, options.passages);
  const weights = termWeights(qTerms, options.passages);
  const intents = intentsOf(q, options.passages);

  // A sentence many pages share (a footer or a repeated blurb) is quoted once; the next passage takes its place.
  // A passage with no line that names the question's terms or looks like its answer is not quoted at all.
  const seenQuotes = new Set<string>();
  const candidates: Array<{ p: PassageRecord; quote: string; score: number }> = [];
  for (const p of hits) {
    const best = bestQuote(p, qTerms, weights, intents);
    if (!best) continue;
    const key = best.quote.toLowerCase().replace(/\s+/g, " ").trim();
    if (seenQuotes.has(key)) continue;
    seenQuotes.add(key);
    candidates.push({ p, ...best });
  }
  // Pages stay in the order retrieval ranked them; within a page, its best quote leads, and between equals
  // the one higher on the page (where a page sums itself up).
  const routeRank = new Map<string, number>();
  for (const c of candidates) if (!routeRank.has(c.p.route)) routeRank.set(c.p.route, routeRank.size);
  const position = (p: PassageRecord) => Number(p.id.match(/#p(\d+)$/)?.[1] ?? 0);
  const found = candidates.map((c) => c.p); // retrieval's own order: the best match leads the answer
  const quoted = [...candidates]
    .sort(
      (a, b) =>
        routeRank.get(a.p.route)! - routeRank.get(b.p.route)! || b.score - a.score || position(a.p) - position(b.p),
    )
    .slice(0, 3);
  if (quoted.length === 0) {
    return {
      outcome: "not_in_sources",
      answer: "Not covered in published site sources.",
      answerFrom: "none",
      citations: [],
      latencyMs: Date.now() - start,
    };
  }
  const citations: Citation[] = quoted.map(({ p, quote }) => ({
    route: p.route,
    title: p.title,
    canonicalUrl: p.canonicalUrl,
    quote,
    owner: p.owner,
    origin: p.origin ?? (p.owner === "curated" ? "curated" : p.owner === "evidence" ? "evidence" : "website"),
    ...(p.sourceHash ? { source_hash: p.sourceHash } : {}),
    ...(p.owner === "evidence" || p.verified !== undefined ? { verified: Boolean(p.verified) } : {}),
    ...(p.signedAt ? { signed_at: p.signedAt } : {}),
    ...(p.evidenceHash ? { evidence_hash: p.evidenceHash } : {}),
  }));

  let { answer, used } = passagesAnswer(found);
  if (options.synthesizer) {
    try {
      const synthesized = await options.synthesizer(q, hits);
      if (synthesized && synthesized.trim().length > 0 && isSynthesizedAnswerGrounded(synthesized.trim(), hits)) {
        answer = synthesized.trim();
        used = quoted.map((c) => c.p);
      }
    } catch {
      // Fall back to the passages on provider error.
    }
  }

  const hasCurated = used.some((p) => p.owner === "curated" || p.owner === "evidence");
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
