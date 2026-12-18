/**
 * Consent acceptance test: every form with a consent box sends what the visitor agreed to,
 * an abandoner is never a front_page lead, and the relay adds the IP.
 *
 * Network is mocked: nothing reaches the CRM, Netlify Forms or any vendor.
 *   PLAYWRIGHT_MODULE=../Axiant-Partners-CRM/node_modules/playwright node scripts/tests/form-consent.test.mjs
 * Set SHOTS=<dir> to keep screenshots.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { chromium } = (() => {
  try { return require("playwright"); } catch { return require(path.resolve(process.env.PLAYWRIGHT_MODULE || "playwright")); }
})();
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".webp": "image/webp", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (p.endsWith("/")) p += "index.html";
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? "PASS" : "FAIL"}  ${msg}`); if (!ok) failed++; };

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const VERSION = read("terms-and-conditions.html").match(/name="ax-terms-version" content="([^"]+)"/)?.[1];
const CONSENT = /I agree to the Privacy Policy and Terms and Conditions, and I consent to receive calls from Axiant Partners .* Consent is not a condition of any purchase\.$/;
const block = (f, id) => read(f).match(new RegExp(`id="${id}"[^>]*>\\s*(<span>[\\s\\S]*?</span>)`))?.[1];

/* ── static: one version everywhere, one wording on the three forms ── */
for (const f of ["match.html", "index.html", "contact.html", "consolidate.html", "rightmfgsystems.html",
  ...["equipment-quick", "equipment", "line-of-credit", "merchant-cash-advance", "working-capital"].map((d) => `get-matched/${d}/index.html`)])
  check(read(f).includes(`name="ax-terms-version" content="${VERSION}"`), `${f} carries the Terms version ${VERSION}`);
const original = block("match.html", "agreeToTerms");
check(!!original && block("index.html", "quoteAgreeToTerms") === original, "homepage consent is match.html's, byte for byte");
check(!!original && block("contact.html", "contactAgreeToTerms") === original, "contact consent is match.html's, byte for byte");

const browser = await chromium.launch();
async function open(url, viewport) {
  const page = await browser.newPage({ viewport: viewport || { width: 1280, height: 900 } });
  const crm = [], forms = [], errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.dismiss());
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    if (u.pathname === "/.netlify/functions/apply") {
      crm.push(JSON.parse(route.request().postData() || "{}"));
      return route.fulfill({ status: 200, contentType: "application/json", body: '{"ok":true}' });
    }
    if (route.request().method() === "POST") { forms.push(new URLSearchParams(route.request().postData() || "")); return route.fulfill({ status: 200, body: "" }); }
    return route.continue();
  });
  await page.goto(origin + url, { waitUntil: "load" });
  return { page, crm, forms, errors };
}
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name) }); };
const agreed = (lead, where) => {
  check(lead?.termsAccepted === true, `${where}: termsAccepted true`);
  check(lead?.termsVersion === VERSION, `${where}: termsVersion ${lead?.termsVersion}`);
  check(CONSENT.test(lead?.consentText || ""), `${where}: consentText is the wording shown`);
  check(Math.abs(Date.now() - Date.parse(lead?.consentAt)) < 60_000, `${where}: consentAt is now`);
  check(lead?.consent?.accepted === true && lead.consent.wording === lead.consentText, `${where}: consent block agrees with the fields`);
  check(!Object.keys(lead || {}).some((k) => /(^|_)ip$/i.test(k)), `${where}: no IP from the browser`);
};

