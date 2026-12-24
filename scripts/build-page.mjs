// Packs everything into one file: dist/pdf-shrinker.html
import { build } from "esbuild";
import fs from "node:fs";
import zlib from "node:zlib";
import vm from "node:vm";
const opt = { bundle: true, minify: true, write: false, target: "chrome90", legalComments: "none", logLevel: "warning" };
const [w, h, u] = await Promise.all([
  build({
    ...opt,
    entryPoints: ["src/worker.js"],
    format: "esm",
    external: ["node:fs", "module"],
    supported: { "top-level-await": true },
    define: { "import.meta.url": '"https://unused.invalid/"' },
  }),
  build({ ...opt, entryPoints: ["src/helper.js"], format: "esm" }),
  build({ ...opt, entryPoints: ["src/ui.js"], format: "iife" }),
]);
// Plain (non-module) workers: these also run when the page is opened as a loose file, and on older phones.
const plain = (r) => {
  const t = `(async()=>{${r.outputFiles[0].text}})()`;
  new vm.Script(t);
  return t;
}; // throws if it would not load
const safe = (s) => s.replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--");
const wasm = zlib.gzipSync(fs.readFileSync("node_modules/mupdf/dist/mupdf-wasm.wasm"), { level: 9 }).toString("base64");
let html = fs.readFileSync("src/index.html", "utf8");
for (const [k, v] of [
  ["WASM", wasm],
  ["WORKER", safe(plain(w))],
  ["HELPER", safe(plain(h))],
  ["UI", safe(u.outputFiles[0].text)],
])
  html = html.replace(`/*${k}*/`, () => v);
fs.mkdirSync("dist", { recursive: true });
fs.writeFileSync("dist/pdf-shrinker.html", html);
console.log("dist/pdf-shrinker.html", (html.length / 1e6).toFixed(2), "MB");
