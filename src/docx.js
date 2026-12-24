// Word files (.docx, .docm, .dotx, .dotm): a zip holding the text and layout as XML, and every picture as its own file.
// Only picture files are replaced. When a PNG becomes a JPEG its name also changes in the two kinds of list that
// mention it (*.rels and [Content_Types].xml); nothing else is edited. Same quality rules as for PDFs.
import { Job, UserError } from "./engine.js";
import { parseJpeg, jpegBlob, inspect } from "./images.js";

const PAGE_INCHES = 11.7; // used when a picture's size on the page isn't written down
const enc = new TextEncoder(),
  dec = new TextDecoder("utf-8", { fatal: true });
const DAMAGED = "This file can't be read as a Word file. It may be damaged.";

// ---------------------------------------------------------------- zip ----
const CRC = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(b) {
  let c = -1;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
const through = async (parts, stream) =>
  new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(stream)).arrayBuffer());

/** {name: {name, method, crc, size, data (packed), time}}; data are views into b, not copies. */
export function readZip(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.length),
    out = new Map();
  let e = b.length - 22;
  while (e >= 0 && e > b.length - 66000 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0 || v.getUint32(e, true) !== 0x06054b50) throw new Error("no zip directory");
  let p = v.getUint32(e + 16, true);
  for (let n = v.getUint16(e + 10, true); n > 0; n--) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error("bad zip directory");
    const u16 = (o) => v.getUint16(p + o, true),
      u32 = (o) => v.getUint32(p + o, true);
    const name = dec.decode(b.subarray(p + 46, p + 46 + u16(28))),
      packed = u32(20),
      at = u32(42),
      method = u16(10);
    if (u16(8) & 1 || (method !== 0 && method !== 8) || v.getUint32(at, true) !== 0x04034b50) throw new Error("unusual zip");
    const from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
    if (from + packed > b.length || out.has(name)) throw new Error("bad zip entry");
    if (!name.endsWith("/"))
      out.set(name, { name, method, crc: u32(16), size: u32(24), time: u32(12), data: b.subarray(from, from + packed) });
    p += 46 + u16(28) + u16(30) + u16(32);
  }
  return out;
}

/** The unpacked bytes of an entry; fails if they don't match the entry's checksum. */
async function unpack(e) {
  if (e.method === 0) {
    if (crc32(e.data) !== e.crc) throw new Error("damaged entry");
    return e.data;
  }
  const tail = new DataView(new ArrayBuffer(8));
  tail.setUint32(0, e.crc, true);
  tail.setUint32(4, e.size, true);
  return through([new Uint8Array([31, 139, 8, 0, 0, 0, 0, 0, 0, 255]), e.data, tail], new DecompressionStream("gzip")); // checks the sum itself
}

async function pack(name, bytes, time) {
  const z = await through([bytes], new CompressionStream("gzip")),
    v = new DataView(z.buffer),
    crc = v.getUint32(z.length - 8, true);
  return z.length - 18 < bytes.length
    ? { name, method: 8, crc, size: bytes.length, time, data: z.subarray(10, z.length - 8) }
    : { name, method: 0, crc, size: bytes.length, time, data: bytes };
}

function writeZip(entries) {
  const names = entries.map((e) => enc.encode(e.name));
  const out = new Uint8Array(entries.reduce((a, e, i) => a + 76 + 2 * names[i].length + e.data.length, 22)),
    v = new DataView(out.buffer);
  let p = 0;
  const starts = [];
  const common = (e, n) => {
    // the fields both headers share
    v.setUint16(p, 20, true);
    v.setUint16(p + 2, 0x800, true);
    v.setUint16(p + 4, e.method, true);
    v.setUint32(p + 6, e.time, true);
    v.setUint32(p + 10, e.crc, true);
    v.setUint32(p + 14, e.data.length, true);
    v.setUint32(p + 18, e.size, true);
    v.setUint16(p + 22, n, true);
  };
  entries.forEach((e, i) => {
    starts.push(p);
    v.setUint32(p, 0x04034b50, true);
    p += 4;
    common(e, names[i].length);
    p += 26;
    out.set(names[i], p);
    p += names[i].length;
    out.set(e.data, p);
    p += e.data.length;
  });
  const dir = p;
  entries.forEach((e, i) => {
    v.setUint32(p, 0x02014b50, true);
    v.setUint16(p + 4, 20, true);
    p += 6;
    common(e, names[i].length);
    v.setUint32(p + 36, starts[i], true);
    p += 40;
    out.set(names[i], p);
    p += names[i].length;
  });
  v.setUint32(p, 0x06054b50, true);
  v.setUint16(p + 8, entries.length, true);
  v.setUint16(p + 10, entries.length, true);
  v.setUint32(p + 12, p - dir, true);
  v.setUint32(p + 16, dir, true);
  return out;
}

