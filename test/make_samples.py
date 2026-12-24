"""Synthetic test PDFs. No personal files are used."""

import io, os, sys, random
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pymupdf
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "samples")
WORDS = (
    "process thread memory page table kernel scheduler mutex semaphore deadlock buffer cache "
    "the of and a to in is that it was for on are as with they be at one have this from"
).split()


def font(sz, name="segoepr.ttf"):
    for n in (name, "arial.ttf"):
        try:
            return ImageFont.truetype("C:/Windows/Fonts/" + n, sz)
        except OSError:
            pass


def lines(rng, n, k):
    return [" ".join(rng.choice(WORDS) for _ in range(k)) for _ in range(n)]


def scan(seed, w=2480, h=3508, noise=5.0, white=False):
    """A photographed page: uneven light, sensor noise, handwriting, slight tilt."""
    rng = random.Random(seed)
    g = np.random.default_rng(seed)
    im = Image.new("RGB", (w, h), (246, 243, 236))
    d = ImageDraw.Draw(im)
    f = font(h // 58)
    d.text((w * 0.08, h * 0.04), f"Page {seed % 1000 + 1}  Operating Systems", font=font(h // 40), fill=(20, 25, 60))
    for i, t in enumerate(lines(rng, 38, 9)):
        d.text((w * 0.08, h * (0.09 + i * 0.0235)), t, font=f, fill=(25, 35, 110))
    im = im.rotate(rng.uniform(-0.6, 0.6), Image.BICUBIC, fillcolor=(240, 238, 230)).filter(ImageFilter.GaussianBlur(0.8))
    a = np.asarray(im, np.float32)
    yy, xx = np.mgrid[0:h, 0:w]
    light = 1 - 0.18 * (((xx / w - 0.4) ** 2 + (yy / h - 0.45) ** 2))
    a = a * light[..., None] + g.normal(0, noise, a.shape).astype(np.float32)
    if white:
        a = np.where(a.mean(2, keepdims=True) > 205, 255, a)
    return Image.fromarray(a.clip(0, 255).astype(np.uint8))


def photo(seed, w, h):
    g = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    a = np.stack([128 + 90 * np.sin(xx / w * 9 + c) * np.cos(yy / h * 7 + c * 2) for c in range(3)], 2)
    tex = Image.fromarray(g.integers(0, 255, (h // 6, w // 6, 3), dtype=np.uint8)).resize((w, h), Image.BICUBIC)
    a += (np.asarray(tex, np.float32) - 128) * 0.25 + g.normal(0, 3, (h, w, 1)).astype(np.float32)
    return Image.fromarray(a.clip(0, 255).astype(np.uint8))


def shot(seed, w=1920, h=1080):
    im = Image.new("RGB", (w, h), (255, 255, 255))
    d = ImageDraw.Draw(im)
    rng = random.Random(seed)
    d.rectangle((0, 0, w, 60), fill=(32, 34, 40))
    d.rectangle((0, 60, 300, h), fill=(240, 242, 245))
    d.text((20, 15), "Program.cs - Visual Studio Code", font=font(24, "arial.ttf"), fill=(255, 255, 255))
    for i, t in enumerate(lines(rng, 32, 11)):
        d.text((330, 80 + i * 30), t, font=font(20, "consola.ttf"), fill=[(0, 0, 200), (160, 30, 30), (20, 20, 20)][i % 3])
    return im


def jpg(im, q, **k):
    b = io.BytesIO()
    im.save(b, "JPEG", quality=q, **k)
    return b.getvalue()


def png(im):
    b = io.BytesIO()
    im.save(b, "PNG")
    return b.getvalue()


def _scan(a):
    seed, w, h, q, noise, white, mode = a
    return jpg(scan(seed, w, h, noise, white).convert(mode), q)


def scans(ex, name, n, w, h, q, noise=5.0, white=False, mode="RGB"):
    doc = pymupdf.open()
    for data in ex.map(_scan, [(1000 * len(name) + i, w, h, q, noise, white, mode) for i in range(n)]):
        doc.new_page(width=595, height=842).insert_image(pymupdf.Rect(0, 0, 595, 842), stream=data)
    save(doc, name)


def text_doc(pages):
    doc = pymupdf.open()
    rng = random.Random(7)
    for p in range(pages):
        pg = doc.new_page(width=595, height=842)
        pg.insert_text((50, 60), f"Chapter {p + 1}", fontsize=20)
        for i, t in enumerate(lines(rng, 48, 13)):
            pg.insert_text((50, 95 + i * 15), t, fontsize=10)
    return doc


def save(doc, name, **k):
    p = f"{OUT}/{name}.pdf"
    doc.save(p, **k)
    print(f"{name:16} {doc.page_count:3} pages {os.path.getsize(p)/1e6:7.2f} MB")


def odd():
    """One tricky picture per page."""
    doc = pymupdf.open()
    R = pymupdf.Rect

    def pg(label):
        p = doc.new_page(width=595, height=842)
        p.insert_text((50, 40), label, fontsize=14)
        return p

    ex = Image.Exif()
    ex[0x0112] = 6
    pg("EXIF says rotate, PDF viewers ignore it").insert_image(
        R(50, 60, 350, 460), stream=jpg(scan(1, 1500, 2000), 92, exif=ex.tobytes())
    )
    pg("CMYK jpeg").insert_image(R(50, 60, 350, 460), stream=jpg(photo(2, 1500, 2000).convert("CMYK"), 92))
    im = photo(3, 1200, 1200).convert("RGBA")
    m = Image.new("L", im.size, 0)
    ImageDraw.Draw(m).ellipse((50, 50, 1150, 1150), fill=255)
    im.putalpha(m)
    pg("Transparent circle").insert_image(R(50, 60, 350, 360), stream=png(im))
    pg("1-bit fax page").insert_image(R(50, 60, 545, 760), stream=png(scan(4, 1654, 2339).convert("1", dither=0)))
    p = pg("Same picture used twice, small and large")
    x = p.insert_image(R(50, 60, 150, 200), stream=jpg(photo(5, 1500, 2000), 92))
    p.insert_image(R(200, 60, 500, 460), xref=x)
    inner = pymupdf.open()
    inner.new_page(width=300, height=400).insert_image(R(0, 0, 300, 400), stream=jpg(photo(6, 1500, 2000), 92))
    pg("Picture inside a form object, shown at half size").show_pdf_page(R(50, 60, 200, 260), inner, 0)
    p = pg("Rotated page")
    p.insert_image(R(50, 60, 350, 460), stream=jpg(photo(8, 1500, 2000), 92))
    p.set_rotation(90)
    save(doc, "odd")


def marked():
    """Scans with highlights, ink, notes, links and a table of contents; also locked against editing (opens freely)."""
    doc = pymupdf.open("%s/scan_app_white.pdf" % OUT)
    R = pymupdf.Rect
    for i, p in enumerate(doc):
        p.insert_text((60, 830), f"footer {i + 1}", fontsize=9)
        p.add_highlight_annot(R(60, 100, 300, 120))
        p.add_ink_annot([[(100, 200), (150, 260), (200, 210)]])
        p.add_freetext_annot(R(300, 40, 520, 60), f"my note {i + 1}")
        p.insert_link({"kind": pymupdf.LINK_GOTO, "from": R(400, 780, 560, 800), "page": (i + 7) % 14})
        p.insert_link({"kind": pymupdf.LINK_URI, "from": R(50, 780, 200, 800), "uri": "https://example.com"})
    doc.set_toc([[1, f"Part {i + 1}", i + 1] for i in range(14)])
    save(doc, "marked", encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="x", user_pw="", permissions=pymupdf.PDF_PERM_PRINT)


if __name__ == "__main__" and sys.argv[1:] == ["marked"]:
    marked()
elif __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    with ProcessPoolExecutor(3) as ex:
        scans(ex, "scan_assignment", 8, 2121, 3000, 65, 3.0)
        scans(ex, "scan_app_white", 14, 1200, 1697, 90, 6.0, True)
        scans(ex, "scan_grey", 6, 2480, 3508, 85, 4.0, False, "L")
        scans(ex, "scan_big", 40, 2480, 3508, 90, 5.0)
    save(text_doc(60), "text_tight", garbage=4, deflate=True, use_objstms=1)
    save(text_doc(400), "text_loose")
    t = text_doc(30)
    save(t, "locked", encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="1234", owner_pw="1234")
    d = pymupdf.open()
    p = d.new_page(width=595, height=842)
    p.insert_image(pymupdf.Rect(40, 60, 555, 350), stream=png(shot(1)))
    p.insert_image(pymupdf.Rect(40, 380, 555, 670), stream=jpg(shot(2), 95, subsampling=0))
    d.new_page(width=595, height=842).insert_image(pymupdf.Rect(100, 100, 400, 325), stream=jpg(photo(9, 8000, 6000), 90))
    save(d, "mixed_48mp")
    odd()
    open(f"{OUT}/broken.pdf", "wb").write(b"%PDF-1.7\nthis is not really a pdf" + bytes(3_000_000))
