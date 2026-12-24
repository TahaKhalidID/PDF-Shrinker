// Finds every picture in the PDF and how big it is really shown on the page.

const WS = new Uint8Array(256),
  DELIM = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) WS[c] = 1;
for (const c of "()<>[]{}/%") DELIM[c.charCodeAt(0)] = 1;

/** Reads page drawing commands, calling onDo(name, matrix) for every picture/form drawn. */
export function runContent(b, ctm, onDo) {
  const stack = [],
    args = [],
    n = b.length;
  let i = 0;
  while (i < n) {
    const c = b[i];
    if (WS[c]) {
      i++;
      continue;
    }
    if (c === 37) {
      while (i < n && b[i] !== 10 && b[i] !== 13) i++;
      continue;
    }
    if (c === 40) {
      // (string)
      let depth = 1;
      i++;
      while (i < n && depth) {
        if (b[i] === 92) i++;
        else if (b[i] === 40) depth++;
        else if (b[i] === 41) depth--;
        i++;
      }
      continue;
    }
    if (c === 47) {
      // /Name
      let s = "/";
      i++;
      while (i < n && !WS[b[i]] && !DELIM[b[i]]) {
        if (b[i] === 35 && i + 2 < n) {
          s += String.fromCharCode(parseInt(String.fromCharCode(b[i + 1], b[i + 2]), 16));
          i += 3;
        } else s += String.fromCharCode(b[i++]);
      }
      args.push(s);
      continue;
    }
    if (DELIM[c]) {
      i++;
      continue;
    }
    let s = "";
    while (i < n && !WS[b[i]] && !DELIM[b[i]]) s += String.fromCharCode(b[i++]);
    const num = Number(s);
    if (!Number.isNaN(num)) {
      args.push(num);
      if (args.length > 64) args.shift();
      continue;
    }
    if (s === "q") stack.push(ctm);
    else if (s === "Q") {
      if (stack.length) ctm = stack.pop();
    } else if (s === "cm") {
      const m = args.slice(-6);
      if (m.length === 6 && m.every((v) => typeof v === "number")) ctm = mul(m, ctm);
    } else if (s === "Do") {
      const name = args[args.length - 1];
      if (typeof name === "string") onDo(name.slice(1), ctm);
    } else if (s === "ID") {
      // inline picture data: jump to its EI
      i++;
      while (i < n && !(b[i] === 69 && b[i + 1] === 73 && WS[b[i - 1]] && (i + 2 >= n || WS[b[i + 2]]))) i++;
      i += 2;
    }
    args.length = 0;
  }
}

export const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];

function readContents(obj) {
  const parts = [];
  const add = (o) => {
    if (!o.isStream()) return;
    try {
      const s = o.readStream();
      parts.push(s.asUint8Array().slice());
      s.destroy();
    } catch {
      /* damaged stream: skip */
    }
  };
  if (obj.isArray()) for (let i = 0; i < obj.length; i++) add(obj.get(i));
  else add(obj);
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length + 1, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
    out[at++] = 10;
  }
  return out;
}

const nums = (o, n) => {
  const a = [];
  for (let i = 0; i < n; i++) a.push(o.get(i).asNumber());
  return a;
};

/** Map xref -> {xref, pages:Set, shown: largest size on a page in points, page: [w,h]} */
export function findImages(doc, onPage) {
  const found = new Map(),
    hasImages = new Map(),
    n = doc.countPages();

  const note = (xref, pageNo, size, box) => {
    let e = found.get(xref);
    if (!e) found.set(xref, (e = { xref, pages: new Set(), shown: 0, box }));
    e.pages.add(pageNo);
    if (size > e.shown) e.shown = size;
  };
  const xobjects = (res) => {
    // [name, object, isImage]
    const list = [],
      xo = res && res.isDictionary() ? res.get("XObject") : null;
    if (xo && xo.isDictionary())
      xo.forEach((o, name) => {
        if (!o.isIndirect() || !o.isStream()) return;
        const st = o.get("Subtype"),
          kind = st.isName() ? st.asName() : "";
        if (kind === "Image" || kind === "Form") list.push([String(name), o, kind === "Image"]);
      });
    return list;
  };
  const containsImage = (res, trail = new Set()) =>
    xobjects(res).some(([, o, isImg]) => {
      if (isImg) return true;
      const id = o.asIndirect();
      if (trail.has(id)) return false;
      if (!hasImages.has(id)) {
        trail.add(id);
        hasImages.set(id, containsImage(o.get("Resources"), trail));
      }
      return hasImages.get(id);
    });
  const walk = (content, res, ctm, pageNo, box, depth, trail) => {
    const map = new Map(xobjects(res).map(([name, o, isImg]) => [name, [o, isImg]]));
    runContent(content, ctm, (name, m) => {
      const hit = map.get(name);
      if (!hit) return;
      const [o, isImg] = hit,
        id = o.asIndirect();
      if (isImg) return note(id, pageNo, Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])), box);
      if (depth > 8 || trail.includes(id)) return;
      const own = o.get("Resources"),
        r = own.isDictionary() ? own : res;
      if (!containsImage(r)) return;
      const mx = o.get("Matrix");
      walk(readContents(o), r, mx.isArray() && mx.length === 6 ? mul(nums(mx, 6), m) : m, pageNo, box, depth + 1, [...trail, id]);
    });
  };
  const unseen = (res, pageNo, box, trail) => {
    // listed on the page but never drawn: assume page size
    for (const [, o, isImg] of xobjects(res)) {
      const id = o.asIndirect();
      if (isImg) {
        if (!found.has(id)) note(id, pageNo, 0, box);
      } else if (!trail.has(id)) {
        trail.add(id);
        unseen(o.get("Resources"), pageNo, box, trail);
      }
    }
  };
  const pageInfo = [];
  for (let p = 0; p < n; p++) {
    const page = doc.findPage(p),
      res = page.getInheritable("Resources"),
      mb = page.getInheritable("MediaBox");
    const b = mb.isArray() && mb.length === 4 ? nums(mb, 4) : [0, 0, 595, 842];
    const box = Math.max(Math.abs(b[2] - b[0]), Math.abs(b[3] - b[1])) || 842;
    pageInfo.push([res, box]);
    if (containsImage(res)) walk(readContents(page.get("Contents")), res, [1, 0, 0, 1, 0, 0], p, box, 0, []);
    onPage?.(p + 1, n);
  }
  pageInfo.forEach(([res, box], p) => unseen(res, p, box, new Set()));
  return found;
}
