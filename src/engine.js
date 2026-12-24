// The shrinking logic:
//   already small enough -> lossless clean-up -> one clear file -> offer clear but over the target, or blurry.
// The result is always one file.
// A phone can't re-save every page ten times, so sizes are first predicted from a few
// sample pages, then checked with a real build before anything is saved.
import { planImage, parseJpeg, jpegBlob } from "./images.js";
import { findImages } from "./pdfscan.js";

const SAVE = "garbage=deduplicate,compress,clean,objstms";
const KIND_LABEL = { photo: "photos/scans", screenshot: "screenshots/graphics" };
const SAMPLES = 6;
const GRID = { clear: [0.02, 0.25, 0.5, 0.75, 1], blurry: [1.25, 1.5, 1.75, 2] };

export class UserError extends Error {}

export class Job {
  constructor(mupdf, bytes, limit, progress, pool) {
    this.pool = pool;
    this.mupdf = mupdf;
    this.limit = limit;
    this.origSize = bytes.length;
    this.progress = progress || (() => {});
    this.load(bytes);
  }

  load(bytes) {
    this.src = new this.mupdf.Buffer(bytes);
    this.doc = this.open(this.src);
    if (this.doc.needsPassword())
      throw new UserError("This PDF is locked with a password. Remove the password first, then try again.");
    this.pages = this.doc.countPages();
    if (!this.pages) throw new UserError("This PDF has no pages.");
    this.skipped = 0;
  }

  open(buf) {
    let doc = null;
    try {
      doc = this.mupdf.Document.openDocument(buf, "application/pdf");
    } catch {
      /* reported below */
    }
    if (!doc || !doc.asPDF()) throw new UserError("This file can't be read as a PDF. It may be damaged.");
    return doc;
  }

  save(doc) {
    let out;
    try {
      out = doc.saveToBuffer(SAVE);
    } catch {
      out = doc.saveToBuffer("garbage=deduplicate,compress");
    }
    const bytes = out.asUint8Array().slice();
    out.destroy();
    this.mupdf.emptyStore();
    return bytes;
  }

  // ---------------------------------------------------------------- run ----
  async run() {
    if (this.origSize <= this.limit) return { type: "already" };
    this.progress("Cleaning up the file", 0);
    const tmp = this.open(this.src);
    let clean = this.save(tmp);
    tmp.destroy();
    this.cleanSize = clean.length;
    if (clean.length <= this.limit) return this.finish(clean, "Fits without touching the pictures.", null);
    clean = null; // made again later if it is needed: a second copy of a big PDF is a lot for a phone

    await this.analyse();
    this.base = this.cleanSize - this.imgs.reduce((a, i) => a + i.origLen, 0);
    if (this.imgs.length) {
      const found = await this.findLevel(0, 1, "Finding the best quality that fits");
      if (found.fit) return this.finish(found.fit.bytes, "Fits with clear pictures.", found.fit.pass);
      this.floor = found.last;
    } else {
      const d = this.open(this.src);
      this.lossless = this.save(d);
      d.destroy();
    }
    return this.choices();
  }

  finish(bytes, headline, pass) {
    const d = this.open(bytes),
      pages = d.countPages();
    d.destroy(); // make sure it really opens and no page went missing
    if (pages !== this.pages) throw new Error(`page count changed (${this.pages} -> ${pages})`);
    return {
      type: "done",
      headline,
      bytes,
      pages: this.pages,
      skipped: this.skipped,
      quality: pass && this.imgs.length ? { before: this.describe(null), after: this.describe(pass) } : null,
    };
  }

