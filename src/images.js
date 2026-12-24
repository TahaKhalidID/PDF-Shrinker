// Reading, judging, resizing and re-saving single pictures.

// [start, still-clear floor, blurry extreme]; t = 0 untouched, 1 = floor, 2 = as small as possible
export const PROFILES = {
  photo: { dpi: [300, 150, 60], q: [88, 60, 25] },
  screenshot: { dpi: [300, 200, 72], q: [95, 85, 35] },
};

export function settings(kind, t) {
  const p = PROFILES[kind];
  const seg = t <= 1 ? 0 : 1,
    f = t <= 1 ? t : t - 1;
  const lerp = (v) => v[seg] + (v[seg + 1] - v[seg]) * f;
  return { dpi: Math.round(lerp(p.dpi) / 5) * 5, q: Math.round(lerp(p.q)) };
}

/** What to do with this picture at level t. Never goes above the original quality or size. */
export function planImage(img, t) {
  if (t <= 0) return { keep: true };
  let { dpi, q } = settings(img.kind, t);
  if (img.origQ) q = Math.min(q, img.origQ);
  const resize = dpi / img.dpi < 0.97;
  if (!resize && img.origQ && q >= img.origQ && !img.reduced) return { keep: true };
  const scale = resize ? dpi / img.dpi : 1;
  return {
    keep: false,
    q,
    dpi: resize ? dpi : Math.trunc(img.dpi),
    w: Math.max(1, Math.round(img.w * scale)),
    h: Math.max(1, Math.round(img.h * scale)),
  };
}

const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42,
  49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];
const STD_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112,
  100, 103, 99,
];

/** Walk the JPEG header: size, channels, estimated 1-100 quality, and the byte ranges worth keeping. */
export function parseJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const out = { w: 0, h: 0, comps: 0, bits: 0, quality: null, drop: [] };
  let p = 2;
  while (p + 4 <= b.length) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    if (m === 0xff) {
      p++;
      continue;
    }
    if (m === 0xda) break;
    const len = b[p + 2] * 256 + b[p + 3];
    if (len < 2) return null;
    if (m === 0xdb) {
      let q = p + 4;
      while (q < p + 2 + len) {
        const wide = b[q] >> 4,
          id = b[q] & 15;
        q++;
        if (id === 0 && out.quality === null) {
          let sum = 0;
          for (let i = 0; i < 64; i++)
            sum += ((wide ? b[q + 2 * i] * 256 + b[q + 2 * i + 1] : b[q + i]) * 100) / STD_LUMA[ZIGZAG[i]];
          const s = sum / 64;
          out.quality = Math.max(1, Math.min(100, Math.round(s <= 100 ? (200 - s) / 2 : 5000 / s)));
        }
        q += wide ? 128 : 64;
      }
    } else if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      out.bits = b[p + 4];
      out.h = b[p + 5] * 256 + b[p + 6];
      out.w = b[p + 7] * 256 + b[p + 8];
      out.comps = b[p + 9];
    } else if (m === 0xe1 || m === 0xe2) {
      // EXIF rotation and colour profiles: browsers obey them, PDF viewers don't. Leave them out.
      out.drop.push([p, p + 2 + len]);
    }
    p += 2 + len;
  }
  return out.w && out.h ? out : null;
}

/** The picture without anything hidden behind it (some phones add a short video or a second picture after the end). */
export function trimJpeg(b) {
  for (let p = 2; p + 4 <= b.length;) {
    if (b[p] !== 0xff) return b;
    const m = b[p + 1];
    if (m === 0xff) {
      p++;
      continue;
    }
    if (m === 0xd9) return b.subarray(0, p + 2);
    p += 2 + b[p + 2] * 256 + b[p + 3];
    if (m === 0xda) while ((p = b.indexOf(0xff, p)) >= 0 && (b[p + 1] === 0 || (b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7))) p += 2; // picture data, up to the next real marker
    if (p < 0) return b;
  }
  return b;
}

