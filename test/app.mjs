// The page inside a stand-in for the Android shell, plus layout checks at several phone sizes.
import { chromium } from "playwright-core";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const html = fs.readFileSync("dist/pdf-shrinker.html");
fs.mkdirSync("test/out/app", { recursive: true });
let thumbs = false; // whether the stand-in for Android has ready-made previews
const srv = http
  .createServer((q, r) => {
    if (q.url.startsWith("/thumb/")) {
      r.statusCode = thumbs ? 200 : 404;
      r.setHeader("content-type", "image/jpeg");
      return r.end(thumbs ? fs.readFileSync("test/samples/photos/turn1.jpg") : "");
    }
    if (/^\/(photo|view)\//.test(q.url)) {
      r.setHeader("content-type", "image/jpeg");
      if (q.url.startsWith("/photo/") && !/^\/photo\/\d+\/1$/.test(q.url)) r.statusCode = 404;
      return r.end(fs.readFileSync("test/samples/photos/turn4.jpg"));
    }
    if (q.url.startsWith("/incoming")) {
      r.setHeader("content-type", "application/pdf");
      return r.end(
        fs.readFileSync(
          q.url.startsWith("/incoming/") ? `test/samples/word/report.${q.url.slice(10)}` : "test/samples/scan_app_white.pdf",
        ),
      );
    }
    r.setHeader("content-type", "text/html");
    r.end(html);
  })
  .listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const URL0 = `http://127.0.0.1:${srv.address().port}/`;