  // ----------------------------------------------------------- pictures ----
  async analyse() {
    this.progress("Looking through the pages", 0.03);
    const found = findImages(this.doc, (p, n) => {
      if (p % 20 === 0) this.progress(`Looking through the pages (${p} of ${n})`, 0.03);
    });
    const list = [];
    for (const f of found.values()) {
      const o = this.doc.newIndirect(f.xref);
      const has = (k) => !o.get(k).isNull();
      if (has("SMask") || has("Mask") || (has("ImageMask") && o.get("ImageMask").asBoolean())) continue; // see-through: leave alone
      const w = o.get("Width").asNumber(),
        h = o.get("Height").asNumber();
      if (!(w * h >= 150 * 150)) continue;
      const raw = o.readRawStream(),
        origLen = raw.getLength();
      raw.destroy();
      list.push({ ...f, w, h, origLen, dpi: Math.max(w, h) / ((f.shown > 1 ? f.shown : f.box) / 72) });
    }
    await this.judge(list);
  }

  /** Photo or screenshot? Also measures a few pictures, to predict sizes later. */
  async judge(list) {
    // pick sample pictures spread over small to large
    const bySize = [...list].sort((a, b) => a.origLen - b.origLen),
      pick = new Set();
    for (let i = 0; i < Math.min(SAMPLES, bySize.length); i++)
      pick.add(bySize[Math.floor(((i + 0.5) * bySize.length) / Math.min(SAMPLES, bySize.length))]);
    let seen = 0;
    await this.pool.each(
      list,
      (i) => i.w * i.h,
      async (img) => {
        await this.withPicture(img, async (pic) => {
          img.kind = await pic.classify();
          if (pick.has(img)) await this.sample(img, pic, GRID.clear);
        });
        this.progress(`Looking at pictures (${++seen} of ${list.length})`, 0.05 + (0.3 * seen) / list.length);
      },
    );
    this.imgs = list.filter((i) => i.kind);
    for (const kind of ["photo", "screenshot"]) {
      // make sure each kind has at least one sample
      const g = this.imgs.filter((i) => i.kind === kind),
        mid = g[g.length >> 1];
      if (mid && !g.some((i) => i.curve)) await this.withPicture(mid, (pic) => this.sample(mid, pic, GRID.clear));
    }
  }

  /** Load one picture into a helper, use it, free it again. A picture that can't be read is left alone. */
  async withPicture(img, fn) {
    const o = this.doc.newIndirect(img.xref);
    let pic = null;
    try {
      const f = o.get("Filter"),
        one = f.isArray() && f.length === 1 ? f.get(0) : f;
      if (one.isName() && one.asName() === "DCTDecode") {
        const raw = o.readRawStream(),
          bytes = raw.asUint8Array().slice();
        raw.destroy();
        const info = parseJpeg(bytes),
          parms = o.get("DecodeParms");
        img.fmt = "JPEG";
        img.origQ = info ? info.quality : null;
        const plain =
          info &&
          info.bits === 8 &&
          (info.comps === 1 || info.comps === 3) &&
          info.w === img.w &&
          info.h === img.h &&
          this.components(o) === info.comps &&
          o.get("Decode").isNull() &&
          (parms.isNull() || (parms.isDictionary() && parms.get("ColorTransform").isNull()));
        if (plain) {
          pic = await this.pool.open({ blob: jpegBlob(bytes, info), w: img.w, h: img.h, grey: info.comps === 1 });
          if (pic) {
            img.grey = info.comps === 1;
            img.keepSpace = true;
          }
        }
      } else {
        img.fmt = "PNG";
        img.origQ = null;
      }
      if (!pic) {
        const rgba = this.decodeWithMupdf(o, img);
        pic = await this.pool.open({ rgba, w: img.w, h: img.h, grey: img.grey });
        if (!pic) throw new Error("out of memory for a picture");
      }
      await fn(pic);
    } catch (e) {
      if (!img.kind) this.skipped++;
      else throw e; // was readable before: a real failure (e.g. out of memory)
    } finally {
      pic?.close();
    }
  }

