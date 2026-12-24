// Screen logic. `PhoneApp` exists only inside the Android app; in a browser, normal downloads are used.
const $ = (id) => document.getElementById(id),
  MB = 1e6;
const app = window.PhoneApp || null;
const mb = (n) => (n / MB < 0.1 ? `${Math.max(1, Math.round(n / 1000))} KB` : `${(n / MB).toFixed(2)} MB`);
// Word's four file types share one format inside. The name always keeps its own ending.
const WORD = {
  docx: "vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "vnd.ms-word.document.macroEnabled.12",
  dotx: "vnd.openxmlformats-officedocument.wordprocessingml.template",
  dotm: "vnd.ms-word.template.macroEnabled.12",
};
const ending = (name) => (/\.(pdf|do[ct][xm])$/i.exec(name) || [])[1]?.toLowerCase();
const isWord = (name) => ending(name) in WORD;
const mime = (name) => `application/${WORD[ending(name)] || "pdf"}`;
let picked = null,
  worker = null,
  wasm = null; // picked: {name, size, read()} or, for photos, {name, size, photos}
let shots = [],
  loading = null; // chosen photos in page order: {file, tile, img, url (preview), from (where Android has it)}

const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const show = (id) => {
  for (const s of ["setup", "work", "result"]) $(s).hidden = s !== id;
  window.scrollTo(0, 0);
};

// ------------------------------------------------------------- choosing ----
function setPicked(p) {
  dropPhotos();
  picked = p;
  $("chosen").hidden = false;
  $("fname").textContent = p.name;
  $("fsize").textContent = mb(p.size);
  refresh();
  show("setup");
}
$("pick").onclick = () => {
  $("file").value = "";
  $("file").click();
};
$("file").onchange = () => {
  const f = $("file").files[0];
  if (f) setPicked({ name: f.name || "document.pdf", size: f.size, read: () => f.arrayBuffer() });
};
// a PDF sent here by another app. Shared (for example from CamScanner): starts at once, always at the default size.
window.receivePdf = (name, size, url, start) => {
  stop();
  setPicked({
    name,
    size,
    read: async () => {
      const r = await fetch(url);
      if (!r.ok) throw new Error("unreadable");
      return r.arrayBuffer();
    },
  });
  if (start) {
    $("mb").value = "1.99";
    refresh();
    $("go").click();
  }
};

