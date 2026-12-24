// Makes one PDF from photos: one photo per page, in the order they were put.
// Every photo is read from the phone only while it is needed, so many big photos don't fill the memory.
import { Job, UserError } from "./engine.js";
import { canvas, inspect, jpegBlob, parseJpeg, pixelsToJpeg, PROFILES, release, render, trimJpeg } from "./images.js";

const A4 = [595.28, 841.89]; // points
const LONG = 2.5; // pictures longer than this (scrolling screenshots) get a longer page, or they'd be too thin to read
// How the picture is laid on a page of w x h, for each of the 8 ways a camera can be held (EXIF orientation).
const TURN = [
  null,
  (w, h) => [w, 0, 0, h, 0, 0],
  (w, h) => [-w, 0, 0, h, w, 0],
  (w, h) => [-w, 0, 0, -h, w, h],
  (w, h) => [w, 0, 0, -h, 0, h],
  (w, h) => [0, -h, -w, 0, w, h],
  (w, h) => [0, -h, w, 0, 0, h],
  (w, h) => [0, h, w, 0, 0, 0],
  (w, h) => [0, h, -w, 0, w, 0],
];

/** The colour profile from its JPEG segments, or null if it doesn't match the picture. */
function profile(segments, grey) {
  if (!segments?.length) return null;
  const parts = [...segments].sort((a, b) => a[16] - b[16]).map((s) => s.subarray(18)),
    out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out.length < 100000 && String.fromCharCode(...out.subarray(16, 20)) === (grey ? "GRAY" : "RGB ") ? out : null;
}

export class PhotoJob extends Job {
  load(photos) {
    this.files = photos;
    this.pages = photos.length;
    this.skipped = 0;
    this.origSize = Infinity; // there is no earlier PDF that the new one has to beat
  }

  async run() {
    this.imgs = [];
    for (const [i, file] of this.files.entries()) {
      this.progress(`Reading photo ${i + 1} of ${this.pages}`, (0.05 * i) / this.pages);
      this.imgs.push(await this.look(file, i));
    }
    this.files = null;
    this.base = 3000 + 700 * this.pages;
    if (this.predictTotal(0) <= this.limit * 1.02) {
      const bytes = await this.build(null);
      if (bytes.length <= this.limit) return this.finish(bytes, "Fits with your photos at full quality.", null);
    }
    let ready = 0;
    await this.pool.each(
      this.imgs,
      (i) => i.w * i.h,
      async (img) => {
        await this.bringDown(img);
        this.progress(`Preparing the photos (${++ready} of ${this.pages})`, 0.05 + (0.15 * ready) / this.pages);
      },
    );
    await this.judge(this.imgs);
    const found = await this.findLevel(0, 1, "Finding the best quality that fits");
    if (found.fit) return this.finish(found.fit.bytes, "Fits with clear pictures.", found.fit.pass);
    this.floor = found.last;
    return this.choices();
  }

  /** Camera photos have far more pixels than the sharpest setting uses. Reducing them once, almost without loss, makes every later step faster. */
  async bringDown(img) {
    const most = PROFILES.photo.dpi[0],
      k = most / img.dpi;
    if (k > 0.9) return;
    const w = Math.max(1, Math.round(img.w * k)),
      h = Math.max(1, Math.round(img.h * k));
    const bytes = await this.read(img.file, img.xref);
    // the browser's own resize is about four times faster than ours, and just as good for this gentle first step
    const pic = await this.pool.open({
      blob: jpegBlob(bytes, parseJpeg(bytes)),
      w,
      h,
      grey: img.grey,
      shrink: { resizeWidth: w, resizeHeight: h, resizeQuality: k > 0.5 ? "high" : "medium" },
    });
    if (!pic) return; // withPicture tries another way
    try {
      const jpeg = await pic.encode({ w, h, q: 96 }, await pic.classify());
      Object.assign(img, { file: new Blob([jpeg]), w, h, dpi: most, wasDpi: img.dpi, reduced: true, origLen: jpeg.length });
    } finally {
      pic.close();
    }
  }

