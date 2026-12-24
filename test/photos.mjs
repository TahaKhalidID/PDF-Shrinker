// Usage: node test/photos.mjs [caseFilter]   Makes PDFs from photos in dist/pdf-shrinker.html; check them with test/verify_photos.py
import { chromium } from "playwright-core";
import http from "node:http";
import fs from "node:fs";
const html = fs.readFileSync("dist/pdf-shrinker.html"),
  srv = http
    .createServer((q, r) => {
      r.setHeader("content-type", "text/html");
      r.end(html);
    })
    .listen(0, "127.0.0.1");
await new Promise((r) => srv.once("listening", r));
const b = await chromium.launch({ channel: "msedge", headless: true }),
  O = "test/out/photos",
  want = new RegExp(process.argv[2] || ".");
fs.mkdirSync(O, { recursive: true });
let bad = 0;
const ok = (c, t) => {
  console.log(c ? "ok  " : "FAIL", t);
  if (!c) bad++;
};
const EXT = { odd3: "png", odd4: "webp", odd7: "png" },
  path = (n) => `test/samples/photos/${n}.${EXT[n] || "jpg"}`,
  seq = (k, a, z) => Array.from({ length: z - a + 1 }, (_, i) => `${k}${a + i}`);
const order = (p) => p.locator("#order li").evaluateAll((l) => l.map((x) => x.querySelector(".no").textContent).join());
async function open(w = 390, h = 844) {
  const c = await b.newContext({
      viewport: { width: w, height: h },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      acceptDownloads: true,
    }),
    p = await c.newPage();
  p.setDefaultTimeout(100000);
  p.on("pageerror", (e) => ok(false, "PAGEERROR " + e));
  p.on("request", (r) => {
    if (!/^(blob|data):|127\.0\.0\.1/.test(r.url())) ok(false, "NETWORK " + r.url());
  });
  await p.goto(`http://127.0.0.1:${srv.address().port}/`);
  return p;
}
const add = async (p, names) => {
  await p.setInputFiles("#photos", names.map(path));
  await p.waitForFunction(() => !document.getElementById("pickPhotos").disabled);
};
async function make(p, name, names, mb, opt, file) {
  if (process.env.STEPS)
    (await p.evaluate(() => {
      const t0 = performance.now();
      let last = "";
      new MutationObserver(() => {
        const x = document.getElementById("wtext").textContent.replace(/ ?\(.*\)/, "");
        if (x !== last) {
          last = x;
          console.log("STEP " + ((performance.now() - t0) / 1000).toFixed(1) + " " + x);
        }
      }).observe(document.getElementById("wtext"), { childList: true });
    }),
      p.on("console", (m) => m.text().startsWith("STEP") && console.log("   " + m.text())));
  await p.fill("#mb", String(mb));
  const t = Date.now(),
    d = p.waitForEvent("download");
  d.catch(() => {});
  await p.tap("#go");
  await p.waitForSelector("#result:not([hidden])");
  let options = null;
  if (await p.locator(".opt").count()) {
    options = await p.locator(".opt").evaluateAll((l) => l.map((x) => [...x.children].map((c) => c.textContent).join(" | ")));
    await p.screenshot({ path: `${O}/${name}_options.png`, fullPage: true });
    if (!opt) throw new Error(name + " asked: " + options.join(" // "));
    await p
      .locator(".opt")
      .nth(opt - 1)
      .tap();
    await p.waitForSelector("text=Saved in Downloads");
  }
  const got = await d,
    text = (await p.locator("#result").innerText()).split("\n").filter(Boolean);
  await got.saveAs(`${O}/${name}.pdf`);
  await p.screenshot({ path: `${O}/${name}_done.png`, fullPage: true });
  fs.writeFileSync(`${O}/${name}.json`, JSON.stringify({ name, names, mb, over: !!opt }));
  console.log(
    `# ${name}: ${((Date.now() - t) / 1000).toFixed(1)}s | ${text.slice(1, 5).join(" | ")}${options ? "\n   " + options.join("\n   ") : ""}`,
  );
  if (file) ok(got.suggestedFilename() === file, `file name: ${got.suggestedFilename()}`);
}
const CASES = {
  async turns() {
    const p = await open(),
      n = seq("turn", 1, 8);
    await add(p, n);
    await p.screenshot({ path: `${O}/turns_setup.png`, fullPage: true });
    await make(p, "turns", n, 1.99);
  },
  async full() {
    const p = await open(),
      n = ["turn6", "odd1", "odd2", "turn3"];
    await add(p, n);
    await make(p, "full", n, 10);
  },
  async odd() {
    const p = await open(),
      n = seq("odd", 1, 8);
    await add(p, [...n.slice(0, 3), "odd9", ...n.slice(3)]);
    ok(
      (await p.locator("#fsize").innerText()).includes("1 photo couldn't be opened and was left out") &&
        (await order(p)) === "1,2,3,4,5,6,7,8",
      "a broken photo is left out, and it says so",
    );
    await make(p, "odd", n, 5);
  },
  async pages() {
    const p = await open(),
      n = seq("page", 1, 12);
    await add(p, n);
    await make(p, "pages_clear", n, 1.99, 1);
    if (process.env.STEPS) return;
    await p.tap("text=Change the target size");
    ok((await order(p)) === n.map((_, i) => i + 1).join(), "photos are still there when going back");
    await make(p, "pages_blurry", n, 1.99, 2);
    await p.tap("text=Change the target size");
    await make(p, "pages_10", n, 10);
  },
  async four() {
    const p = await open(),
      n = ["page1", "page5", "page3", "page2"];
    await add(p, n);
    await make(p, "four", n, 1.99);
  },
  async one() {
    const p = await open();
    await add(p, ["odd8"]);
    await make(p, "one", ["odd8"], 1.99);
  },
  async order() {
    const p = await open(360, 740);
    ok((await p.locator("#go").isDisabled()) && !(await p.locator("#nameBox").isVisible()), "start: nothing chosen, no name box");
    await p.screenshot({ path: `${O}/start.png` });
    let n = seq("turn", 1, 5);
    await add(p, n);
    await p.screenshot({ path: `${O}/order_top.png` });
    const pics = () => p.locator("#order .pic").evaluateAll((l) => l.map((x) => x.src)),
      start = await pics(),
      now = async () => (await pics()).map((x) => n[start.indexOf(x)]);
    const tile = (i) => p.locator("#order li").nth(i);
    let want = [...n];
    const box = (l) =>
        l.evaluate((e) => {
          const r = e.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, top: r.top };
        }),
      scrollTo = (i) => tile(i).evaluate((e) => e.scrollIntoView({ block: "start" }));
    const big = await box(tile(1).locator(".pic"));
    ok(big.w === 360 && big.h > 200, `a photo fills the width of the screen: ${big.w}x${Math.round(big.h)}`);
    await scrollTo(0);
    const down = tile(0).getByLabel("Move down"),
      b0 = await box(down); // the same spot on the screen, three times
    for (let k = 0; k < 3; k++) {
      await p.touchscreen.tap(b0.x, b0.y);
      await p.waitForTimeout(300);
    }
    want.splice(3, 0, want.shift());
    const b3 = await box(tile(3).getByLabel("Move down"));
    ok(
      String(await now()) === String(want) && (await order(p)) === "1,2,3,4,5" && Math.abs(b3.y - b0.y) < 2,
      `three taps on one spot move a photo three places down: ${await now()}, the arrow moved ${Math.abs(b3.y - b0.y).toFixed(1)} px`,
    );
    const up = await box(tile(3).getByLabel("Move up"));
    await p.touchscreen.tap(up.x, up.y);
    await p.waitForTimeout(300);
    want.splice(2, 0, want.splice(3, 1)[0]);
    ok(String(await now()) === String(want), "and one up again: " + want);
    ok(
      (await tile(0).getByLabel("Move up").isDisabled()) && (await tile(4).getByLabel("Move down").isDisabled()),
      "first can't go up, last can't go down",
    );
    const cdp = await p.context().newCDPSession(p),
      touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] }),
      mid = async (i) => {
        const r = await box(tile(i).locator(".pic"));
        return [r.x, r.y];
      };
    let x, y;
    const dragTo = async (from, to, shot) => {
      // hold, wait for the short list, go there, let go
      await scrollTo(from);
      [x, y] = [180, 330];
      await touch("touchStart", x, y);
      await p.waitForTimeout(450);
      const held = await box(tile(from)),
        same = String(await now()) === String(want);
      ok(
        same && Math.abs(held.y - y) < held.h / 2 && held.h < 110,
        `holding photo ${from + 1}: short list, it is under the finger, order unchanged`,
      );
      for (let k = 0; k < 200; k++) {
        const at = (await now()).indexOf(want[from]);
        if (at === to) break;
        const t = await box(tile(at + Math.sign(to - at))),
          goal = Math.max(60, Math.min(700, t.y));
        y += Math.max(-30, Math.min(30, goal - y));
        await touch("touchMove", x, y);
        await p.waitForTimeout(25);
      }
      if (shot) await p.screenshot({ path: `${O}/${shot}.png` });
      await touch("touchEnd");
      await p.waitForTimeout(150);
      want.splice(to, 0, want.splice(from, 1)[0]);
      const r = await box(tile(to));
      ok(
        String(await now()) === String(want) && r.h > 250 && r.top > -5 && r.top < 200,
        `dragged from ${from + 1} to ${to + 1}, full size again and on screen: ${await now()}`,
      );
    };
    for (const [name, y] of [
      ["top", 30],
      ["bottom", 640],
    ]) {
      await scrollTo(3);
      if (y > 300) await p.evaluate(() => scrollBy(0, -600));
      await touch("touchStart", 100, y);
      await p.waitForTimeout(900);
      const lifted = await p.locator("#order.moving").count();
      await touch("touchEnd");
      await p.waitForTimeout(100);
      ok(lifted === 1 && String(await now()) === String(want), `holding still near the ${name} edge moves nothing`);
    }
    for (const [name, y, at] of [
      ["bottom", 700, 4],
      ["top", 20, 0],
    ]) {
      // far past the edge of the list, and resting there
      const from = 4 - at;
      await scrollTo(from);
      await touch("touchStart", 180, 330);
      await p.waitForTimeout(450);
      for (let k = 1; k <= 10; k++) {
        await touch("touchMove", 180, 330 + ((y - 330) * k) / 10);
        await p.waitForTimeout(16);
      }
      await p.waitForTimeout(2500);
      const seen = await p.evaluate(() => {
        const r = document.querySelector("#order .lift").getBoundingClientRect(),
          g = document.getElementById("goBox").getBoundingClientRect();
        return r.top >= -2 && r.bottom <= g.top + 2;
      });
      if (at) await p.screenshot({ path: `${O}/order_edge.png` });
      await touch("touchEnd");
      await p.waitForTimeout(100);
      want.splice(at, 0, want.splice(from, 1)[0]);
      ok(
        seen && String(await now()) === String(want),
        `resting at the ${name} edge: the photo goes to that end, and stays in view: ${await now()}`,
      );
    }
    await dragTo(0, 2, "order_drag");
    await dragTo(4, 0);
    await dragTo(0, 4);
    await scrollTo(1);
    const y0 = await p.evaluate(() => scrollY);
    [x, y] = await mid(1);
    await touch("touchStart", x, y);
    for (let k = 1; k <= 8; k++) {
      await touch("touchMove", x, y - 15 * k);
      await p.waitForTimeout(16);
    }
    await touch("touchEnd");
    await p.waitForTimeout(300);
    ok((await p.evaluate(() => scrollY)) > y0 && String(await now()) === String(want), "a quick swipe only scrolls");
    await tile(1).getByLabel("Remove this photo").tap();
    want.splice(1, 1);
    ok(String(await now()) === String(want) && (await p.locator("#fname").innerText()) === "4 photos", "a photo can be removed");
    await add(p, ["odd1"]);
    want.push("odd1");
    ok((await order(p)) === "1,2,3,4,5", "more photos are added at the end");
    await p.fill("#pdfname", 'CS301 Group_ A_: Lab "10"?.pdf');
    await make(p, "order", want, 1.99, null, "CS301 Group_ A_ Lab 10.pdf");
    await p.tap("text=Start again");
    ok(
      !(await p.locator("#orderBox").isVisible()) &&
        (await p.locator("#go").isDisabled()) &&
        (await p.locator("#go").innerText()) === "Shrink file",
      "Start again clears everything",
    );
    await add(p, ["turn1"]);
    await tile(0).getByLabel("Remove this photo").tap();
    ok(
      !(await p.locator("#chosen").isVisible()) && (await p.locator("#go").isDisabled()),
      "removing the last photo clears the choice",
    );
    await add(p, ["odd9"]);
    ok(
      (await p.locator("#fsize").innerText()).includes("couldn't be opened") && (await p.locator("#go").isDisabled()),
      "only a broken photo: says so, nothing to make",
    );
  },
  async sizes() {
    for (const [w, h] of [
      [320, 568],
      [360, 740],
      [412, 915],
      [844, 390],
    ]) {
      const p = await open(w, h);
      await add(p, seq("turn", 1, 5));
      const r = await p.evaluate(() => ({
        over: document.documentElement.scrollWidth - innerWidth,
        small: [...document.querySelectorAll("button,input[type=text]")].filter(
          (e) => e.offsetParent && e.getBoundingClientRect().height < 48,
        ).length,
        clip: [...document.querySelectorAll("button")].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).length,
        go: document.getElementById("go").getBoundingClientRect().bottom <= innerHeight,
      }));
      ok(
        r.over <= 0 && !r.small && !r.clip && r.go,
        `${w}x${h}: fits, big buttons, "Make PDF" always in view ${JSON.stringify(r)}`,
      );
      await p.screenshot({ path: `${O}/size_${w}.png` });
      await p.evaluate(() => document.querySelector("#order li:nth-child(2)").scrollIntoView({ block: "start" }));
      await p.waitForTimeout(100);
      await p.screenshot({ path: `${O}/review_${w}.png` });
      const hidden = await p.evaluate(async () => {
        const go = document.getElementById("go"),
          bad = [];
        for (let y = 0; y < document.documentElement.scrollHeight - innerHeight; y += 23) {
          scrollTo(0, y);
          const r = go.getBoundingClientRect();
          for (const f of [0.05, 0.5, 0.95])
            for (const g of [0.1, 0.5, 0.75, 0.9])
              if (document.elementFromPoint(r.left + r.width * g, r.top + r.height * f) !== go && f === 0.5) bad.push(y);
              else if (document.elementFromPoint(r.left + r.width * g, r.top + r.height * f)?.closest?.("li")) bad.push(y);
        }
        return bad.length;
      });
      ok(!hidden, `${w}x${h}: nothing ever covers "Make PDF" while scrolling (${hidden} places)`);
      await p.context().close();
    }
  },
};
const queue = Object.keys(CASES).filter((k) => want.test(k));
await Promise.all(
  Array.from({ length: Number(process.env.JOBS || 2) }, async () => {
    while (queue.length) {
      const k = queue.shift();
      try {
        await CASES[k]();
      } catch (e) {
        ok(false, `${k}: ${String(e).slice(0, 300)}`);
      }
    }
  }),
);
await b.close();
srv.close();
console.log(bad ? bad + " FAILED" : "ALL OK");
process.exit(bad ? 1 : 0);
