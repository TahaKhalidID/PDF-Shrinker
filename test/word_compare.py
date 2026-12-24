"""After word.ps1 check: compares Word's own rendering of the original and the shrunk file, page by page.  original.docx new.docx [...]"""

import io, sys, zipfile, pymupdf, numpy as np

sys.path.insert(0, "test")


def grey(p):
    x = p.get_pixmap(dpi=100, colorspace="gray")
    return np.frombuffer(x.samples, "u1").reshape(x.h, x.stride)[:, : x.w].astype("f4")


from PIL import Image


def look(z):  # colour profile and which way up, per picture, in file order
    out = []
    for n in z.namelist():
        if "/media/" in n:
            try:
                i = Image.open(io.BytesIO(z.read(n)))
                out.append((i.info.get("icc_profile"), i.getexif().get(0x112, 1), i.info.get("progressive", 0)))
            except Exception:
                out.append(None)
    return out


bad = 0
a = sys.argv[1:]
for o, n in zip(a[::2], a[1::2]):
    A, B = pymupdf.open(o + ".pdf"), pymupdf.open(n + ".pdf")
    zo, zn = zipfile.ZipFile(o), zipfile.ZipFile(n)
    db = [
        (
            round(float(10 * np.log10(65025 / max(1e-6, ((grey(p) - grey(q)) ** 2).mean()))), 0)
            if grey(p).shape == grey(q).shape
            else 0
        )
        for p, q in zip(A, B)
    ]
    same = [x for x in zo.namelist() if x.endswith((".xml", ".bin")) and x != "[Content_Types].xml"]
    text = all(p.get_text() == q.get_text() for p, q in zip(A, B))
    xml = all(zo.read(x) == zn.read(x) for x in same)
    secret = any(b"SecretCamera" in zn.read(x) for x in zn.namelist())
    looks = [n for n, (x, y) in enumerate(zip(look(zo), look(zn))) if x and y and x[:2] != y[:2]]
    ok = not looks and len(A) == len(B) and text and xml and min(db) >= (18 if "blurry" in n else 27)
    bad += not ok
    print(
        "OK  " if ok else "FAIL",
        n.split("word/")[-1],
        "| pages",
        len(A),
        len(B),
        "| text same",
        text,
        "| layout files identical",
        xml,
        "| worst page",
        min(db),
        "dB | colour/rotation kept",
        not looks,
        "| camera details gone",
        not secret,
        "" if ok else db,
    )
print("ALL GOOD" if not bad else f"{bad} BAD")
sys.exit(bool(bad))