try {
  /* ── homepage ── */
  {
    const { page, crm, forms, errors } = await open("/index.html");
    await page.fill("#quoteForm [name=firstName]", "Test"); await page.fill("#quoteForm [name=lastName]", "Person");
    await page.fill("#quoteForm [name=email]", "t@example.com"); await page.fill("#quoteForm [name=phone]", "5555550100");
    await page.locator("#quoteForm").scrollIntoViewIfNeeded(); await shot(page, "home.png");
    await page.click("#quoteForm button[type=submit]"); await page.waitForTimeout(300);
    check(crm.length === 0, "homepage: unticked box sends nothing");
    await page.check("#quoteAgreeToTerms"); await page.click("#quoteForm button[type=submit]");
    await page.waitForURL("**/thank-you.html", { waitUntil: "commit" });
    const lead = crm[0];
    check(lead?.form_type === "front_page" && lead.lead_type === "homepage-quote", "homepage: front_page / homepage-quote");
    agreed(lead, "homepage");
    check(forms[0]?.get("termsAccepted") === "true" && forms[0].get("termsVersion") === VERSION && !!forms[0].get("consentAt"), "homepage: Netlify copy carries the consent");
    check(!errors.length, `homepage: no script errors ${errors}`);
    await page.close();
  }
  /* ── contact ── */
  for (const full of [true, false]) {
    const { page, crm, errors } = await open("/contact.html");
    await page.fill("#contactName", "Test Person"); await page.fill("#contactEmail", "t@example.com");
    await page.selectOption("#contactSubject", "loan-question"); await page.fill("#contactMessage", "Hello");
    if (full) {
      await page.selectOption("#contactLoanType", "equipment"); await page.fill("#contactLoanAmount", "50000");
      await page.selectOption("#contactMonthlyRevenue", "$50,000+"); await page.selectOption("#contactCreditScore", "699-650");
      await page.locator("#contactLoanType").scrollIntoViewIfNeeded(); await shot(page, "contact.png");
      await page.click("#contactForm button[type=submit]"); await page.waitForTimeout(300);
      check(crm.length === 0, "contact: unticked box sends nothing");
    }
    await page.check("#contactAgreeToTerms"); await page.click("#contactForm button[type=submit]");
    await page.waitForSelector("#contactThankYou", { state: "visible" });
    const lead = crm[0];
    check(lead?.form_type === "contact", "contact: form_type contact");
    if (full) {
      check(lead.loanType === "equipment" && lead.loanAmount === "50000" && lead.monthlyRevenue === "$50,000+" && lead.creditScore === "699-650", "contact: financing fields sent");
      agreed(lead, "contact");
    } else check(lead.loanType === "" && lead.creditScore === "", "contact: financing fields are optional");
    check(!errors.length, `contact: no script errors ${errors}`);
    await page.close();
  }
  /* ── applications, desktop then phone ── */
  for (const [url, size] of [["/match.html", null], ["/match.html", { width: 390, height: 844 }], ["/get-matched/equipment/index.html", null]]) {
    const where = `${url}${size ? " (phone)" : ""}`;
    const { page, crm, forms, errors } = await open(url, size);
    await page.evaluate(() => {
      const set = (id, v) => { const e = document.getElementById(id); if (!e) return; if (e.tagName === "SELECT") e.selectedIndex = 1; else e.value = v; };
      set("loanAmount", "50000"); set("loanType"); set("monthlyRevenue"); set("zipCode", "33432"); set("creditScore"); set("yearsInBusiness", "3");
      set("fullName", "Test Person"); set("email", "t@example.com"); set("phone", "5555550100");
      document.getElementById("phone").dispatchEvent(new Event("blur"));
    });
    await page.waitForTimeout(200);
    check(crm.length === 1 && crm[0].form_type === "match_partial", `${where}: abandoner is match_partial`);
    check(crm[0]?.zipCode === "33432", `${where}: abandoner carries the ZIP`);
    check(crm[0] && !("termsAccepted" in crm[0]) && !("consent" in crm[0]), `${where}: abandoner carries no consent`);
    await page.evaluate(() => {
      document.getElementById("agreeToTerms").checked = true;
      const s = document.getElementById("smsConsent"); if (s) s.checked = true;
      document.getElementById("loanForm").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    });
    await page.waitForTimeout(400);
    const lead = crm[1];
    check(lead?.form_type === "loan_app" && /^AXP-/.test(lead.referenceNumber), `${where}: application follows with its reference`);
    check(lead?.monthlyRevenue === "Under $10,000" && lead.zipCode === "33432" && !("annualRevenue" in lead), `${where}: revenue by the month, with the ZIP, and nothing called annual`);
    if (url === "/match.html") { check(forms.at(-1)?.get("monthlyRevenue") === "Under $10,000" && forms.at(-1).get("zipCode") === "33432", `${where}: Netlify copy carries both`); }
    if (url === "/match.html") { agreed(lead, where); check(lead?.smsConsent === true && lead.consent.sms === true, `${where}: SMS choice sent separately`); }
    else check(lead?.consentText === "I agree to the Privacy Policy and Terms and Conditions", `${where}: snapshots ITS shorter wording, not match.html's`);
    if (size) check(lead?.consent?.surface === "mobile_sticky" && /I agree to Privacy Policy/.test(lead.consent.sticky_wording), `${where}: records the sticky bar's shorter label`);
    check(!errors.length, `${where}: no script errors ${errors}`);
    await page.close();
  }
  /* ── a page cached from before the monthly question, with today's script ── */
  {
    const { page, crm, errors } = await open("/match.html");
    await page.evaluate(() => {
      document.getElementById("zipCode").remove();
      const r = document.getElementById("monthlyRevenue"); r.id = "revenue"; r.innerHTML = '<option value="$0 to $500,000">x</option>';
      for (const [id, v] of [["fullName", "Test Person"], ["email", "t@example.com"], ["phone", "5555550100"], ["loanAmount", "50000"]]) document.getElementById(id).value = v;
      document.getElementById("agreeToTerms").checked = true;
      document.getElementById("loanForm").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
    });
    await page.waitForTimeout(400);
    const lead = crm.find((x) => x.form_type === "loan_app");
    check(lead?.annualRevenue === "$0 to $500,000" && lead.monthlyRevenue === "", "old cached page: still submits, its answer still called annual");
    check(!errors.length, `old cached page: no script errors ${errors}`);
    await page.close();
  }
} finally { await browser.close(); server.close(); }

