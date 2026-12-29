/**
 * Page chrome: the parts of a page that are interface, not content. Navigation, footers, cookie banners,
 * buttons, forms, dialogs, tab strips and app mock-ups read as text to an agent, and /ask then quotes them
 * instead of an answer. Crawl mode (HTML) and repo mode (JSX) both drop them with these rules, and
 * `dropRepeatedChrome` removes what is left that every page repeats.
 */
import type { SourceDocument } from "./repo.js";

/** Elements that are interface wherever they appear. */
const CHROME_TAGS = new Set(["nav", "footer", "button", "form", "select", "option", "label", "input", "textarea", "dialog", "menu", "output", "meter", "progress"]);

/** ARIA roles of interface: site bars, dialogs, tab strips, menus, toolbars and live regions. */
const CHROME_ROLES = new Set([
  "navigation",
  "banner",
  "contentinfo",
  "dialog",
  "alertdialog",
  "tablist",
  "tab",
  "toolbar",
  "menu",
  "menubar",
  "menuitem",
  "search",
  "status",
  "log",
  "marquee",
  "tooltip",
]);

const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

/**
 * A dialog that holds a table is where the page keeps its full price list. Not a cookie dialog, whose words say so up to
 * the end of its table (a link to the cookie policy under a price list says nothing), nor a calendar's grid.
 */