  components(o) {
    const cs = o.get("ColorSpace");
    if (cs.isName()) return { DeviceGray: 1, G: 1, CalGray: 1, DeviceRGB: 3, RGB: 3, DeviceCMYK: 4, CMYK: 4 }[cs.asName()] || 0;
    if (cs.isArray() && cs.get(0).isName()) {
      const n = cs.get(0).asName();
      if (n === "ICCBased") return cs.get(1).get("N").asNumber();
      return { CalGray: 1, CalRGB: 3 }[n] || 0;
    }
    return 0;
  }

  decodeWithMupdf(o, img) {
    return this.pixels(this.doc.loadImage(o), img);
  }

  pixels(image, img) {
    const { ColorSpace, emptyStore } = this.mupdf;
    let pm = null;
    try {
      pm = image.toPixmap();
      let cs = pm.getColorSpace();
      img.grey = !!cs && cs.isGray();
      img.keepSpace = false;
      const want = img.grey ? ColorSpace.DeviceGray : ColorSpace.DeviceRGB;
      if (!cs || pm.getAlpha() || pm.getNumberOfComponents() !== (img.grey ? 1 : 3) || !(cs.isGray() || cs.isRGB())) {
        const p2 = pm.convertToColorSpace(want, false);
        pm.destroy();
        pm = p2;
      }
      const w = pm.getWidth(),
        h = pm.getHeight(),
        n = pm.getNumberOfComponents(),
        stride = pm.getStride(),
        src = pm.getPixels();
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0, d = 0; y < h; y++)
        for (let x = 0, s = y * stride; x < w; x++, s += n, d += 4) {
          out[d] = src[s];
          out[d + 1] = src[n > 1 ? s + 1 : s];
          out[d + 2] = src[n > 1 ? s + 2 : s];
          out[d + 3] = 255;
        }
      if (w !== img.w || h !== img.h) throw new Error("size mismatch");
      return out;
    } finally {
      pm?.destroy();
      image.destroy();
      emptyStore();
    }
  }

  // ---------------------------------------------------------- predicting ----
  async sample(img, pic, grid) {
    img.curve ||= [];
    const fresh = [];
    let plan = null;
    for (const t of grid) {
      const p = planImage(img, t);
      if (p.keep) {
        fresh.push([t, null]);
        continue;
      }
      const key = `${p.w}x${p.h}q${p.q}`,
        last = fresh[fresh.length - 1];
      fresh.push([t, last && last[2] === key ? last[1] : (await pic.encode(p, img.kind, true)).length / (p.w * p.h), key]);
      plan = p;
    }
    if (plan && (plan.w !== img.w || plan.h !== img.h)) {
      // one careful save shows how far off the quick ones are
      const off = (await pic.encode(plan, img.kind)).length / (plan.w * plan.h) / fresh[fresh.length - 1][1];
      for (const f of fresh) if (f[1] && !f[2].startsWith(`${img.w}x${img.h}q`)) f[1] *= off;
    }
    img.curve = [...img.curve, ...fresh].sort((a, b) => a[0] - b[0]);
  }

  /** Predicted size of this picture at level t. */
  predict(img, t) {
    const p = planImage(img, t);
    if (p.keep) return img.origLen;
    const at = (c) => {
      // bytes per pixel from a sample's measured curve
      const pts = c.filter((x) => x[1]);
      if (!pts.length) return null;
      let i = pts.findIndex((x) => x[0] >= t);
      if (i < 0) return pts[pts.length - 1][1];
      if (i === 0) return pts[0][1];
      const [t0, b0] = pts[i - 1],
        [t1, b1] = pts[i];
      return Math.exp(Math.log(b0) + ((Math.log(b1) - Math.log(b0)) * (t - t0)) / (t1 - t0));
    };
    let bpp = img.curve ? at(img.curve) : null;
    if (bpp === null) {
      const v = this.imgs
        .filter((i) => i.kind === img.kind && i.curve)
        .map((i) => at(i.curve))
        .filter(Boolean);
      if (!v.length) return img.origLen;
      bpp = v.reduce((a, b) => a + b, 0) / v.length;
    }
    return Math.min(img.origLen, bpp * p.w * p.h * (img.fix || 1));
  }
  predictTotal(t) {
    return this.base + this.imgs.reduce((a, i) => a + this.predict(i, t), 0);
  }

  // ------------------------------------------------------------ building ----
  /** Re-save every picture at level t. */
  async encodeAll(t, label, from, to) {
    const data = new Map(),
      todo = this.imgs.filter((i) => !planImage(i, t).keep);
    const guess = new Map(
      todo.map((i) => {
        i.fix = 1;
        return [i, this.predict(i, t)];
      }),
    );
    let n = 0;
    await this.pool.each(
      todo,
      (i) => i.w * i.h,
      async (img) => {
        const p = planImage(img, t);
        await this.withPicture(img, async (pic) => {
          const bytes = await pic.encode(p, img.kind);
          if (guess.get(img) < img.origLen) img.fix = bytes.length / guess.get(img);
          if (bytes.length < img.origLen) data.set(img.xref, { bytes, w: p.w, h: p.h, q: p.q, dpi: p.dpi });
        });
        this.progress(`${label} (picture ${++n} of ${todo.length})`, from + ((to - from) * n) / todo.length);
      },
    );
    return { t, data };
  }

  build(pass) {
    const doc = this.open(this.src);
    for (const img of this.imgs) {
      const d = pass.data.get(img.xref);
      if (!d) continue;
      const o = doc.newIndirect(img.xref);
      for (const k of ["DecodeParms", "Decode", "Metadata", "Alternates", "DL", "F", "FFilter", "FDecodeParms"])
        if (!o.get(k).isNull()) o.delete(k);
      o.put("Width", d.w);
      o.put("Height", d.h);
      o.put("BitsPerComponent", 8);
      o.put("Filter", doc.newName("DCTDecode"));
      if (!img.keepSpace) o.put("ColorSpace", doc.newName(img.grey ? "DeviceGray" : "DeviceRGB"));
      o.writeRawStream(d.bytes);
    }
    const bytes = this.save(doc);
    doc.destroy();
    return bytes;
  }

  /** Best quality in [lo, hi] that fits in one file. {fit, last}; fit is null if nothing in the range does. */
  async findLevel(lo, hi, label) {
    const { limit } = this,
      aim = limit * 0.985;
    if (this.predictTotal(hi) > limit * 1.05) return { fit: null, last: null };
    let bad = lo,
      good = hi,
      fit = null,
      last = null;
    const guess = () => {
      let a = bad,
        b = good;
      for (let i = 0; i < 14; i++) {
        const m = (a + b) / 2;
        if (this.predictTotal(m) <= aim) b = m;
        else a = m;
      }
      return b;
    };
    let t = guess();
    for (let round = 0; round < 5; round++) {
      const pass = await this.encodeAll(t, round ? "Fine-tuning" : label, round ? 0.75 : 0.4, round ? 0.95 : 0.75);
      const bytes = await this.build(pass);
      last = { pass, bytes };
      this.base = bytes.length - this.imgs.reduce((a, i) => a + (pass.data.get(i.xref)?.bytes.length ?? i.origLen), 0);
      if (bytes.length <= limit) {
        if (!fit || t < fit.pass.t) fit = last;
        if (bytes.length >= limit * 0.95 || t - bad < 0.03) break;
        good = t;
      } else {
        if (t >= hi) break;
        bad = t;
      }
      let next = guess();
      if (bytes.length > limit) next = Math.min(good, Math.max(next, t + 0.02));
      if (fit && Math.abs(next - fit.pass.t) < 0.02) break;
      t = next;
    }
    return { fit, last };
  }

  // ------------------------------------------------------------- choices ----
  /** Nothing clear fits, so the person chooses: still clear but over the target (4), or blurry (3). */
  async choices(extra) {
    const options = [];
    if (this.imgs.length) {
      this.progress("Working out what is possible", 0.78);
      if (this.floor?.pass.t !== 1) {
        const pass = await this.encodeAll(1, "Trying reduced quality", 0.8, 0.93);
        this.floor = { pass, bytes: await this.build(pass) };
      }
      const size = this.floor.bytes.length;
      if (size < this.origSize * 0.98) options.push({ id: 4, size, quality: this.describe(this.floor.pass) });
      const blurry = await this.blurryOption();
      if (blurry && blurry.size < size * 0.98) options.push(blurry);
    } else if (this.lossless.length < this.origSize * 0.98) options.push({ id: 3, size: this.lossless.length, fits: false });
    return { type: options.length ? "options" : "impossible", options, textOnly: !this.imgs.length, ...extra };
  }

  /** One file that goes below the clear limits; null if even that isn't really smaller. */
  async blurryOption() {
    this.progress("Checking the smallest possible single file", 0.94);
    await this.pool.each(
      this.imgs.filter((i) => i.curve),
      (i) => i.w * i.h,
      (i) => this.withPicture(i, (pic) => this.sample(i, pic, GRID.blurry)),
    );
    let lo = 1,
      hi = 2;
    const fits = this.predictTotal(2) <= this.limit * 0.985;
    if (fits)
      for (let k = 0; k < 12; k++) {
        const m = (lo + hi) / 2;
        if (this.predictTotal(m) <= this.limit * 0.985) hi = m;
        else lo = m;
      }
    const size = this.predictTotal(hi);
    return size < this.origSize * 0.98
      ? { id: 3, about: true, size: Math.round(size), fits, quality: this.describeAt(hi) }
      : null;
  }

  async choose(id) {
    if (id === 4)
      return this.finish(this.floor.bytes, "The pictures are still clear, but the file is over your target.", this.floor.pass);
    if (!this.imgs.length) return this.finish(this.lossless, "Made as small as possible without losing anything.", null);
    let r = (await this.findLevel(1, 2, "Making it as small as you asked")).fit;
    if (!r) {
      const pass = await this.encodeAll(2, "Making it as small as you asked", 0.6, 0.95);
      r = { pass, bytes: await this.build(pass) };
    }
    if (r.bytes.length >= this.origSize) return { type: "impossible" };
    return this.finish(r.bytes, "Smaller, but the pictures will look blurry.", r.pass);
  }

  // ---------------------------------------------------------- describing ----
  describe(pass) {
    return this.label((i) => {
      const d = pass && pass.data.get(i.xref);
      return d ? [d.dpi, d.q] : [Math.trunc(pass ? i.dpi : i.wasDpi || i.dpi), i.origQ];
    });
  }
  describeAt(t) {
    return this.label((i) => {
      const p = planImage(i, t);
      return p.keep || this.predict(i, t) >= i.origLen ? [Math.trunc(i.dpi), i.origQ] : [p.dpi, p.q];
    });
  }
  label(get) {
    return ["photo", "screenshot"]
      .map((kind) => {
        const res = this.imgs.filter((i) => i.kind === kind).map((i) => [...get(i), i.fmt]);
        if (!res.length) return null;
        const qs = res
            .map((r) => r[1])
            .filter(Boolean)
            .sort((a, b) => a - b),
          parts = [];
        if (qs.length)
          parts.push(qs[qs.length - 1] - qs[0] <= 2 ? `JPEG quality ${qs[0]}` : `JPEG quality ${qs[0]}-${qs[qs.length - 1]}`);
        if (res.some((r) => !r[1])) parts.push("lossless");
        return `${KIND_LABEL[kind]}: up to ${Math.max(...res.map((r) => r[0]))} DPI, ${parts.join(" + ")}`;
      })
      .filter(Boolean);
  }
}