const b = await chromium.launch({ channel: "msedge", headless: true });
let bad = 0;
const ok = (c, t) => {
  console.log(c ? "ok  " : "FAIL", t);
  if (!c) bad++;
};
const fakeApp = (fail) => {
  const f = {},
    calls = [],
    disk = {},
    made = {};
  window.fake = { f, calls, disk, made };
  const old = (o, names) => Object.keys(disk).filter((n) => names === n || (made[o] || []).includes(n));
  window.PhoneApp = {
    ready: () => calls.push("ready"),
    round: () => window.fakeRound || 0,
    working: (x) => calls.push("working " + x),
    saveStart: (n) => {
      const id = "s" + Object.keys(f).length;
      f[id] = { n, d: "" };
      return fail ? "" : id;
    },
    saveChunk: (id, x) => {
      f[id].d += atob(x);
      return true;
    },
    saveCancel: () => calls.push("saveCancel"),
    earlier: (o, names) => JSON.stringify(old(o, names)),
    removeEarlier: (o, names) => {
      for (const n of old(o, names)) delete disk[n];
      delete made[o];
    },
    saveEnd: (id, o) => {
      let n = f[id].n;
      if (n in disk) n = n.replace(/\.pdf$/i, " (1)$&");
      disk[n] = f[id].d.length;
      (made[o] ||= []).push(n);
      return JSON.stringify({ uri: "content://x/" + id, name: n, size: f[id].d.length });
    },
    open: (u) => calls.push("open " + u),
    share: (u) => calls.push("share " + u),
  };
};
async function shared() {
  const p = await b.newPage({ viewport: { width: 390, height: 844 } });
  p.setDefaultTimeout(70000);
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  await p.evaluate(() => receivePdf("My notes.PDF", 5930000, "/incoming?1"));
  ok((await p.locator("#fname").innerText()) === "My notes.PDF", "shared PDF arrives in the app");
  await p.fill("#mb", "0.9");
  await p.click("#go");
  ok((await p.evaluate(() => goBack())) === true, "Back while working does not close the app");
  await p.waitForSelector(".opt");
  ok(
    (await p.locator(".opt").count()) === 2 && !/split|files/i.test(await p.locator("#result").innerText()),
    "two choices, both one file",
  );
  await p.locator(".opt").nth(0).click();
  await p.waitForSelector("text=Saved in Downloads");
  ok((await p.evaluate(() => Object.keys(fake.disk).join())) === "My notes.PDF", "one file, exact name");
  await p.getByRole("button", { name: "Share", exact: true }).click();
  await p.getByRole("button", { name: "Open", exact: true }).click();
  const calls = await p.evaluate(() => fake.calls);
  ok(calls.at(-2) === "share content://x/s0" && calls.at(-1) === "open content://x/s0", "share and open reach Android");
  ok(calls.filter((c) => c.startsWith("working")).pop() === "working false", "screen-on is released");
  ok(
    (await p.evaluate(() => goBack())) === true &&
      (await p.locator("#setup").isVisible()) &&
      (await p.evaluate(() => goBack())) === false,
    "Back: result -> start -> leaves app",
  );
  await p.click("#go");
  await p.waitForTimeout(400);
  await p.click("#cancel");
  ok(await p.locator("#setup").isVisible(), "Cancel returns to start");
  await p.close();
}
async function photos() {
  // photos to one PDF inside the app: naming, a clash with an earlier file, and a photo only Android can open
  const p = await b.newPage({ viewport: { width: 360, height: 740 } });
  p.setDefaultTimeout(70000);
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  const P = (n) => `test/samples/photos/${n}.jpg`,
    ready = () => p.waitForFunction(() => !document.getElementById("pickPhotos").disabled);
  await p.setInputFiles("#photos", [P("turn1"), P("odd9"), P("turn2")]);
  await ready();
  ok((await p.locator("#fname").innerText()) === "3 photos", "a photo the page can't open is fetched through Android instead");
  await p.fill("#pdfname", "Lab 10");
  await p.click("#go");
  await p.waitForSelector("text=Saved in Downloads");
  ok((await p.evaluate(() => Object.keys(fake.disk).join())) === "Lab 10.pdf", "PDF gets the typed name");
  await p.click("text=Change the target size");
  await p.fill("#mb", "1");
  await p.click("#go");
  await p.waitForSelector(".opt, #result .main");
  if (await p.locator(".opt").count()) {
    await p.locator(".opt").nth(0).click();
  }
  await p.waitForSelector("text=You already have a file with this name");
  await p.screenshot({ path: "test/out/app/photo_taken.png" });
  await p.click("text=Replace the old one");
  await p.waitForSelector("text=Saved in Downloads");
  ok((await p.evaluate(() => Object.keys(fake.disk).join())) === "Lab 10.pdf", "making it again can replace the old one");
  await p.evaluate(() => goBack());
  await p.evaluate(() => receivePdf("Other.pdf", 5930000, "/incoming?2"));
  ok(
    (await p.locator("#fname").innerText()) === "Other.pdf" &&
      !(await p.locator("#orderBox").isVisible()) &&
      (await p.locator("#go").innerText()) === "Shrink file",
    "a shared PDF takes over from the photos",
  );
  await p.evaluate(() => goBack());
  thumbs = true;
  await p.evaluate(() => {
    window.fakeRound = 3;
  });
  const asked = [];
  p.on("request", (r) => {
    if (/\/photo\//.test(r.url())) asked.push(new URL(r.url()).pathname);
  });
  await p.setInputFiles("#photos", [
    { name: "turn1.jpg", mimeType: "image/jpeg", buffer: fs.readFileSync(P("turn1")) },
    { name: "IMG_1.jpg", mimeType: "image/jpeg", buffer: Buffer.from("\0\0\0 ftypheic\0\0\0\0mif1heic", "latin1") },
  ]);
  await ready();
  ok(
    asked.join() === "/photo/3/1" && (await p.locator("#fname").innerText()) === "2 photos",
    "an iPhone photo wrongly labelled as JPEG still goes through Android: " + asked,
  );
  const pinned = () =>
    p.evaluate(() => {
      const r = document.getElementById("go").getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && getComputedStyle(document.getElementById("goBox")).position === "sticky";
    });
  await p.evaluate(() => scrollTo(0, 0));
  ok(await pinned(), "Make PDF stays in reach");
  await p.focus("#pdfname");
  await p.setViewportSize({ width: 360, height: 400 });
  await p.waitForTimeout(150);
  ok(!(await pinned()), "it moves out of the way while the keyboard is open");
  await p.setViewportSize({ width: 360, height: 740 });
  await p.waitForTimeout(150);
  ok(
    (await pinned()) && (await p.evaluate(() => document.activeElement.id)) === "pdfname",
    "and is back once the keyboard is closed, even with the box still selected",
  );
  await p.close();
}
async function sharp() {
  // coarse previews at once, readable ones only near the screen
  const p = await b.newPage({ viewport: { width: 360, height: 740 } });
  p.setDefaultTimeout(70000);
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  thumbs = true;
  const asked = [];
  p.on("request", (r) => {
    const u = new URL(r.url()).pathname;
    if (u.startsWith("/view/")) asked.push(u);
  });
  const src = () => p.locator("#order .pic").evaluateAll((l) => l.map((x) => (x.src.includes("/view/") ? "S" : "-")).join("")),
    ready = () => p.waitForFunction(() => !document.getElementById("pickPhotos").disabled),
    pick = async (n, round) => {
      await p.evaluate((r) => {
        window.fakeRound = r;
      }, round);
      await p.setInputFiles(
        "#photos",
        Array(n)
          .fill(0)
          .map(() => "test/samples/photos/turn1.jpg"),
      );
      await ready();
    };
  await pick(10, 0);
  await p.waitForTimeout(700);
  const first = await src();
  ok(/^S+-{4,}$/.test(first), "near the screen sharp, far away not: " + first);
  await p.evaluate(() => document.querySelector("#order li:last-child").scrollIntoView());
  await p.waitForTimeout(900);
  const last = await src();
  ok(/^-{4,}S+$/.test(last), "at the end it is the other way round: " + last);
  ok(!(await p.locator("#go").isDisabled()), "Make PDF never waits for sharp pictures");
  asked.length = 0;
  await pick(1, 1);
  await p.evaluate(() => document.querySelector("#order li:last-child").scrollIntoView());
  await p.waitForTimeout(700);
  ok(
    asked.includes("/view/1/0") && asked.every((u) => /^\/view\/(0\/\d|1\/0)$/.test(u)),
    "photos added later don't mix up with earlier ones: " + asked,
  );
  await p.close();
}
async function names() {
  // the new file must carry exactly the original's name
  const p = await b.newPage();
  p.setDefaultTimeout(70000);
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  const NAME = "CS301 Group_ A_ Lab 10.PDF",
    buffer = fs.readFileSync("test/samples/text_loose.pdf");
  const go = async (mb) => {
    await p.evaluate(() => goBack());
    await p.setInputFiles("#file", { name: NAME, mimeType: "application/pdf", buffer });
    await p.fill("#mb", mb);
    await p.click("#go");
  };
  await go("1.99");
  await p.waitForSelector("text=Saved in Downloads");
  ok((await p.evaluate(() => Object.keys(fake.disk).join("|"))) === NAME, "one file keeps the exact name: " + NAME);
  await go("1.5");
  await p.waitForSelector("text=You already have");
  await p.screenshot({ path: "test/out/app/taken.png" });
  ok((await p.evaluate(() => Object.keys(fake.f).length)) === 1, "asks before replacing an earlier result");
  await p.click("text=Replace the old one");
  await p.waitForSelector("text=Saved in Downloads");
  ok(
    (await p.evaluate(() => Object.keys(fake.disk).join("|"))) === NAME && !(await p.locator(".warn").count()),
    "Replace keeps the exact name",
  );
  await go("1.5");
  await p.click("text=Keep both");
  await p.waitForSelector("text=Android changed the name");
  ok((await p.evaluate(() => Object.keys(fake.disk).length)) === 2, "Keep both adds a number and says so");
  await p.close();
}
async function direct() {
  // shared straight from another app such as CamScanner: no taps needed to start
  const p = await b.newPage({ viewport: { width: 360, height: 740 } });
  p.setDefaultTimeout(70000);
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  await p.fill("#mb", "10");
  const NAME = "CamScanner 12-23-2026 09.47.pdf",
    disk = () => p.evaluate(() => Object.keys(fake.disk).sort().join("|")),
    share = () => p.evaluate((n) => receivePdf(n, 5930000, "/incoming?" + Math.random(), true), NAME),
    P = NAME.slice(0, -4);
  await p.evaluate(() => {
    fake.disk["CamScanner 12-23-2026 09.47_9.pdf"] = 1;
  }); // came from some other PDF: must never be touched
  await share();
  ok(
    (await p.locator("#work").isVisible()) && (await p.locator("#wgoal").innerText()).includes("1.99 MB"),
    "a shared PDF starts by itself, aiming under 1.99 MB",
  );
  await p.screenshot({ path: "test/out/app/direct.png" });
  await p.waitForSelector(".opt");
  await p.evaluate((P) => {
    for (const i of [1, 2, 3, 4]) {
      fake.disk[`${P}_${i}.pdf`] = 1;
      (fake.made[`${P}.pdf`] ||= []).push(`${P}_${i}.pdf`);
    }
  }, P); // left by an older version of the app, which could split
  await p.locator(".opt").nth(0).click();
  await p.waitForSelector("text=You already have 4 shrunk files");
  await p.screenshot({ path: "test/out/app/oldparts.png" });
  ok((await p.locator("#result .name").count()) === 4, "lists all 4 old parts before replacing");
  await p.click("text=Replace the old files");
  await p.waitForSelector("text=Saved in Downloads");
  ok((await disk()) === `${NAME}|${P}_9.pdf`, "old parts replaced by one file with the exact name, other PDFs untouched");
  await p.close();
}
async function wordFiles() {
  // Word files: same flow, exact name and ending kept, all four types
  const p = await b.newPage({ viewport: { width: 360, height: 740 } });
  p.setDefaultTimeout(70000);
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  const names = [];
  for (const [src, name] of [
    ["docx", "CS301 Group_ A_ Report.DOCX"],
    ["docm", "macro lab.docm"],
    ["dotx", "template.dotx"],
    ["dotm", "template 2.dotm"],
  ]) {
    await p.evaluate(([n, u]) => receivePdf(n, 5333891, u, true), [name, "/incoming/" + src]);
    await p.waitForSelector("text=Saved in Downloads");
    names.push(name);
    await p.evaluate(() => goBack());
  }
  const disk = await p.evaluate(() => Object.keys(fake.disk).join("|"));
  ok(disk === names.join("|"), "Word files shared in: exact names and endings kept: " + disk);
  await p.setInputFiles("#file", {
    name: "text.docx",
    mimeType: "application/octet-stream",
    buffer: fs.readFileSync("test/samples/word/textonly.docx"),
  });
  await p.click("#go");
  await p.waitForSelector("text=This file can't be made smaller");
  ok(!(await p.evaluate(() => "text.docx" in fake.disk)), "a Word file that can't shrink is not saved");
  await p.close();
}
async function noSpace() {
  const p = await b.newPage();
  await p.addInitScript(fakeApp, true);
  await p.goto(URL0);
  await p.setInputFiles("#file", "test/samples/text_loose.pdf");
  await p.click("#go");
  await p.waitForSelector("text=Couldn't save");
  ok(await p.evaluate(() => fake.calls.includes("saveCancel")), "full storage gives a clear message and cleans up");
  await p.close();
}
async function plainFile() {
  const p = await b.newPage();
  await p.goto(pathToFileURL(path.resolve("dist/pdf-shrinker.html")).href);
  await p.setInputFiles("#file", "test/samples/scan_app_white.pdf");
  await p.fill("#mb", "4");
  const d = p.waitForEvent("download", { timeout: 70000 });
  await p.click("#go");
  ok((await d).suggestedFilename() === "scan_app_white.pdf", "also works opened as a plain file");
  await p.close();
}
async function layout(w, h, font, scheme) {
  const c = await b.newContext({
    viewport: { width: w, height: h },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: scheme,
  });
  const p = await c.newPage();
  await p.addInitScript(fakeApp, false);
  await p.goto(URL0);
  if (font !== 1) await p.addStyleTag({ content: `body{font-size:${17 * font}px}` });
  const probe = async (s) => {
    const r = await p.evaluate(() => ({
      over: document.documentElement.scrollWidth - innerWidth,
      small: [...document.querySelectorAll("button,input[type=text]")].filter(
        (e) => e.offsetParent && e.getBoundingClientRect().height < 48,
      ).length,
      clip: [...document.querySelectorAll("button")]
        .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.textContent),
    }));
    ok(
      r.over <= 0 && !r.small && !r.clip.length,
      `${w}x${h} font ${font} ${scheme} ${s}: no sideways scroll, big buttons ${JSON.stringify(r.clip)}`,
    );
    await p.screenshot({ path: `test/out/app/${w}_${scheme}_${font}_${s}.png` });
  };
  await probe("start");
  await p.setInputFiles("#file", {
    name: "CS301_A very long assignment file name with_underscores_and_no_spaces_at_all_A_Lab_10_final.pdf",
    mimeType: "application/pdf",
    buffer: fs.readFileSync("test/samples/scan_app_white.pdf"),
  });
  await probe("chosen");
  await p.tap("#go");
  await p.waitForSelector(".opt");
  await probe("options");
  await p.locator(".opt").first().tap();
  await p.waitForSelector("text=Saved in Downloads");
  await probe("saved");
  await c.close();
}
await Promise.all([shared(), names(), noSpace()]);
await Promise.all([direct(), wordFiles(), photos()]);
await Promise.all([
  plainFile(),
  sharp(),
  layout(320, 568, 1, "light"),
  layout(360, 740, 1.3, "dark"),
  layout(412, 915, 1, "dark"),
]);
await layout(844, 390, 1, "light");
await b.close();
srv.close();
console.log(bad ? bad + " FAILED" : "ALL OK");
process.exit(bad ? 1 : 0);