// ---------------------------------------------------------------- XML ----
const plain = (s) =>
  s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, x, d, n) =>
    x
      ? String.fromCodePoint(parseInt(x, 16))
      : d
        ? String.fromCodePoint(+d)
        : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[n] ?? m),
  );
const escaped = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
/** All elements as {name, tag, up, kids}, names without their prefix. */
function parseXml(xml) {
  const root = { name: "", tag: "", up: null, kids: [] },
    all = [];
  let at = root;
  for (let p = xml.indexOf("<"); p >= 0; p = xml.indexOf("<", p)) {
    const skip = xml.startsWith("<!--", p)
      ? "-->"
      : xml.startsWith("<![CDATA[", p)
        ? "]]>"
        : xml[p + 1] === "?" || xml[p + 1] === "!"
          ? ">"
          : null;
    if (skip) {
      p = xml.indexOf(skip, p);
      if (p < 0) break;
      continue;
    }
    let q = p + 1;
    for (; q < xml.length && xml[q] !== ">"; q++)
      if (xml[q] === '"' || xml[q] === "'") {
        q = xml.indexOf(xml[q], q + 1);
        if (q < 0) return all;
      }
    if (xml[p + 1] === "/") at = at.up || root;
    else {
      const tag = xml.slice(p + 1, q),
        el = { name: /^(?:[^\s:/]+:)?([^\s/]*)/.exec(tag)[1], tag, up: at, kids: [] };
      at.kids.push(el);
      all.push(el);
      if (xml[q - 1] !== "/") at = el;
    }
    p = q;
  }
  return all;
}
const attr = (el, name) => {
  const m = el && new RegExp(`[\\s:]${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(el.tag);
  return m ? plain(m[1] ?? m[2]) : null;
};
const child = (el, ...names) => {
  for (const n of names) el = el?.kids.find((k) => k.name === n);
  return el;
};
const num = (s) => {
  const v = parseFloat(s);
  return Number.isFinite(v) ? v : 0;
};
const cssInches = (style, key) => {
  const m = new RegExp(`(?:^|;)\\s*${key}\\s*:\\s*([\\d.]+)\\s*(pt|in|cm|mm|px|pc|)`).exec(style || "");
  return m ? num(m[1]) / { pt: 72, in: 1, cm: 2.54, mm: 25.4, px: 96, pc: 6, "": 72 }[m[2]] : 0;
};

/** Size in inches at which the full, uncropped picture is shown; null if it isn't written down. */
function blipSize(el) {
  const crop = child(el.up, "srcRect"),
    [l, t, r, b] = ["l", "t", "r", "b"].map((k) => num(attr(crop, k)) / 100000);
  let size = null;
  for (let n = el.up; n; n = n.up) {
    if (!size) {
      const ext =
        (n.name === "spPr" ? child(n, "xfrm", "ext") : child(n, "spPr", "xfrm", "ext")) ||
        (n.name === "inline" || n.name === "anchor" ? child(n, "extent") : null);
      if (ext) size = [num(attr(ext, "cx")), num(attr(ext, "cy"))];
    }
    if (size && (n.name === "wgp" || n.name === "grpSp")) {
      // inside a group the numbers are in the group's own units
      const real = child(n, "grpSpPr", "xfrm", "ext"),
        inner = child(n, "grpSpPr", "xfrm", "chExt");
      if (real && inner) size = size.map((v, i) => (v * num(attr(real, "c" + "xy"[i]))) / (num(attr(inner, "c" + "xy"[i])) || 1));
    }
  }
  const w = 1 - l - r,
    h = 1 - t - b;
  return size && Math.min(...size) > 0 && w > 0.01 && h > 0.01 ? [size[0] / 914400 / w, size[1] / 914400 / h] : null;
}
function vmlSize(el) {
  if (el.up.up?.name === "group") return null; // group units: treat it as page-sized, which is the careful choice
  const style = attr(el.up, "style"),
    w = cssInches(style, "width"),
    h = cssInches(style, "height");
  const cut = (k) => {
    const v = attr(el, k) || "0";
    return num(v) / (v.endsWith("f") ? 65536 : v.endsWith("%") ? 100 : 1);
  };
  const cw = 1 - cut("cropleft") - cut("cropright"),
    ch = 1 - cut("croptop") - cut("cropbottom");
  return w && h && cw > 0.01 && ch > 0.01 ? [w / cw, h / ch] : null;
}

// ----------------------------------------------------------- pictures ----
/** ICC profile as JPEG segments. */
function iccSegments(profile) {
  const out = [],
    MAX = 65000,
    n = Math.ceil(profile.length / MAX);
  for (let i = 0; i < n; i++) {
    const d = profile.subarray(i * MAX, (i + 1) * MAX),
      len = d.length + 16;
    out.push(new Uint8Array([0xff, 0xe2, len >> 8, len & 255, ...enc.encode("ICC_PROFILE\0"), i + 1, n, ...d]));
  }
  return out;
}
/** Put back the two things that change how a photo looks: which way up it is, and its colour profile (instead of the browser's own). */
function dress(jpeg, img) {
  const own = parseJpeg(jpeg).drop;
  if (own.length) {
    const keep = [];
    let at = 0;
    for (const [s, e] of own) {
      keep.push(...jpeg.subarray(at, s));
      at = e;
    }
    const head = new Uint8Array(keep.length + jpeg.length - at);
    head.set(keep);
    head.set(jpeg.subarray(at), keep.length);
    jpeg = head;
  }
  const extra =
    img.turn > 1
      ? [
          new Uint8Array([
            0xff,
            0xe1,
            0,
            34,
            0x45,
            0x78,
            0x69,
            0x66,
            0,
            0,
            0x4d,
            0x4d,
            0,
            42,
            0,
            0,
            0,
            8,
            0,
            1,
            1,
            0x12,
            0,
            3,
            0,
            0,
            0,
            1,
            0,
            img.turn,
            0,
            0,
            0,
            0,
            0,
            0,
          ]),
        ]
      : [];
  extra.push(...(img.icc || []));
  if (!extra.length) return jpeg;
  const at = jpeg[2] === 0xff && jpeg[3] === 0xe0 ? 4 + jpeg[4] * 256 + jpeg[5] : 2;
  const out = new Uint8Array(jpeg.length + extra.reduce((a, x) => a + x.length, 0));
  let p = at;
  out.set(jpeg.subarray(0, at));
  for (const x of extra) {
    out.set(x, p);
    p += x.length;
  }
  out.set(jpeg.subarray(at), p);
  return out;
}

// ---------------------------------------------------------------- job ----
export class DocxJob extends Job {
  load(bytes) {
    this.bytes = bytes;
    this.skipped = 0;
  }

  async openWord() {
    const b = this.bytes;
    if (b[0] === 0xd0 && b[1] === 0xcf) {
      const key = "EncryptedPackage",
        hit = (i) => {
          for (let k = 0; k < key.length; k++) if (b[i + 2 * k] !== key.charCodeAt(k) || b[i + 2 * k + 1]) return false;
          return true;
        };
      for (let i = b.indexOf(69); i >= 0; i = b.indexOf(69, i + 1))
        if (hit(i)) throw new UserError("This Word file is locked with a password. Remove the password first, then try again.");
      throw new UserError("This is the old Word format. Open it in Word, save it as .docx, then shrink that.");
    }
    this.rels = new Map();
    try {
      this.parts = readZip(b);
      this.types = dec.decode(await unpack(this.parts.get("[Content_Types].xml")));
      if (!/wordprocessingml|ms-word/.test(this.types)) throw new Error("not Word");
      for (const [n, e] of this.parts) if (n.endsWith(".rels")) this.rels.set(n, dec.decode(await unpack(e)));
    } catch {
      throw new UserError(DAMAGED);
    }
    if ([...this.parts.keys()].some((n) => n.startsWith("_xmlsignatures/")))
      throw new UserError("This Word file is digitally signed. Shrinking it would break the signature.");
    for (const [n, e] of this.parts) {
      // pack everything as tightly as this phone can, without changing it
      if (e.method === 8 && !/\.(xml|rels|vml|bin)$/i.test(n)) continue;
      if (e.method === 0 && e.data[0] === 0xff && e.data[1] === 0xd8) continue; // JPEGs don't pack any further
      const p = await pack(n, await unpack(e), e.time);
      if (p.data.length < e.data.length) this.parts.set(n, p);
    }
  }

  owner(rels) {
    const m = /^(.*\/)?_rels\/([^/]*)\.rels$/.exec(rels);
    return m ? (m[1] || "") + m[2] : "";
  }
  resolve(owner, target) {
    let t = plain(target);
    try {
      t = decodeURIComponent(t);
    } catch {
      /* keep as it is */
    }
    const out = [];
    for (const s of (t.startsWith("/") ? t : `${owner.slice(0, owner.lastIndexOf("/") + 1)}${t}`).split("/"))
      if (s === "..") out.pop();
      else if (s && s !== ".") out.push(s);
    const full = out.join("/");
    return this.parts.has(full) ? full : null;
  }

  /** {picture file: [width, height] in inches}; pictures used as a repeating pattern are left out. */
  async shown() {
    const sizes = new Map(),
      used = new Set(),
      leave = new Set();
    for (const [name, xml] of this.rels) {
      const owner = this.owner(name),
        links = new Map();
      for (const r of parseXml(xml))
        if (r.name === "Relationship" && attr(r, "TargetMode") !== "External") {
          const part = this.resolve(owner, attr(r, "Target") || "");
          if (part) links.set(attr(r, "Id"), part);
        }
      if (!links.size || !this.parts.has(owner) || !/\.(xml|vml)$/.test(owner)) continue;
      let text;
      try {
        text = dec.decode(await unpack(this.parts.get(owner)));
      } catch {
        throw new UserError(DAMAGED);
      }
      if (!/blip|imagedata|fill|stroke/.test(text)) continue;
      for (const el of parseXml(text)) {
        const blip = el.name === "blip",
          pattern = el.name === "fill" || el.name === "stroke";
        if (!blip && !pattern && el.name !== "imagedata") continue;
        const part = links.get(blip ? attr(el, "embed") : attr(el, "id") || attr(el, "relid"));
        if (!part) continue;
        if (pattern || (blip && child(el.up, "tile"))) {
          leave.add(part);
          continue;
        }
        used.add(part);
        const size = blip ? blipSize(el) : vmlSize(el),
          old = sizes.get(part);
        if (size && (!old || Math.max(...size) > Math.max(...old))) sizes.set(part, size);
      }
    }
    for (const p of used) if (!sizes.has(p)) sizes.set(p, [PAGE_INCHES, PAGE_INCHES]);
    for (const p of leave) sizes.delete(p);
    return sizes;
  }

  async findPictures() {
    const list = [];
    for (const [part, [sw, sh]] of await this.shown()) {
      let info = null;
      try {
        const bytes = await unpack(this.parts.get(part));
        info = inspect(bytes);
        if (info?.fmt === "TIFF") {
          const i = new this.mupdf.Image(bytes);
          info.w = i.getWidth();
          info.h = i.getHeight();
          i.destroy();
        }
        if (info?.iccp) {
          info.icc = iccSegments(await through([info.iccp], new DecompressionStream("deflate")));
          delete info.iccp;
        }
      } catch {
        info = "skip";
      }
      if (info === "skip") {
        this.skipped++;
        continue;
      }
      if (!info || !(info.w * info.h >= 150 * 150)) continue;
      if (info.icc && info.icc.reduce((a, x) => a + x.length, 0) > 100000) info.icc = [];
      const { w, h, turn } = info;
      let dpi = Math.min(w / sw, h / sh);
      if (turn >= 5) dpi = Math.max(dpi, Math.min(w / sh, h / sw)); // a photo turned on its side by its orientation tag
      list.push({ ...info, xref: part, origLen: this.parts.get(part).data.length, dpi });
    }
    return list;
  }

  async withPicture(img, fn) {
    let pic = null;
    try {
      const bytes = await unpack(this.parts.get(img.xref));
      if (img.fmt === "TIFF") {
        const i = new this.mupdf.Image(bytes);
        pic = await this.pool.open({ rgba: this.pixels(i, img), w: img.w, h: img.h, grey: img.grey });
      } else
        pic = await this.pool.open({
          blob: img.fmt === "JPEG" ? jpegBlob(bytes, parseJpeg(bytes)) : new Blob([bytes], { type: img.mime }),
          w: img.w,
          h: img.h,
          grey: img.grey,
          solid: img.fmt !== "JPEG",
        });
      if (!pic) throw new Error("see-through, or out of memory for a picture");
      const { encode } = pic;
      await fn({ ...pic, encode: async (plan, kind, quick) => dress(await encode(plan, kind, quick), img) });
    } catch (e) {
      if (!img.kind) this.skipped++;
      else throw e;
    } finally {
      pic?.close();
    }
  }

  // ---- writing ----
  typeOf(types, ext) {
    const m = new RegExp(`<(?:\\w+:)?Default\\b[^>]*\\bExtension\\s*=\\s*"${ext}"[^>]*>`, "i").exec(types),
      t = m && /ContentType\s*=\s*"([^"]*)"/.exec(m[0]);
    return t ? t[1].toLowerCase() : null;
  }

  async build(pass) {
    const rename = new Map(),
      taken = new Set([...this.parts.keys()].map((n) => n.toLowerCase()));
    const ext = ["jpeg", "jpg", "jpe", "jfif"].find((e) => [null, "image/jpeg"].includes(this.typeOf(this.types, e))) || "jpeg";
    for (const img of this.imgs) {
      if (img.fmt === "JPEG" || !pass?.data.has(img.xref)) continue;
      const base = img.xref.replace(/\.[^./]*$/, "");
      let name = `${base}.${ext}`;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}_${n}.${ext}`;
      taken.add(name.toLowerCase());
      rename.set(img.xref, name);
    }
    const changed = new Map();
    if (rename.size) {
      let types = this.types;
      if (!this.typeOf(types, ext))
        types = types.replace(/<(?:\w+:)?Types\b[^>]*>/, (m) => `${m}<Default Extension="${ext}" ContentType="image/jpeg"/>`);
      // a picture listed by its own name: the general rule for JPEGs covers it now
      types = types.replace(/<(?:\w+:)?Override\b[^>]*\/>/g, (m) => {
        const p = /PartName\s*=\s*"\/([^"]*)"/.exec(m);
        return p && rename.has(plain(p[1])) ? "" : m;
      });
      if (types !== this.types) changed.set("[Content_Types].xml", types);
      for (const [name, xml] of this.rels) {
        const owner = this.owner(name);
        const next = xml.replace(/<(?:\w+:)?Relationship\b[^>]*>/g, (m) =>
          /TargetMode\s*=\s*["']External/.test(m)
            ? m
            : m.replace(/(\bTarget\s*=\s*)(["'])(.*?)\2/, (all, a, q, t) => {
                const to = rename.get(this.resolve(owner, t));
                return to ? a + q + t.slice(0, t.lastIndexOf("/") + 1) + escaped(to.slice(to.lastIndexOf("/") + 1)) + q : all;
              }),
        );
        if (next !== xml) changed.set(name, next);
      }
    }
    const out = [];
    for (const [name, e] of this.parts) {
      const pic = pass?.data.get(name);
      if (pic)
        out.push({
          name: rename.get(name) || name,
          method: 0,
          crc: crc32(pic.bytes),
          size: pic.bytes.length,
          time: e.time,
          data: pic.bytes,
        });
      else out.push(changed.has(name) ? await pack(name, enc.encode(changed.get(name)), e.time) : e);
    }
    return writeZip(out);
  }

  /** Never hand out a broken file: everything unpacks, the text is untouched, and every link still leads somewhere. */
  async finish(bytes, headline, pass) {
    const now = readZip(bytes),
      names = new Set(now.keys());
    let ok = now.size === this.parts.size;
    for (const [n, e] of now) {
      const part = await unpack(e);
      if (n.endsWith(".rels")) {
        const before = parseXml(this.rels.get(n)),
          after = parseXml(dec.decode(part)),
          owner = this.owner(n);
        ok &&=
          before.length === after.length &&
          before.every((r, i) => {
            const from = attr(r, "TargetMode") !== "External" && this.resolve(owner, attr(r, "Target") || "");
            if (!from) return r.tag === after[i].tag;
            const parts = this.parts;
            this.parts = now;
            const to = this.resolve(owner, attr(after[i], "Target") || "");
            this.parts = parts;
            return names.has(to);
          });
      } else if (/\.(xml|vml|bin)$/i.test(n) && n !== "[Content_Types].xml")
        ok &&= e.crc === this.parts.get(n)?.crc && e.size === this.parts.get(n).size;
    }
    if (!ok) throw new Error("the new Word file failed its check");
    return {
      type: "done",
      word: true,
      headline,
      bytes,
      skipped: this.skipped,
      quality: pass && this.imgs.length ? { before: this.describe(null), after: this.describe(pass) } : null,
    };
  }

  async run() {
    if (this.origSize <= this.limit) return { type: "already" };
    this.progress("Cleaning up the file", 0);
    await this.openWord();
    this.imgs = [];
    const clean = await this.build(null);
    this.cleanSize = clean.length;
    if (clean.length <= this.limit) return this.finish(clean, "Fits without touching the pictures.", null);
    await this.judge(await this.findPictures());
    this.base = this.cleanSize - this.imgs.reduce((a, i) => a + i.origLen, 0);
    if (this.imgs.length) {
      const found = await this.findLevel(0, 1, "Finding the best quality that fits");
      if (found.fit) return this.finish(found.fit.bytes, "Fits with clear pictures.", found.fit.pass);
      this.floor = found.last;
    } else this.lossless = clean;
    return this.choices({ word: true, other: this.base > this.limit ? this.base : 0 });
  }
}
