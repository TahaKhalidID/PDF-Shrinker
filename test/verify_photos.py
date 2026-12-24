"""Independent check of the PDFs made from photos: right photo on each page, right way up, right shape, nothing private left."""

import glob, io, json, os, re, sys
import numpy as np, pymupdf
from PIL import Image

T = "test/samples/photos/truth/"


def grey(im, size):
    return np.asarray(im.convert("L").resize(size, Image.LANCZOS), float)


def like(a, b):
    return 10 * np.log10(65025 / max(1e-3, ((a - b) ** 2).mean()))


allbad = 0
for j in sorted(glob.glob(sys.argv[1] if len(sys.argv) > 1 else "test/out/photos/*.json")):
    r = json.load(open(j))
    f = j[:-5] + ".pdf"
    d = pymupdf.open(f)
    size = os.path.getsize(f)
    raw = open(f, "rb").read()
    probs = []
    worst = 99
    info = set()
    if len(d) != len(r["names"]):
        probs.append(f"{len(d)} pages for {len(r['names'])} photos")
    truth = {n: Image.open(f"{T}{n}.png") for n in set(r["names"])}
    for p, n in zip(d, r["names"]):
        t = truth[n]
        ratio = p.rect.width / p.rect.height
        if abs(ratio / (t.width / t.height) - 1) > 0.01:
            probs.append(f"{n}: wrong shape {ratio:.2f}")
        if max(p.rect.width, p.rect.height) > 842.5 and max(t.size) / min(t.size) < 2.5:
            probs.append(f"{n}: page bigger than A4")
        px = p.get_pixmap(dpi=110)
        im = Image.frombytes("RGB", (px.width, px.height), px.samples)
        s = (150, 150)
        score = {m: like(grey(im, s), grey(q, s)) for m, q in truth.items()}
        best = max(score, key=score.get)
        if best != n:
            probs.append(f"page {p.number + 1} looks like {best}, not {n}")
        if score[n] < 24:
            probs.append(f"{n}: only {score[n]:.0f} dB")
        worst = min(worst, score[n])
        c = np.abs(np.asarray(im.resize(s), float).mean((0, 1)) - np.asarray(t.resize(s), float).mean((0, 1))).max()
        if c > 4:
            probs.append(f"{n}: colour off by {c:.0f}")
        for i in p.get_images():
            info.add((d.extract_image(i[0])["ext"], i[5]))
    if re.search(rb"SecretCamera|ftypmp42", raw) or any(
        re.search(rb"Exif\0|SecretCamera|ftypmp42", d.xref_stream_raw(i[0]) or b"") for p in d for i in p.get_images()
    ):
        probs.append("camera details or hidden video left inside")
    if size > r["mb"] * 1e6 and not r["over"]:
        probs.append("over the target")
    if d.is_repaired:
        probs.append("needed repair")
    allbad += bool(probs)
    print(
        "OK  " if not probs else "FAIL",
        f"{r['name']:13} {len(d)} pages  {size / 1e6:.2f} MB (target {r['mb']})  worst page {worst:.0f} dB  {sorted(info)}",
        "; ".join(probs),
    )
print("ALL GOOD" if not allbad else f"{allbad} BAD")
sys.exit(bool(allbad))
