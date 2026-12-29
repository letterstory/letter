import assert from "node:assert/strict";
import { test } from "node:test";
import { isChromeElement } from "../dist/sources/chrome.js";
import { crawlPublicSite } from "../dist/sources/crawl.js";

async function read(body) {
  const html = `<!doctype html><html><head><title>Pricing</title></head><body><main><h1>Pricing</h1>${body}</main></body></html>`;
  const [page] = await crawlPublicSite({
    siteUrl: "https://acme.com/",
    maxPages: 1,
    fetchImpl: async (url) =>
      new URL(String(url)).pathname === "/"
        ? new Response(html, { headers: { "content-type": "text/html" } })
        : new Response("", { status: 404 }),
  });
  return page.markdown;
}

test("a row's name in a tooltip button is kept with its values", async () => {
  const md = await read(`<table><thead><tr><th></th><th>Free</th><th>Pro</th></tr></thead><tbody>
    <tr><td><button type="button" data-tooltip="">Data retention</button></td><td><span>1 day</span></td><td>30 days</td></tr>
    <tr><th scope="row"><button type="button">Seats</button></th><td>1</td><td>10</td></tr></tbody></table>`);
  assert.match(md, /Data retention \| 1 day \| 30 days/);
  assert.match(md, /Seats \| 1 \| 10/);
});

test("a button that is an action in a table is still dropped", async () => {
  const md = await read(`<table><tr><th>Plan</th><th>Pro <button>Start trial</button></th></tr>
    <tr><td>Export <button aria-label="More">What is this?</button></td><td><button>Upgrade now</button></td></tr>
    <tr><td><button>Edit row</button><button>Delete row</button></td><td>Included</td></tr></table>`);
  assert.match(md, /Plan \| Pro/);
  assert.match(md, /Export/);
  assert.doesNotMatch(md, /Start trial|What is this|Upgrade now|Edit row|Delete row/);
});

test("a price list in a dialog is kept, and other dialogs are dropped", async () => {
  const md = await read(`<p>Plans start at $25.</p>
    <dialog><button>Close</button><h2>Full price list</h2><table><tr><th>Requests</th><th>USD</th></tr><tr><th>1M</th><td>$39</td></tr></table></dialog>
    <div role="dialog" aria-modal="true"><p>Enter your work email.</p></div>
    <div role="dialog"><p>We use cookies.</p><table><tr><td>_ga</td><td>2 years</td></tr></table></div>
    <div role="dialog"><table role="grid"><tr><td>Mon</td><td>14</td></tr></table></div>
    <dialog hidden><table><tr><td>Old price</td><td>$99</td></tr></table></dialog>`);
  assert.match(md, /Full price list/);
  assert.match(md, /1M \| \$39/);
  assert.doesNotMatch(md, /Close|work email|_ga|Mon|Old price/);
});

test("a hidden tooltip beside a row's name leaves the name", async () => {
  const md = await read(`<table><tr><th><button>Retention</button><span role="tooltip" hidden>Help text</span></th><td>30 days</td></tr>
    <tr><th><span aria-hidden="true">i</span><button>Seats</button></th><td>10</td></tr></table>`);
  assert.match(md, /Retention \| 30 days/);
  assert.match(md, /Seats \| 10/);
  assert.doesNotMatch(md, /Help text/);
});

test("a cookie policy link under a price list doesn't hide the prices", async () => {
  const md = await read(`<dialog><table><tr><th>1M</th><td>$39</td></tr></table><a href="/cookies">Cookie policy</a></dialog>`);
  assert.match(md, /1M \| \$39/);
});

test("a dialog that says it is about cookies under its table is dropped", async () => {
  const md = await read(`<p>Plans start at $25.</p><div role="dialog"><table><tr><td>_ga</td><td>2 years</td></tr></table><p>We use cookies. <a href="/privacy">Read more</a></p></div>`);
  assert.doesNotMatch(md, /_ga|We use cookies/);
});

test("a hidden dialog stays dropped in repo mode, which judges elements by this rule alone", () => {
  const table = "<table><tr><td>Old price</td><td>$99</td></tr></table>";
  assert.equal(isChromeElement("dialog", " hidden", table), true);
  assert.equal(isChromeElement("dialog", " hidden={true}", table), true);
  assert.equal(isChromeElement("dialog", " hidden={false}", table), false);
  assert.equal(isChromeElement("dialog", ' className="hidden md:block"', table), false);
});