  async read(file, i) {
    try {
      const b = new Uint8Array(await file.arrayBuffer());
      return b[0] === 0xff && b[1] === 0xd8 ? trimJpeg(b) : b;
    } catch {
      throw new UserError(`Photo ${i + 1} can't be opened any more. Remove it, or choose it again.`);
    }
  }

  async look(file, i) {
    const bytes = await this.read(file, i);
    let info = null;
    try {
      info = inspect(bytes);
    } catch {
      /* handled as "something else" below */
    }
    if (info?.fmt === "JPEG") info.origLen = jpegBlob(bytes, parseJpeg(bytes)).size;
    else {
      // PNG, WebP and so on: turned into a near-perfect JPEG once. See-through parts become white, like paper.
      let bitmap;
      try {
        bitmap = await createImageBitmap(file);
      } catch {
        throw new UserError(`Photo ${i + 1} can't be read. Remove it, then try again.`);
      }
      const w = bitmap.width,
        h = bitmap.height,
        [c, x] = canvas(w, h);
      x.fillStyle = "#fff";
      x.fillRect(0, 0, w, h);
      x.drawImage(bitmap, 0, 0);
      bitmap.close();
      const { pixels } = await render(c, { w, h }, "screenshot", false);
      release(c);
      const jpeg = pixelsToJpeg(this.mupdf, pixels, w, h, 95, false);
      file = new Blob([jpeg]);
      info = { fmt: "JPEG", w, h, grey: false, origQ: 95, turn: 1, origLen: jpeg.length };
    }
    const sideways = info.turn >= 5,
      w = sideways ? info.h : info.w,
      h = sideways ? info.w : info.h,
      long = Math.max(w, h),
      short = Math.min(w, h);
    const scale = Math.min(14000 / long, long / short > LONG ? A4[1] / LONG / short : Math.min(A4[1] / long, A4[0] / short));
    return { ...info, icc: profile(info.icc, info.grey), xref: i, file, pw: w * scale, ph: h * scale, dpi: 72 / scale };
  }

  async withPicture(img, fn) {
    const bytes = await this.read(img.file, img.xref),
      info = parseJpeg(bytes);
    let pic = await this.pool.open({ blob: jpegBlob(bytes, info), w: img.w, h: img.h, grey: img.grey });
    try {
      if (!pic) {
        // the browser can't, so let MuPDF try. It also turns the colours into plain ones.
        let rgba;
        try {
          rgba = this.pixels(new this.mupdf.Image(bytes), img);
        } catch {
          throw new UserError(`Photo ${img.xref + 1} can't be read. Remove it, then try again.`);
        }
        img.icc = null;
        pic = await this.pool.open({ rgba, w: img.w, h: img.h, grey: img.grey });
        if (!pic) throw new Error("out of memory for a picture");
      }
      await fn(pic);
    } finally {
      pic?.close();
    }
  }

  async build(pass) {
    const doc = new this.mupdf.PDFDocument(),
      name = (n) => doc.newName(n);
    try {
      for (const img of this.imgs) {
        const d = pass?.data.get(img.xref);
        let { bytes, w, h } = d || img;
        if (!d) {
          const b = await this.read(img.file, img.xref);
          bytes = new Uint8Array(await jpegBlob(b, parseJpeg(b)).arrayBuffer());
        } // no location or camera details
        const plain = name(img.grey ? "DeviceGray" : "DeviceRGB");
        const space = img.icc ? [name("ICCBased"), doc.addStream(img.icc, { N: img.grey ? 1 : 3, Alternate: plain })] : plain;
        const picture = doc.addRawStream(bytes, {
          Type: name("XObject"),
          Subtype: name("Image"),
          Width: w,
          Height: h,
          BitsPerComponent: 8,
          ColorSpace: space,
          Filter: name("DCTDecode"),
        });
        const m = TURN[img.turn](img.pw, img.ph)
          .map((v) => v.toFixed(3))
          .join(" ");
        doc.insertPage(-1, doc.addPage([0, 0, img.pw, img.ph], 0, { XObject: { P: picture } }, `q ${m} cm /P Do Q`));
      }
      return this.save(doc);
    } finally {
      doc.destroy();
    }
  }
}
