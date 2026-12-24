"""Independent check of every output with PyMuPDF (not the code that made it)."""

import glob, io, json, os, re, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pymupdf
from PIL import Image


def grey(page, dpi=150):
    p = page.get_pixmap(dpi=dpi, colorspace="gray")
    return np.frombuffer(p.samples, np.uint8).reshape(p.h, p.stride)[:, : p.w].astype(float)


def check(r):
    name = r["name"]
    outs = [f"test/out/{name}/{f}" for f in r.get("files", [])]
    head = (r.get("headline") or [str(r.get("crash"))])[0]
    if (
        any("EXPECTED" in l or "NETWORK" in l or "PAGEERROR" in l for l in r.get("logs", []))
        or r.get("crash")
        or (head.startswith("Saved") and not outs)
    ):
        return f"{name:11} PROBLEM {head} {r.get('logs')}", False
    if not outs:
        return f"{name:11} no file saved   : {(r.get('headline') or [r.get('crash')])[0]}", True
    src = pymupdf.open(f"test/samples/{r['sample']}.pdf")
    osize = os.path.getsize(src.name)
    limit = r["target"] * 1e6
    probs, pages, worst, sizes, text_ok = [], 0, 99, [], True
    pick = set(np.linspace(0, len(src) - 1, min(len(src), 6)).astype(int))
    for f in outs:
        pymupdf.TOOLS.reset_mupdf_warnings()
        d = pymupdf.open(f)
        sizes.append(os.path.getsize(f))
        if d.is_repaired:
            probs.append("needed repair")
        for p in d:
            q = src[pages]
            if tuple(map(round, p.rect)) != tuple(map(round, q.rect)):
                probs.append(f"page {pages+1} shape")
            if p.get_text().split() != q.get_text().split():
                text_ok = False
            if [a.type for a in p.annots()] != [a.type for a in q.annots()]:
                probs.append("marks/notes lost")
            if len([l for l in p.get_links() if l.get("uri")]) != len([l for l in q.get_links() if l.get("uri")]):
                probs.append("web links lost")
            if pages in pick:
                a, b = grey(p), grey(q)
                mse = ((a - b) ** 2).mean()
                worst = min(worst, 99 if mse == 0 else 10 * np.log10(65025 / mse))
            pages += 1
        w = pymupdf.TOOLS.mupdf_warnings()
        if w:
            probs.append("warnings: " + w[:80])
    over = [s for s in sizes if s > limit]
    note = ""
    if over:
        note = " OVER TARGET" + (
            " (it said so)" if any("over your target" in o or "Still over" in o for o in r.get("options") or []) else ""
        )
    if over and "it said so" not in note:
        probs.append("over target")
    if len(outs) != 1:
        probs.append("more than one file")
    if pages != len(src):
        probs.append(f"pages {pages} != {len(src)}")
    if max(sizes) >= osize:
        probs.append("not smaller")
    if not text_ok:
        probs.append("text changed")
    floor = 18 if r.get("opt") == 2 else 28  # option 2 is meant to look blurry; checked by eye too
    if worst < floor:
        probs.append(f"looks different ({worst:.1f} dB)")
    s = f"{sizes[0]/1e6:.2f} MB" if len(sizes) == 1 else f"{len(sizes)} files, biggest {max(sizes)/1e6:.2f} MB"
    return (
        f"{name:11} {osize/1e6:6.2f} MB -> {s:28} pages {pages}/{len(src)}  likeness {worst:.0f} dB  {'OK' if not probs else 'PROBLEM ' + '; '.join(sorted(set(probs)))}{note}",
        not probs,
    )


if __name__ == "__main__":
    rs = [
        r
        for f in sorted(glob.glob("test/out/results*.json"))
        for r in [r for r in json.load(open(f)) if "word/" not in r["sample"]]
    ]
    with ProcessPoolExecutor(6) as ex:
        res = list(ex.map(check, rs))
    print("\n".join(l for l, _ in res))
    print("ALL GOOD" if all(ok for _, ok in res) else "SOME PROBLEMS")
    sys.exit(not all(ok for _, ok in res))
