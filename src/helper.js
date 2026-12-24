// One of a few small helpers that decode, resize and re-save pictures side by side.
import { canvas, classify, release, render, seeThrough } from "./images.js";
let source = null,
  info = null; // the open picture, at full size
self.onmessage = async ({ data: m }) => {
  try {
    if (m.do === "open") {
      if (source) release(source);
      source = null;
      info = { w: m.w, h: m.h, grey: m.grey };
      let ok = true,
        x;
      if (m.rgba) {
        [source, x] = canvas(m.w, m.h);
        x.putImageData(new ImageData(m.rgba, m.w, m.h), 0, 0);
      } else {
        const bitmap = await createImageBitmap(m.blob, { colorSpaceConversion: "none", premultiplyAlpha: "none", ...m.shrink }); // shrink: straight to a smaller size
        ok = bitmap.width === m.w && bitmap.height === m.h && !(m.solid && seeThrough(bitmap));
        if (ok && m.w * m.h > 16e6)
          source = bitmap; // too big to hold twice
        else {
          if (ok) {
            [source, x] = canvas(m.w, m.h);
            x.drawImage(bitmap, 0, 0);
          }
          bitmap.close();
        }
      }
      self.postMessage({ ok });
    } else if (m.do === "classify") self.postMessage({ kind: classify(source, info.w, info.h, info.grey) });
    else if (m.do === "encode") {
      const r = await render(source, m.plan, m.kind, info.grey, m.quick);
      self.postMessage(r, [r.jpeg || r.pixels]);
    } else if (m.do === "close") {
      if (source) release(source);
      source = null;
    } // no reply: the next picture may already be on its way
  } catch (e) {
    self.postMessage({ error: String(e?.message || e) });
  }
};
