// Usage: node test/run.mjs [caseFilter]   Drives dist/pdf-shrinker.html like a phone user would.
import { chromium } from "playwright-core";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
const CASES = [
  // name, sample, target MB, option to tap (or null)
  ["assignment", "scan_assignment", 1.99],
  ["white", "scan_app_white", 1.99],
  ["grey", "scan_grey", 1.99],
  ["mixed", "mixed_48mp", 1.99],
  ["odd", "odd", 1.99],
  ["text", "text_loose", 1.99],
  ["already", "text_tight", 1.99],
  ["locked", "locked", 0.1],
  ["broken", "broken", 1.99],
  ["textone", "text_loose", 0.3, 1],
  ["textmin", "text_min", 0.3],
  ["over", "scan_app_white", 0.9, 1],
  ["blurry", "scan_app_white", 0.9, 2],
  ["whiteclear", "scan_app_white", 1.99, 1],
  ["whiteblurry", "scan_app_white", 1.99, 2],
  ["oddover", "odd", 1.99, 1],
  ["oddblurry", "odd", 1.99, 2],
  ["oddclear", "odd", 4],
  ["marks1", "marked", 1.99, 1],
  ["marks2", "marked", 1.99, 2],
  ["marks3", "marked", 4],
  ["w_clear", "word/tricky.docx", 12],
  ["w_over", "word/tricky.docx", 1, 1],
  ["w_blurry", "word/tricky.docx", 1, 2],
  ["w_docx", "word/report.docx", 1.99],
  ["w_docm", "word/report.docm", 1.5],
  ["w_dotx", "word/report.dotx", 1.99],
  ["w_dotm", "word/report.dotm", 1.99],
  ["w_text", "word/textonly.docx", 1.99],
  ["w_small", "word/report.docx", 9],
  ["w_locked", "word/locked.docx", 1.99],
  ["w_signed", "word/signed.docx", 1.99],
  ["w_damaged", "word/damaged.docx", 0.1],
  ["w_not", "word/notword.docx", 0.001],
  ["w_old", "word/old.doc", 1.99],
  ["big3", "scan_big", 5, 2],
  ["big2", "scan_big", 5, 1],
  ["big15", "scan_big", 15],
];
const want = process.argv[2] ? new RegExp(process.argv[2]) : /./,
  throttle = Number(process.env.THROTTLE || 1);
const html = fs.readFileSync("dist/pdf-shrinker.html");
const srv = http
  .createServer((q, r) => {
    r.setHeader("content-type", "text/html");
    r.end(html);
  })
  .listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const browser = await chromium.launch({ channel: "msedge", headless: true });
const results = [];
if (!fs.existsSync("test/samples/text_min.pdf")) {
  // text that is already packed as tightly as possible
  const m = await import("mupdf");
  m.Document.openDocument(fs.readFileSync("test/samples/text_loose.pdf"), "application/pdf").save(
    "test/samples/text_min.pdf",
    "garbage=deduplicate,compress,clean,objstms",
  );
}
async function one([name, sample, mb, opt]) {
  const dir = `test/out/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    acceptDownloads: true,
  });
  const page = await ctx.newPage(),
    logs = [],
    saves = [],
    files = [];
  page.on("console", (m) => logs.push(m.text()));
  page.on("pageerror", (e) => logs.push("PAGEERROR " + e));
  page.on("request", (r) => {
    if (!/^(blob|data):|127\.0\.0\.1/.test(r.url())) logs.push("NETWORK " + r.url());
  });
  page.on("download", (d) => {
    files.push(d.suggestedFilename());
    saves.push(d.saveAs(path.join(dir, d.suggestedFilename())));
  });
  await page.goto(`http://127.0.0.1:${srv.address().port}/`);
  await page.setInputFiles("#file", `test/samples/${sample}${/\./.test(sample) ? "" : ".pdf"}`);
  await page.fill("#mb", String(mb));
  const t0 = Date.now(),
    shot = (s) => page.screenshot({ path: `${dir}/${s}.png`, fullPage: true });
  await page.tap("#go");
  await page.waitForSelector("#result:not([hidden])", { timeout: 280000 });
  const t1 = Date.now();
  let options = null;
  if (await page.locator(".opt").count()) {
    options = await page
      .locator(".opt")
      .evaluateAll((b) => b.map((x) => (x.disabled ? "[off] " : "") + [...x.children].map((c) => c.textContent).join(" | ")));
    await shot("options");
    if (opt) {
      await page
        .locator(".opt")
        .nth(opt - 1)
        .tap();
      await page.waitForSelector("#work", { state: "hidden", timeout: 280000 });
    }
  }
  const t2 = Date.now(),
    text = await page.locator("#result").innerText();
  const need = text.startsWith("Saved in Downloads") ? 1 : 0;
  for (let i = 0; i < 100 && saves.length < need; i++) await page.waitForTimeout(100);
  await page.waitForTimeout(200);
  await Promise.all(saves);
  await shot("result");
  if (saves.length !== need) logs.push(`EXPECTED ${need} files, got ${saves.length}`);
  results.push({
    name,
    sample,
    target: mb,
    opt: opt || null,
    seconds: [(t1 - t0) / 1000, (t2 - t1) / 1000],
    options,
    files,
    headline: text
      .split("\n")
      .filter((l) => l.trim())
      .slice(0, 6),
    logs,
  });
  await ctx.close();
}
const queue = CASES.filter((c) => want.test(c[0])),
  t = Date.now();
await Promise.all(
  Array.from({ length: Number(process.env.JOBS || 4) }, async () => {
    while (queue.length) {
      const c = queue.shift();
      try {
        await one(c);
      } catch (e) {
        results.push({ name: c[0], sample: c[1], target: c[2], crash: String(e).slice(0, 300) });
      }
    }
  }),
);
await browser.close();
srv.close();
const file = `test/out/results${process.env.TAG || ""}.json`;
fs.writeFileSync(file, JSON.stringify(results, null, 1));
for (const r of results)
  console.log(
    `\n# ${r.name} (${r.sample}, ${r.target} MB${r.opt ? ", option " + r.opt : ""}) ${r.crash || r.seconds.map((s) => s.toFixed(1) + "s").join(" + ")}\n  ${(r.headline || []).join("\n  ")}${r.options ? "\n  OPTIONS " + r.options.join("\n          ") : ""}${r.logs?.length ? "\n  LOG " + r.logs.join("; ").slice(0, 400) : ""}`,
  );
console.log(`\ntotal ${((Date.now() - t) / 1000).toFixed(0)}s`);
