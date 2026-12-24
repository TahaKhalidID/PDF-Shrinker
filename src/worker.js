// Runs in the background so the screen stays responsive. Nothing here can reach the internet.
import { Job, UserError } from "./engine.js";
import { DocxJob } from "./docx.js";
import { PhotoJob } from "./photos.js";
import { Pool } from "./pool.js";
let mupdf = null,
  job = null;
const send = (r) => self.postMessage(r, r.bytes ? [r.bytes.buffer] : []);
const progress = (text, part) => self.postMessage({ type: "progress", text, part });
self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === "start") {
      globalThis.$libmupdf_wasm_Module = { wasmBinary: m.wasm, locateFile: (f) => f };
      mupdf = await import("mupdf");
      const url = URL.createObjectURL(new Blob([m.helper], { type: "text/javascript" }));
      const size = Math.max(1, Math.min((navigator.deviceMemory || 4) <= 4 ? 2 : 3, (navigator.hardwareConcurrency || 2) - 1));
      const word =
        !m.photos && (m.word || (m.bytes[0] === 0x50 && m.bytes[1] === 0x4b) || (m.bytes[0] === 0xd0 && m.bytes[1] === 0xcf));
      job = new (m.photos ? PhotoJob : word ? DocxJob : Job)(
        mupdf,
        m.photos || m.bytes,
        m.limit,
        progress,
        new Pool(mupdf, () => new Worker(url), size),
      );
      m.bytes = null;
      send(await job.run());
    } else if (m.type === "choose") send(await job.choose(m.id));
  } catch (e) {
    const text = String(e?.message || e);
    const memory = /memory|alloc|out of bounds|canvas/i.test(text) || e instanceof RangeError;
    self.postMessage({
      type: "error",
      detail: text,
      text:
        e instanceof UserError
          ? text
          : e instanceof WebAssembly.CompileError || (!mupdf && e instanceof Error)
            ? 'This phone\'s browser part is too old. Update "Android System WebView" and "Chrome" in the Play Store, then try again.'
            : memory
              ? "This file is too big for the phone's memory. Close other apps and try again, or do this one on the PC."
              : "Something went wrong with this file, so nothing was saved.",
    });
  }
};