export function jpegBlob(b, info) {
  const parts = [];
  let at = 0;
  for (const [s, e] of info.drop) {
    parts.push(b.subarray(at, s));
    at = e;
  }
  parts.push(b.subarray(at));
  return new Blob(parts, { type: "image/jpeg" });
}

export function canvas(w, h) {
  const c = new OffscreenCanvas(w, h);
  const x = c.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!x) throw new Error("no canvas memory");
  return [c, x];
}

/** Give a canvas's memory back now instead of whenever the browser gets round to it. */
export const release = (c) => {
  if (c.close) c.close();
  else {
    c.width = 0;
    c.height = 0;
  }
};

/** Does any part of this picture let the page show through? A JPEG can't do that. */
export function seeThrough(bitmap) {
  const w = bitmap.width,
    H = 256,
    c = new OffscreenCanvas(w, H),
    x = c.getContext("2d", { willReadFrequently: true });
  try {
    for (let y = 0; y < bitmap.height; y += H) {
      const h = Math.min(H, bitmap.height - y);
      x.clearRect(0, 0, w, H);
      x.drawImage(bitmap, 0, y, w, h, 0, 0, w, h);
      const d = x.getImageData(0, 0, w, h).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] !== 255) return true;
    }
    return false;
  } finally {
    release(c);
  }
}

/** 'screenshot' = few exact colours and big flat areas; scans and photos have thousands from sensor noise. */
export function classify(bitmap, w, h, grey) {
  const s = Math.min(1, 600 / Math.max(w, h));
  const sw = Math.max(1, Math.trunc(w * s)),
    sh = Math.max(1, Math.trunc(h * s));
  const [c, x] = canvas(sw, sh);
  x.imageSmoothingEnabled = false;
  x.drawImage(bitmap, 0, 0, sw, sh);
  const px = new Uint32Array(x.getImageData(0, 0, sw, sh).data.buffer);
  release(c);
  const seen = new Map();
  for (const v of px) seen.set(v, (seen.get(v) || 0) + 1);
  const top4 =
    [...seen.values()]
      .sort((a, b) => b - a)
      .slice(0, 4)
      .reduce((a, b) => a + b, 0) / px.length;
  if (grey) return seen.size < 64 && top4 > 0.85 ? "screenshot" : "photo";
  return seen.size < 3000 && top4 > 0.4 ? "screenshot" : "photo";
}

function lanczosTable(src, dst) {
  const ratio = src / dst,
    support = 3 * ratio,
    taps = Math.ceil(support) * 2 + 1;
  const start = new Int32Array(dst),
    count = new Int32Array(dst),
    weights = new Float32Array(dst * taps);
  const sinc = (v) => {
    if (v === 0) return 1;
    v *= Math.PI;
    return Math.sin(v) / v;
  };
  for (let i = 0; i < dst; i++) {
    const c = (i + 0.5) * ratio;
    const lo = Math.max(0, Math.round(c - support)),
      hi = Math.min(src, Math.round(c + support));
    let sum = 0;
    for (let k = lo; k < hi; k++) {
      const d = (k + 0.5 - c) / ratio,
        v = Math.abs(d) < 3 ? sinc(d) * sinc(d / 3) : 0;
      weights[i * taps + k - lo] = v;
      sum += v;
    }
    for (let k = 0; k < hi - lo; k++) weights[i * taps + k] /= sum;
    start[i] = lo;
    count[i] = hi - lo;
  }
  return { start, count, weights, taps };
}