// -------------------------------------------------------------- photos ----
const plural = (n) => `${n} photo${n === 1 ? "" : "s"}`;
$("pickPhotos").onclick = () => {
  $("photos").value = "";
  $("photos").click();
};
$("photos").onchange = () => addPhotos([...$("photos").files]);
$("pdfname").oninput = () => {
  const e = $("pdfname"),
    v = e.value.replace(/[\\/:*?"<>|\x00-\x1f]/g, "");
  if (v !== e.value) e.value = v;
}; // characters Android doesn't allow in a name
const today = () => {
  const d = new Date(),
    two = (n) => String(n).padStart(2, "0");
  return `Photos ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
const pdfName = () =>
  `${
    $("pdfname")
      .value.trim()
      .replace(/\.pdf$/i, "")
      .replace(/^\.+/, "")
      .trim() || today()
  }.pdf`;

function dropPhotos() {
  for (const s of shots) if (s.url) URL.revokeObjectURL(s.url);
  shots = [];
  loading = null;
  $("order").replaceChildren();
}

/** A small preview. Fails for a kind of photo this browser can't open. */
async function preview(file) {
  const b = await createImageBitmap(file, { resizeWidth: 1080, resizeQuality: "medium" }),
    c = new OffscreenCanvas(b.width, b.height),
    x = c.getContext("2d");
  x.fillStyle = "#fff";
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(b, 0, 0);
  b.close();
  return URL.createObjectURL(await c.convertToBlob({ type: "image/jpeg", quality: 0.8 }));
}
/** Android has small previews of all photos ready, and can open kinds the page can't (iPhone-style HEIC). from = "which choice/place in it". */
async function fromAndroid(what, from) {
  const r = app && (await fetch(`/${what}/${from}`));
  if (!r?.ok) throw new Error("not available");
  return r.blob();
}
async function load(s) {
  const start = String.fromCharCode(...new Uint8Array(await s.file.slice(0, 12).arrayBuffer())); // what it really is: names and labels can be wrong
  if (app && !/^(\xff\xd8\xff|\x89PNG|RIFF[^]{4}WEBP|GIF8|BM|[^]{4}ftypavi[fs])/.test(start))
    s.file = await fromAndroid("photo", s.from);
  try {
    s.url = URL.createObjectURL(await fromAndroid("thumb", s.from));
    s.small = true;
  } catch {
    try {
      s.url = await preview(s.file);
    } catch {
      s.file = await fromAndroid("photo", s.from);
      s.url = await preview(s.file);
    }
  }
  s.img.src = s.url;
  await s.img.decode();
  s.img.style.aspectRatio = `${s.img.naturalWidth}/${s.img.naturalHeight}`;
}

// The ready-made previews are too coarse to read. Photos near the screen get a sharp version, one at a time, and lose it again when they are far away.
let sharpening = false;
const watch = new IntersectionObserver(
  (list) => {
    for (const e of list) {
      const s = shots.find((x) => x.tile === e.target);
      if (!s) continue;
      s.near = e.isIntersecting;
      if (!s.near && s.sharp) {
        s.img.src = s.url;
        s.sharp = false;
      }
    }
    sharpen();
  },
  { rootMargin: "150% 0px" },
);
async function sharpen() {
  if (sharpening) return;
  sharpening = true;
  const away = (s) => {
    const r = s.tile.getBoundingClientRect();
    return Math.abs((r.top + r.bottom - innerHeight) / 2);
  };
  while (!drag?.on && !loading) {
    // the quick previews go first
    const s = shots.filter((x) => x.near && x.small && !x.sharp).sort((a, b) => away(a) - away(b))[0];
    if (!s) break;
    const pic = new Image();
    pic.src = `/view/${s.from}`;
    try {
      await pic.decode();
      if (s.near) {
        s.img.src = pic.src;
        s.sharp = true;
      }
    } catch {
      s.small = false;
    } // keep the preview
  }
  sharpening = false;
}

async function addPhotos(files) {
  if (!files.length || loading) return;
  if (!shots.length) {
    $("pdfname").value = today();
    picked = null;
  }
  const round = app?.round?.(),
    fresh = files.map((file, i) => ({
      file,
      from: `${round}/${i}`,
      tile: el("li"),
      img: el("img", "pic"),
      no: el("span", "no"),
    }));
  for (const s of fresh) {
    const act = (text, label, fn) => {
        const b = button(text, fn);
        b.setAttribute("aria-label", label);
        return b;
      },
      bar = el("div", "tools"),
      x = act("\u2715", "Remove this photo", () => remove(s));
    s.up = act("\u25B2", "Move up", () => move(s, -1));
    s.down = act("\u25BC", "Move down", () => move(s, 1));
    x.className = "x";
    s.img.alt = "";
    s.img.draggable = false;
    s.img.decoding = "sync";
    bar.append(s.no, el("span", "of dim"), s.up, s.down, x);
    s.tile.append(bar, s.img);
    $("order").append(s.tile);
  }
  shots.push(...fresh);
  const mine = (loading = {});
  app?.working?.(true);
  let bad = 0;
  for (const [i, s] of fresh.entries()) {
    if (loading !== mine) return; // something else was opened meanwhile
    if (!shots.includes(s)) continue; // removed while loading
    refresh();
    $("fsize").textContent = `Loading photo ${i + 1} of ${fresh.length}...`;
    try {
      await load(s);
      watch.observe(s.tile);
    } catch {
      bad++;
      shots = shots.filter((x) => x !== s);
      s.tile.remove();
    }
  }
  if (loading !== mine) return;
  loading = null;
  app?.working?.(false);
  if (!shots.length) picked = null;
  refresh();
  sharpen();
  if (bad) {
    $("chosen").hidden = false;
    if (!shots.length) {
      $("fname").textContent = "";
      $("fsize").textContent = "";
    }
    $("fsize").textContent += ` ${plural(bad)} couldn't be opened and ${bad === 1 ? "was" : "were"} left out.`;
    $("fsize").className = "bad";
  }
}
function remove(s) {
  if (s.url) URL.revokeObjectURL(s.url);
  shots = shots.filter((x) => x !== s);
  s.tile.remove();
  if (!shots.length && !loading) picked = null;
  refresh();
}
function move(s, by) {
  const i = shots.indexOf(s),
    other = shots[i + by];
  if (!other) return;
  const top = () => s.tile.getBoundingClientRect().top,
    before = top();
  shots[i + by] = s;
  shots[i] = other;
  if (by < 0) other.tile.before(s.tile);
  else other.tile.after(s.tile);
  refresh();
  window.scrollBy(0, top() - before); // the photo and its arrows stay under the finger, ready for another tap
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    s.tile.animate([{ transform: `translateY(${-70 * by}px)` }, { transform: "none" }], { duration: 220, easing: "ease-out" });
}

// The keyboard makes the window shorter. Going by "a box is selected" is not enough: Back closes the keyboard but leaves the box selected.
const tallest = {};
function keyboard() {
  const w = innerWidth;
  tallest[w] = Math.max(tallest[w] || 0, innerHeight);
  document.body.classList.toggle("typing", document.activeElement?.tagName === "INPUT" && innerHeight < tallest[w] * 0.8);
}
addEventListener("resize", keyboard);
keyboard();

// hold a photo, then drag it to its place
let drag = null;
const drop = () => {
  if (!drag) return;
  const { tile, on, timer, frame } = drag,
    list = $("order");
  drag = null;
  clearTimeout(timer);
  cancelAnimationFrame(frame);
  if (!on) return;
  tile.classList.remove("lift");
  list.classList.remove("moving");
  list.style.marginTop = "";
  const at = [...list.children];
  shots.sort((a, b) => at.indexOf(a.tile) - at.indexOf(b.tile));
  refresh();
  tile.scrollIntoView({ block: "start" });
  sharpen();
};
function lift() {
  const { tile } = drag,
    list = $("order"),
    off = () => {
      const r = tile.getBoundingClientRect();
      return (r.top + r.bottom) / 2 - drag.y;
    };
  drag.on = true;
  drag.from = drag.y;
  tile.classList.add("lift");
  list.classList.add("moving");
  window.scrollBy(0, off());
  const rest = off();
  if (rest < 0) list.style.marginTop = `${12 - rest}px`; // the photo must be under the finger, or it would jump
  navigator.vibrate?.(15);
  follow();
}
function follow() {
  // keeps going while the finger rests near the top or bottom edge, so the screen scrolls along
  if (!drag?.on) return;
  if (!drag.moved) {
    drag.frame = requestAnimationFrame(follow);
    return;
  } // held still: nothing moves yet
  const list = [...$("order").children],
    box = (t) => t.getBoundingClientRect(),
    floor = $("goBox").getBoundingClientRect().top;
  const speed = drag.y < 90 && box(list[0]).top < 10 ? -9 : drag.y > floor - 70 && box(list.at(-1)).bottom > floor - 10 ? 9 : 0;
  if (speed) window.scrollBy(0, speed); // never past the ends
  const over =
    drag.y < box(list[0]).top
      ? list[0]
      : drag.y >= box(list.at(-1)).bottom
        ? list.at(-1)
        : list.find((t) => drag.y >= box(t).top && drag.y < box(t).bottom);
  if (over && over !== drag.tile) {
    if (list.indexOf(over) < list.indexOf(drag.tile)) over.before(drag.tile);
    else over.after(drag.tile);
    [...$("order").children].forEach((t, i) => {
      t.querySelector(".no").textContent = i + 1;
    });
  }
  drag.frame = requestAnimationFrame(follow);
}
$("order").addEventListener(
  "touchstart",
  (e) => {
    drop();
    const tile = e.target.closest("li"),
      t = e.touches[0];
    if (!tile || e.target.closest("button") || e.touches.length > 1) return;
    drag = { tile, x: t.clientX, y: t.clientY };
    drag.timer = setTimeout(lift, 300);
  },
  { passive: true },
);
$("order").addEventListener(
  "touchmove",
  (e) => {
    if (!drag) return;
    const t = e.touches[0];
    if (!drag.on) {
      if (Math.hypot(t.clientX - drag.x, t.clientY - drag.y) > 10) drop();
      return;
    } // just scrolling
    e.preventDefault();
    drag.x = t.clientX;
    drag.y = t.clientY;
    if (Math.abs(drag.y - drag.from) > 10) drag.moved = true;
  },
  { passive: false },
);
for (const n of ["touchend", "touchcancel"]) $("order").addEventListener(n, drop);
$("order").addEventListener("contextmenu", (e) => e.preventDefault());

const target = () => {
  const v = Number($("mb").value.toLowerCase().replace("mb", "").replace(",", ".").trim() || "1.99");
  return v > 0 && Number.isFinite(v) ? v : null;
};
for (const v of ["1", "1.99", "5", "10"]) {
  const b = el("button", "", v);
  b.onclick = () => {
    $("mb").value = v;
    refresh();
  };
  $("chips").append(b);
}
function refresh() {
  const t = target();
  for (const b of $("chips").children) b.setAttribute("aria-pressed", String(Number(b.textContent) === t));
  $("mbnote").textContent = t ? "The default, 1.99, keeps it just under 2 MB." : "Type a number like 1.5";
  $("mbnote").className = t ? "dim" : "bad";
  const n = shots.length,
    photos = n > 0,
    chosen = photos || !!picked;
  document.body.classList.toggle("photos", photos);
  for (const id of ["nameBox", "orderBox"]) $(id).hidden = !photos;
  $("chosen").hidden = !chosen;
  $("sizeNo").textContent = photos ? "3" : "2";
  if (photos) {
    $("fname").textContent = plural(n);
    $("fsize").className = "dim";
    $("fsize").textContent = mb(shots.reduce((a, s) => a + s.file.size, 0));
  }
  shots.forEach((s, i) => {
    s.no.textContent = i + 1;
    s.no.nextSibling.textContent = `of ${n}`;
    s.up.disabled = i === 0;
    s.down.disabled = i === n - 1;
  });
  $("pick").textContent = photos ? "Choose a file instead" : picked ? "Choose a different file" : "Choose PDF or Word file";
  $("pickPhotos").textContent = photos ? "Add more photos" : picked ? "Use photos instead" : "Make a PDF from photos";
  $("go").textContent = photos ? "Make PDF" : "Shrink file";
  $("go").disabled = !chosen || !t || loading;
  $("pick").disabled = $("pickPhotos").disabled = loading;
  $("pick").className = chosen ? "" : "main"; // always one obvious next button
}
$("mb").oninput = refresh;
refresh();

// -------------------------------------------------------------- working ----
async function unpackWasm() {
  if (!wasm) {
    const raw = Uint8Array.from(atob($("wasm").textContent.trim()), (c) => c.charCodeAt(0));
    wasm = await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
    $("wasm").textContent = "";
  }
  return wasm;
}
function stop() {
  worker?.terminate();
  worker = null;
  app?.working?.(false);
}
$("cancel").onclick = () => {
  stop();
  show("setup");
};

$("go").onclick = async () => {
  const limit = Math.trunc(target() * MB);
  document.activeElement?.blur();
  if (shots.length)
    picked = { name: pdfName(), size: shots.reduce((a, s) => a + s.file.size, 0), photos: shots.map((s) => s.file) };
  const { photos } = picked;
  $("wname").textContent = picked.name;
  $("wgoal").textContent = `Making it smaller than ${target()} MB`;
  setProgress(photos ? "Opening the photos" : "Opening the file", 0);
  show("work");
  stop();
  app?.working?.(true);
  try {
    const url = URL.createObjectURL(new Blob([$("worker").textContent], { type: "text/javascript" }));
    const w = (worker = new Worker(url));
    w.onerror = () => {
      if (worker === w)
        problem(
          'This phone\'s browser part is too old. Update "Android System WebView" and "Chrome" in the Play Store, then try again.',
        );
    };
    w.onmessage = (e) => {
      if (worker === w) onMessage(e.data);
    };
    const bytes = photos ? null : new Uint8Array(await picked.read());
    const code = await unpackWasm();
    if (worker !== w) return; // cancelled while loading
    w.postMessage(
      { type: "start", bytes, photos, limit, word: isWord(picked.name), wasm: code, helper: $("helper").textContent },
      bytes ? [bytes.buffer] : [],
    );
  } catch {
    problem("Couldn't open that file. Choose it again.");
  }
};
function setProgress(text, part) {
  $("wtext").textContent = `${text}...`;
  if (part != null) $("wbar").style.width = `${Math.round(part * 100)}%`;
}

function onMessage(m) {
  if (m.type === "progress") return setProgress(m.text, m.part);
  if (m.type === "options") return showOptions(m);
  stop();
  if (m.type === "error") {
    console.warn(m.detail);
    return problem(m.text);
  }
  if (m.type === "already")
    return message(
      "good",
      "Already small enough",
      `This file is ${mb(picked.size)}, which is under your ${target()} MB target. Nothing was changed.`,
    );
  if (m.type === "impossible")
    return message(
      "warn",
      "This file can't be made smaller",
      (m.other
        ? notPictures(m)
        : m.textOnly
          ? "It is almost all text, and it is already packed tightly. "
          : "Its pictures are already as small as they can go. ") + "No new file was saved.",
    );
  if (m.type === "done") return done(m);
}

// -------------------------------------------------------------- results ----
function panel(...kids) {
  const s = el("section", "stack");
  s.append(...kids);
  $("result").replaceChildren(s);
  show("result");
  return s;
}
function button(text, fn, main) {
  const b = el("button", main ? "main" : "", text);
  b.onclick = fn;
  return b;
}
const again = () =>
  button(picked?.photos ? "Start again" : "Shrink another file", () => {
    dropPhotos();
    picked = null;
    refresh();
    show("setup");
  });
const back = () =>
  button("Change the target size", () => {
    stop();
    show("setup");
  });
function message(cls, title, text) {
  panel(el("h2", cls, title), el("p", "", text), back(), again());
}
const problem = (text) => {
  stop();
  const s = panel(el("h2", "bad", picked.photos ? "Couldn't make the PDF" : "Couldn't shrink this file"), el("p", "", text));
  if (picked.photos) s.append(button("Back to the photos", () => show("setup")));
  s.append(again());
};

const notPictures = (m) =>
  `${mb(m.other)} of this file can't be shrunk safely (such as text, embedded files, video, or see-through pictures). `;

/** It can't be both small enough and clear, so the person chooses. Always one file. */
function showOptions(m) {
  app?.working?.(false);
  const s = panel(
    el("h2", "", m.textOnly ? "This won't get under your target" : "This would be blurry"),
    el(
      "p",
      "",
      m.other
        ? notPictures(m)
        : m.textOnly
          ? `It is almost all text, so it can't get below ${target()} MB.`
          : `Getting this under ${target()} MB would blur the ${picked.photos ? "photos" : "pictures"}.`,
    ),
  );
  const meta = {
    3: m.textOnly ? ["warn", "Smaller, but still over your target"] : ["bad", "Smaller, but blurry"],
    4: ["good", "Still clear, but over your target"],
  };
  for (const o of m.options) {
    const [cls, title] = meta[o.id],
      b = el("button", "opt");
    b.append(el("b", cls, title), el("span", "files", `${o.about ? "about " : ""}${mb(o.size)}`));
    if (o.id === 3 && !o.fits && !m.textOnly)
      b.append(el("span", "bad", "Still over your target. This is the smallest possible."));
    for (const q of o.quality || []) b.append(el("span", "dim", q));
    b.onclick = () => {
      setProgress("Making the file", 0.05);
      show("work");
      app?.working?.(true);
      worker.postMessage({ type: "choose", id: o.id });
    };
    s.append(b);
  }
  s.append(back());
}

function toBase64(u8) {
  let s = "";
  for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode.apply(null, u8.subarray(i, i + 32768));
  return btoa(s);
}
/** Saves the new file. Returns what's needed to open or share it later. */
function save(bytes, name, replace) {
  if (!app) {
    const file = new File([bytes], name, { type: mime(name) }),
      url = URL.createObjectURL(file),
      a = el("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    return { name, size: bytes.length, file, url };
  }
  const STEP = 3 * 256 * 1024;
  try {
    // it goes to a private temporary file first, so a full phone never costs you the old file
    const id = app.saveStart(name);
    if (!id) throw new Error("save");
    for (let k = 0; k < bytes.length; k += STEP)
      if (!app.saveChunk(id, toBase64(bytes.subarray(k, k + STEP)))) throw new Error("save");
    if (replace) app.removeEarlier(picked.name, name);
    const r = JSON.parse(app.saveEnd(id, picked.name));
    if (!r.uri || r.size !== bytes.length) throw new Error("save");
    return r;
  } catch (e) {
    app.saveCancel();
    throw e;
  }
}

function done(m) {
  // the new file keeps the exact name of the original: uploads can be strict about names
  const name = ending(picked.name) ? picked.name : `${picked.name}.${m.word ? "docx" : "pdf"}`;
  // everything made from this one before, including parts of a split that older versions of this app could make
  const old = app ? JSON.parse(app.earlier(picked.name, name)) : [];
  if (!old.length) return finish(m, name, false);
  const several = old.length > 1,
    what = picked.photos ? "file" : "shrunk file";
  const s = panel(
    el(
      "h2",
      "",
      several
        ? `You already have ${old.length} ${what}s for this one`
        : picked.photos
          ? "You already have a file with this name"
          : "You already have a shrunk file for this one",
    ),
    ...old.map((n) => el("p", "name", n)),
  );
  s.append(
    button(several ? "Replace the old files" : "Replace the old one", () => finish(m, name, true), true),
    button(several ? "Keep them all" : "Keep both", () => finish(m, name, false)),
    el(
      "p",
      "dim",
      `Replacing removes the ${several ? "files" : "file"} above and keeps the exact name. Keeping adds a number like (1) if the name is taken.`,
    ),
  );
}

function finish(m, name, replace) {
  let f;
  try {
    f = save(m.bytes, name, replace);
  } catch {
    return problem("Couldn't save the new file. Check that the phone has free space, then try again.");
  }
  const s = panel(
    el("h2", "good", "Saved in Downloads"),
    el("p", "big", `${picked.photos ? plural(picked.photos.length) : mb(picked.size)} \u2192 ${mb(f.size)}`),
    el("p", "", m.headline),
  );
  if (app) s.append(el("p", "dim", "Folder: Downloads > PDF Shrinker"));
  if (f.name !== name) s.append(el("p", "warn", "Android changed the name because it was already taken. Check it below."));
  if (m.quality)
    for (const [k, list] of [
      ["Before", m.quality.before],
      ["Now", m.quality.after],
    ])
      for (const q of list) s.append(el("p", "dim", `${k}: ${q}`));
  if (m.skipped) s.append(el("p", "dim", `${m.skipped} picture(s) in an unusual format were left as they were.`));
  s.append(el("p", "name", f.name));
  if (app || navigator.canShare?.({ files: [f.file] }))
    s.append(button("Share", () => (app ? app.share(f.uri) : navigator.share({ files: [f.file] }).catch(() => {})), true));
  s.append(
    button("Open", () => (app ? app.open(f.uri) : window.open(f.url, "_blank"))),
    back(),
    again(),
  );
}
// Android's Back button: true = handled here, false = leave the app
window.goBack = () => {
  if (!$("setup").hidden) return false;
  if (!$("work").hidden) {
    $("wtext").textContent = "Still working. Tap Cancel to stop.";
    return true;
  }
  stop();
  show("setup");
  return true;
};
app?.ready?.();