/* ── the relay ── */
{
  globalThis.Netlify = { env: { get: (k) => (k === "CRM_INTAKE_SHARED_KEY" ? "k" : undefined) } };
  const { default: relay } = await import(pathToFileURL(path.join(ROOT, "netlify/functions/apply.mjs")));
  const realFetch = globalThis.fetch;
  const run = async (body, statusFor) => {
    const calls = [];
    globalThis.fetch = async (_u, init) => { const b = JSON.parse(init.body); calls.push({ b, h: init.headers }); return new Response("{}", { status: statusFor(b) }); };
    const res = await relay(new Request("http://x/", { method: "POST", headers: { "x-nf-client-connection-ip": "203.0.113.7", "user-agent": "UA" }, body: JSON.stringify(body) }));
    globalThis.fetch = realFetch;
    return { calls, status: res.status };
  };
  const a = await run({ form_type: "loan_app" }, () => 201);
  check(a.calls.length === 1 && a.calls[0].h["x-ax-client-ip"] === "203.0.113.7", "relay: IP comes from the connection");
  const b = await run({ form_type: "match_partial", email: "t@example.com" }, (x) => (x.form_type === "match_partial" ? 400 : 201));
  check(b.status === 201 && b.calls[1].b.form_type === "front_page" && b.calls[1].b.lead_type === "match_partial", "relay: older CRM still gets the abandoner");
  const c = await run({ form_type: "match_partial" }, () => 201);
  check(c.calls.length === 1, "relay: current CRM gets match_partial once");
  const d = await run({ form_type: "loan_app" }, () => 400);
  check(d.calls.length === 1 && d.status === 400, "relay: a refused application is not retried as something else");
}
console.log(failed ? `\n${failed} FAILED` : "\nall passed");
process.exit(failed ? 1 : 0);