/** Lanczos resize, worked through in strips so a big page never needs a second full-size copy. */
function lanczos(ctx, sw, sh, dw, dh) {
  const H = lanczosTable(sw, dw),
    V = lanczosTable(sh, dh);
  const row = dw * 3,
    ring = V.taps + 1;
  const lines = Array.from({ length: ring }, () => new Float32Array(row)); // line y lives in lines[y % ring]
  const out = new Uint8ClampedArray(dw * dh * 4).fill(255);
  const STRIP = 128;
  let strip = null,
    stripTop = 0,
    next = 0;
  const acc = new Float32Array(row);
  for (let y = 0; y < dh; y++) {
    const lo = V.start[y],
      hi = lo + V.count[y];
    if (next < lo) next = lo;
    for (; next < hi; next++) {
      if (!strip || next >= stripTop + STRIP || next < stripTop) {
        stripTop = next;
        strip = ctx.getImageData(0, stripTop, sw, Math.min(STRIP, sh - stripTop)).data;
      }
      const base = (next - stripTop) * sw * 4,
        line = lines[next % ring];
      for (let x = 0, o = 0; x < dw; x++, o += 3) {
        let r = 0,
          g = 0,
          b = 0,
          p = base + H.start[x] * 4,
          w = x * H.taps;
        for (const e = w + H.count[x]; w < e; w++, p += 4) {
          const k = H.weights[w];
          r += strip[p] * k;
          g += strip[p + 1] * k;
          b += strip[p + 2] * k;
        }
        line[o] = r;
        line[o + 1] = g;
        line[o + 2] = b;
      }
    }
    acc.fill(0);
    for (let k = lo, w = y * V.taps; k < hi; k++, w++) {
      const f = V.weights[w],
        line = lines[k % ring];
      for (let i = 0; i < row; i++) acc[i] += line[i] * f;
    }
    for (let i = 0, o = y * dw * 4; i < row; i += 3, o += 4) {
      out[o] = acc[i];
      out[o + 1] = acc[i + 1];
      out[o + 2] = acc[i + 2];
    }
  }
  return new ImageData(out, dw, dh);
}

/** Resized pixels on a new canvas. Very large pictures are first halved (exact 2x2 average), then Lanczos. */
function resized(source, w, h) {
  let sw = source.width,
    sh = source.height,
    src = source,
    cx = source.getContext?.("2d");
  while (sw / 2 >= w * 1.5 && sh / 2 >= h * 1.5) {
    const nw = sw >> 1,
      nh = sh >> 1,
      [c, x] = canvas(nw, nh);
    x.imageSmoothingQuality = "low";
    x.drawImage(src, 0, 0, nw * 2, nh * 2, 0, 0, nw, nh);
    if (src !== source) release(src);
    src = c;
    cx = x;
    sw = nw;
    sh = nh;
  }
  if (!cx) {
    const [c, x] = canvas(sw, sh);
    x.drawImage(src, 0, 0);
    src = c;
    cx = x;
  } // a huge photo kept as a bitmap
  if (sw === w && sh === h) return [src, cx];
  const data = lanczos(cx, sw, sh, w, h);
  if (src !== source) release(src);
  const [c, x] = canvas(w, h);
  x.putImageData(data, 0, 0);
  return [c, x];
}

/** The browser's own resize: much faster, a little less exact. Only for estimating sizes, never for the result. */
function rough(source, w, h) {
  if (source.width === w && source.height === h) return resized(source, w, h);
  const [c, x] = canvas(w, h);
  x.imageSmoothingQuality = "high";
  x.drawImage(source, 0, 0, w, h);
  return [c, x];
}

/** Photos: normal JPEG bytes. Screenshots and grey pages: raw pixels, for MuPDF to save with full colour detail. */
export async function render(source, plan, kind, grey, quick) {
  const [c, x] = (quick ? rough : resized)(source, plan.w, plan.h);
  try {
    if (kind === "photo" && !grey)
      return { jpeg: await (await c.convertToBlob({ type: "image/jpeg", quality: plan.q / 100 })).arrayBuffer() };
    const src = x.getImageData(0, 0, plan.w, plan.h).data,
      n = grey ? 1 : 3,
      px = new Uint8Array(plan.w * plan.h * n);
    for (let i = 0, o = 0; i < src.length; i += 4) {
      px[o++] = src[i];
      if (n === 3) {
        px[o++] = src[i + 1];
        px[o++] = src[i + 2];
      }
    }
    return { pixels: px.buffer };
  } finally {
    if (c !== source) release(c);
  }
}

