// Shares picture work between helpers, without letting big pictures fill the phone's memory.
import { pixelsToJpeg } from "./images.js";
const MAX_PIXELS = 34e6; // decoded at the same time, about 136 MB: two 16 MP photos. One bigger picture may still go alone

export class Pool {
  constructor(mupdf, makeWorker, size) {
    this.mupdf = mupdf;
    this.free = Array.from({ length: size }, () => {
      const worker = makeWorker(),
        h = { worker };
      h.call = (msg, move) =>
        new Promise((ok, bad) => {
          worker.onmessage = (e) => (e.data.error ? bad(new Error(e.data.error)) : ok(e.data));
          worker.onerror = (e) => bad(new Error(e.message || "helper failed"));
          worker.postMessage(msg, move || []);
        });
      return h;
    });
    this.size = size;
  }

  /** Run fn over the list, a few at a time. */
  async each(list, pixels, fn) {
    let at = 0,
      busy = 0,
      used = 0,
      failed = null;
    await new Promise((done) => {
      const next = () => {
        while (!failed && at < list.length && busy < this.size && (busy === 0 || used + pixels(list[at]) <= MAX_PIXELS)) {
          const item = list[at++],
            px = pixels(item);
          busy++;
          used += px;
          fn(item)
            .catch((e) => {
              failed ||= e;
            })
            .finally(() => {
              busy--;
              used -= px;
              next();
            });
        }
        if (busy === 0 && (failed || at >= list.length)) done();
      };
      next();
    });
    if (failed) throw failed;
  }

  /** Load a picture into a free helper; null if this browser can't decode it. */
  async open(src) {
    const h = this.free.pop();
    if (!h) throw new Error("no free helper");
    const r = await h.call({ do: "open", ...src }, src.rgba ? [src.rgba.buffer] : []).catch(() => ({ ok: false }));
    if (!r.ok) {
      this.free.push(h);
      return null;
    }
    return {
      classify: async () => (await h.call({ do: "classify" })).kind,
      encode: async (plan, kind, quick) => {
        const r = await h.call({ do: "encode", plan, kind, quick });
        return r.jpeg ? new Uint8Array(r.jpeg) : pixelsToJpeg(this.mupdf, r.pixels, plan.w, plan.h, plan.q, src.grey);
      },
      close: () => {
        h.worker.postMessage({ do: "close" });
        h.worker.onmessage = null;
        this.free.push(h);
      },
    };
  }
}