function holdsContentTable(inner: string | undefined): boolean {
  if (inner === undefined || !/<table\b(?![^>]*\brole\s*=\s*["']?(?:grid|presentation))/i.test(inner)) return false;
  const words = inner.slice(0, inner.toLowerCase().lastIndexOf("</table")).replace(/<[^>]+>/g, " ");
  return !/\bcookies?\b/i.test(words);
}

/** The `hidden` attribute itself, not a class of that name; `hidden={false}` shows the element. */
function isHiddenAttr(attrs: string): boolean {
  return /(?:^|\s)hidden(?!\s*=\s*\{\s*false)(?=[\s=/]|$)/i.test(attrs.replace(/"[^"]*"|'[^']*'/g, '""'));
}

/** Class or id words of banners that sit over the page. */
const CHROME_NAMES = /(?:^|[\s_"'{.-])(?:cookie|cookies|consent|gdpr|announcement|announcement-bar|skip-link|skip-to-content)(?=$|[\s_"'}.-])/i;

/**
 * Class or id words of a mock product surface drawn into the page: a fake chat, an app or browser window, a phone
 * frame. Its text is illustration (made-up questions, timestamps, sample numbers), never the site's own answer.
 */
const MOCK_NAMES =
  /(?:^|[\s_"'{.-])(?:mocks?|mock-?up|mock-?ui|fake-?ui|chat-?(?:pane|body|thread|window|mock|demo|preview)|app-?(?:window|frame|preview|mock)|browser-?(?:frame|window|mock)|device-?frame|phone-?(?:frame|mock)|product-?(?:preview|demo|mock)|demo-?(?:window|ui|app|chat))(?=$|[\s_"'}.-])/i;

function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|\\{\\s*["'\`]([^"'\`]*)["'\`]\\s*\\}|([^\\s>]+))`, "i").exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? m[4]) : undefined;
}

/**
 * True when an element is interface rather than content. A `<header>` is chrome unless it holds a heading
 * and no navigation (a hero's or a card's header); pass its inner markup to tell. A dialog is chrome unless it
 * holds a content table (a full price list). A button that opens a disclosure (`aria-expanded`) is an accordion's
 * question, so it stays.
 */
export function isChromeElement(tag: string, attrs: string, inner?: string): boolean {
  const lower = tag.toLowerCase();
  if (lower === "button" && /(?:^|\s)aria-expanded\s*=/i.test(attrs) && !/(?:^|\s)aria-haspopup\s*=/i.test(attrs)) return false;
  const role = attr(attrs, "role")?.trim().toLowerCase();
  const isDialog = lower === "dialog" || (role !== undefined && DIALOG_ROLES.has(role)) || attr(attrs, "aria-modal") === "true";
  if (isDialog && (isHiddenAttr(attrs) || !holdsContentTable(inner))) return true;
  if (!isDialog && CHROME_TAGS.has(lower)) return true;
  if (lower === "header") return inner === undefined ? true : /<nav\b/i.test(inner) || !/<h[1-6]\b/i.test(inner);
  if (!isDialog && role && CHROME_ROLES.has(role)) return true;
  // Hidden from assistive tech: decorative, and not what the page says.
  if (/(?:^|\s)aria-hidden\s*=\s*(?:"true"|'true'|true\b|\{\s*true\s*\})/i.test(attrs)) return true;
  const names = `${attr(attrs, "class") ?? attr(attrs, "classname") ?? ""} ${attr(attrs, "id") ?? ""}`;
  if (CHROME_NAMES.test(names) || MOCK_NAMES.test(names)) return true;
  // className={styles.cookieBanner}
  if (/class(?:name)?\s*=\s*\{[^}]*\b(?:cookie|consent)/i.test(attrs)) return true;
  return false;
}

/** Text a line keeps once Markdown link syntax and list markers are read as plain words. */
function plain(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .replace(/[*_`>#]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const MIN_PAGES = 4;

/**
 * Lines most pages share (a footer blurb, a sign-up form's labels, a repeated call to action) are chrome the
 * per-element rules missed. Each is kept once, on the first page that has it (the homepage first), and
 * dropped from the rest. A line repeated inside one page is kept once there too. Code blocks, table rows and
 * headings are left alone.
 */
export function dropRepeatedChrome(docs: SourceDocument[]): SourceDocument[] {
  const eligible = docs.filter((d) => d.owner === "generated");
  const pagesWith = new Map<string, number>();
  for (const doc of eligible) {
    const seen = new Set<string>();
    for (const line of contentLines(doc.markdown)) {
      const key = plain(line);
      if (key.length < 3 || seen.has(key)) continue;
      seen.add(key);
      pagesWith.set(key, (pagesWith.get(key) ?? 0) + 1);
    }
  }
  const threshold = Math.max(3, Math.ceil(eligible.length * 0.4));
  const repeated = (key: string) => eligible.length >= MIN_PAGES && (pagesWith.get(key) ?? 0) >= threshold;
  const order = [...eligible].sort((a, b) => (a.route === "/" ? -1 : b.route === "/" ? 1 : 0));
  const keptSiteWide = new Set<string>();
  const out = new Map<SourceDocument, SourceDocument>();
  for (const doc of order) {
    const seenHere = new Set<string>();
    let fence = false;
    let first = true;
    const lines = doc.markdown.split("\n").filter((line) => {
      if (/^\s*```/.test(line)) {
        fence = !fence;
        return true;
      }
      if (fence) return true;
      const key = plain(line);
      if (!key) return true;
      // The page's own title line stays.
      if (first && /^#\s/.test(line)) {
        first = false;
        return true;
      }
      first = false;
      // Structure stays: a table's header row and divider, and section headings, repeat across pages by design.
      if (/^\s*\|/.test(line) || /^\s*#{1,6}\s/.test(line)) return true;
      if (key.length >= 40 && seenHere.has(key)) return false;
      seenHere.add(key);
      if (!repeated(key)) return true;
      if (keptSiteWide.has(key)) return false;
      keptSiteWide.add(key);
      return true;
    });
    const markdown = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
    out.set(doc, markdown === doc.markdown ? doc : { ...doc, markdown });
  }
  return docs.map((d) => out.get(d) ?? d);
}

function contentLines(markdown: string): string[] {
  const lines: string[] = [];
  let fence = false;
  let first = true;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence || !line.trim()) continue;
    if (first && /^#\s/.test(line)) {
      first = false;
      continue;
    }
    first = false;
    lines.push(line);
  }
  return lines;
}

/**
 * A line made only of short link labels ("Pricing Docs Blog", "Get started Book a demo") is a link bar or a
 * row of buttons, not content. `isLink(segment)` says which parts of the line were link text.
 */
export function isLinkOnlyLine(segments: Array<{ text: string; link: boolean }>): boolean {
  const linkText = segments.filter((s) => s.link).map((s) => s.text.trim()).filter(Boolean);
  if (linkText.length === 0) return false;
  const rest = segments
    .filter((s) => !s.link)
    .map((s) => s.text)
    .join("")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .replace(/[\s|·•,/–-]+/g, "");
  if (rest.length > 0) return false;
  // A link that is a whole sentence is content.
  return !linkText.some((t) => t.split(/\s+/).length >= 8 || /[.!?]$/.test(t));
}