export function pixelsToJpeg(mupdf, px, w, h, q, grey) {
  const pm = new mupdf.Pixmap(grey ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  try {
    pm.getPixels().set(new Uint8Array(px));
    return pm.asJPEG(q, false);
  } finally {
    pm.destroy();
  }
}

/** What kind of picture this is, from its first bytes. null = a kind that is always left alone. "skip" = left alone, worth mentioning. */
export function inspect(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length);
  if (b[0] === 0xff && b[1] === 0xd8) {
    const i = parseJpeg(b);
    if (!i || i.bits !== 8 || (i.comps !== 1 && i.comps !== 3)) return "skip"; // print colours (CMYK) would change
    const extra = i.drop
      .filter(([s, e]) => b[s + 1] === 0xe2 && e - s > 18 && String.fromCharCode(...b.subarray(s + 4, s + 15)) === "ICC_PROFILE")
      .map(([s, e]) => b.slice(s, e));
    const exif = i.drop.find(
      ([s, e]) => b[s + 1] === 0xe1 && e - s > 24 && String.fromCharCode(...b.subarray(s + 4, s + 8)) === "Exif",
    );
    return {
      fmt: "JPEG",
      w: i.w,
      h: i.h,
      grey: i.comps === 1,
      origQ: i.quality,
      icc: extra,
      turn: exif ? orientation(b.subarray(exif[0] + 10, exif[1])) : 1,
    };
  }
  if (b[0] === 0x89 && b[1] === 0x50) {
    const out = {
      fmt: "PNG",
      mime: "image/png",
      w: v.getUint32(16),
      h: v.getUint32(20),
      grey: b[25] === 0 || b[25] === 4,
      origQ: null,
      turn: 1,
    };
    if (b[24] === 16 && out.grey) return "skip";
    for (let p = 8; p + 8 < b.length; p += 12 + v.getUint32(p)) {
      const type = String.fromCharCode(...b.subarray(p + 4, p + 8));
      if (type === "acTL") return null; // animated
      if (type === "iCCP") {
        const d = b.subarray(p + 8, p + 8 + v.getUint32(p));
        out.iccp = d.slice(d.indexOf(0) + 2);
      }
      if (type === "IDAT") break;
    }
    return out;
  }
  if (b[0] === 0x42 && b[1] === 0x4d)
    return {
      fmt: "BMP",
      mime: "image/bmp",
      w: v.getInt32(18, true),
      h: Math.abs(v.getInt32(22, true)),
      grey: false,
      origQ: null,
      turn: 1,
    };
  if ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 42) || (b[0] === 0x4d && b[1] === 0x4d && b[3] === 42)) {
    const le = b[0] === 0x49,
      ifd = v.getUint32(4, le),
      n = v.getUint16(ifd, le);
    return v.getUint32(ifd + 2 + 12 * n, le) ? null : { fmt: "TIFF", origQ: null, turn: 1 }; // several pages: leave alone
  }
  return null; // drawings (EMF, WMF, SVG) and animations (GIF)
}
function orientation(t) {
  const v = new DataView(t.buffer, t.byteOffset, t.length),
    le = t[0] === 0x49;
  try {
    const ifd = v.getUint32(4, le);
    for (let i = 0; i < v.getUint16(ifd, le); i++)
      if (v.getUint16(ifd + 2 + 12 * i, le) === 0x112) {
        const o = v.getUint16(ifd + 10 + 12 * i, le);
        return o >= 1 && o <= 8 ? o : 1;
      }
  } catch {
    /* unreadable: no rotation */
  }
  return 1;
}
