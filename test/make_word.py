"""Word test files. Pictures come from the generated sample PDFs, never from personal files.
word_parts/  pictures;  tricky.docx is hand-built (crops, groups, headers, see-through, rotated, odd formats)."""

import io, os, sys, zipfile, random
import numpy as np, pymupdf
from PIL import Image, ImageCms, ImageDraw

S = "test/samples/"
W = S + "word/"
P = W + "parts/"
os.makedirs(P, exist_ok=True)


def pics(pdf, n):
    d = pymupdf.open(S + pdf)
    out = []
    for page in d:
        for i in page.get_images(full=True):
            if len(out) < n:
                out.append(d.extract_image(i[0]))
    return out


def ui(w, h, seed, alpha=False):  # a computer-made screenshot
    r = random.Random(seed)
    im = Image.new("RGB", (w, h), (250, 250, 252))
    g = ImageDraw.Draw(im)
    g.rectangle((0, 0, w, 60), fill=(36, 82, 160))
    for y in range(80, h - 30, 26):
        g.text(
            (30 + 20 * r.randint(0, 4), y),
            " ".join(
                r.choice(["voltage", "result", "for (int i = 0; i < n; i++)", "Lab 10", "print(total)", "0x3F", "current"])
                for _ in range(9)
            ),
            fill=(r.randint(0, 90),) * 3,
            font_size=17,
        )
    for _ in range(9):
        x, y = r.randint(0, w - 200), r.randint(70, h - 90)
        g.rectangle((x, y, x + 180, y + 60), outline=(200, 40, 40), width=2)
    if alpha is not False:
        im.putalpha(alpha if isinstance(alpha, Image.Image) else 255)
    return im


def noisy(w, h, seed):  # a camera-like photo
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:h, 0:w].astype("f4")
    a = np.stack(
        [120 + 90 * np.sin(x / 170 + k) * np.cos(y / 210 - k) + 25 * np.sin(x / 9 + y / 13) for k in range(3)], -1
    ) + rng.normal(0, 7, (h, w, 3))
    return Image.fromarray(a.clip(0, 255).astype("u1"))


for i, d in enumerate(pics("scan_big.pdf", 6)):
    open(f"{P}scan{i}.jpg", "wb").write(d["image"])
noisy(4000, 3000, 1).save(P + "photo.jpg", quality=93)
for i in range(4):
    ui(1920, 1080, i).save(f"{P}shot{i}.png")
ui(1920, 1080, 9, True).save(P + "opaque.png")  # has a see-through channel that isn't used
m = Image.new("L", (1200, 800), 0)
ImageDraw.Draw(m).ellipse((50, 50, 1150, 750), fill=255)
ui(1200, 800, 11, m).save(P + "seethrough.png")
ex = Image.Exif()
ex[0x0112] = 6
ex[0x010F] = "SecretCamera"
srgb = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
noisy(3000, 2250, 2).save(P + "rotated.jpg", quality=92, exif=ex.tobytes(), icc_profile=srgb)
noisy(2400, 1800, 3).save(P + "bitmap.bmp")
noisy(2400, 1800, 4).save(P + "scan.tiff", compression="tiff_lzw")
noisy(2000, 1500, 5).convert("CMYK").save(P + "print.jpg", quality=92)
ui(1600, 900, 12).convert("P").save(P + "palette.png")
noisy(2600, 1900, 6).convert("L").save(P + "grey.png")
ui(900, 600, 13).convert("P").save(P + "anim.gif", save_all=True, append_images=[ui(900, 600, 14).convert("P")])
noisy(2600, 1900, 7).save(P + "photo.png", icc_profile=srgb)
Image.new("RGB", (120, 90), "red").save(P + "tiny.png")

# ------------------------------------------------------------------ hand-built file with the awkward cases ----
E = 914400
NS = (
    'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" '
    'xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"'
)
n = [0]


def pic(rid, w, h, crop="", tile=False):
    n[0] += 1
    fill = '<a:tile tx="0" ty="0" sx="100000" sy="100000"/>' if tile else "<a:stretch><a:fillRect/></a:stretch>"
    return (
        f'<pic:pic><pic:nvPicPr><pic:cNvPr id="{n[0]}" name="p{n[0]}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="{rid}"/>{crop}{fill}</pic:blipFill>'
        f'<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{int(w)}" cy="{int(h)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>'
    )


def inline(w, h, body, uri="http://schemas.openxmlformats.org/drawingml/2006/picture"):
    n[0] += 1
    return f'<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{int(w)}" cy="{int(h)}"/><wp:docPr id="{n[0]}" name="d{n[0]}"/><a:graphic><a:graphicData uri="{uri}">{body}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'


def one(rid, w, h, **k):
    return inline(w * E, h * E, pic(rid, w * E, h * E, **k))


def text(s):
    return f'<w:p><w:r><w:t xml:space="preserve">{s}</w:t></w:r></w:p>'


def rels(items):
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(
            f'<Relationship Id="{i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{t}" Target="{g}"{x}/>'
            for i, t, g, x in items
        )
        + "</Relationships>"
    )


media = {
    "image1.jpg": "photo.jpg",
    "image2.png": "shot0.png",
    "image3.png": "seethrough.png",
    "image4.png": "opaque.png",
    "image5.jpg": "rotated.jpg",
    "image6.bmp": "bitmap.bmp",
    "image7.tiff": "scan.tiff",
    "image8.jpg": "print.jpg",
    "image9.png": "palette.png",
    "image10.png": "grey.png",
    "image11.gif": "anim.gif",
    "image12.png": "photo.png",
    "image13.png": "tiny.png",
    "image14.png": "shot1.png",
    "image15.tmp": "shot2.png",
    "image16.png": "shot3.png",
    "image2.jpeg": "scan0.jpg",
    "image17.PNG": "scan1.jpg",
}
R = {m: f"rId{100 + k}" for k, m in enumerate(media)}
grp = inline(
    6 * E,
    3 * E,
    f'<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{6*E}" cy="{3*E}"/><a:chOff x="0" y="0"/><a:chExt cx="6000" cy="3000"/></a:xfrm></wpg:grpSpPr>{pic(R["image14.png"], 5333, 3000)}</wpg:wgp>',
    "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup",
)
body = "".join(
    [
        text("Heading: caf\u00e9 \u0627\u0631\u062f\u0648 &amp; symbols"),
        one(R["image1.jpg"], 6, 4.5),
        text("cropped to a quarter"),
        one(R["image2.png"], 4, 2.25, crop='<a:srcRect l="25000" t="25000" r="25000" b="25000"/>'),
        one(R["image3.png"], 6, 4),
        one(R["image4.png"], 6, 3.375),
        one(R["image5.jpg"], 3, 4),
        one(R["image6.bmp"], 6, 4.5),
        one(R["image7.tiff"], 6, 4.5),
        one(R["image8.jpg"], 6, 4.5),
        one(R["image9.png"], 6, 3.375),
        one(R["image10.png"], 6, 4.38),
        one(R["image11.gif"], 5, 3.33),
        one(R["image12.png"], 6, 4.38),
        one(R["image13.png"], 1, 0.75),
        grp,
        f'<w:p><w:r><w:pict><v:shape id="s1" style="width:432pt;height:243pt"><v:imagedata r:id="{R["image15.tmp"]}" o:title="x"/></v:shape></w:pict></w:r></w:p>',
        text("small, then the same picture bigger"),
        one(R["image16.png"], 1.6, 0.9),
        one(R["image16.png"], 6, 3.375),
        one(R["image2.jpeg"], 6, 8.5),
        one(R["image17.PNG"], 6, 8.5),
        text("The end."),
    ]
)
doc = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document {NS}><w:body>{body}<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>'
hdr = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr {NS}>{one("rId1", 1.6, .9)}</w:hdr>'
types = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + "".join(
        f'<Default Extension="{e}" ContentType="image/{t}"/>'
        for e, t in (
            ("jpg", "jpeg"),
            ("png", "png"),
            ("bmp", "bmp"),
            ("tiff", "tiff"),
            ("gif", "gif"),
            ("tmp", "png"),
            ("jpeg", "jpeg"),
        )
    )
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/media/image4.png" ContentType="image/png"/></Types>'
)


def tricky(name, extra=()):
    with zipfile.ZipFile(W + name, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", types)
        z.writestr("_rels/.rels", rels([("rId1", "officeDocument", "word/document.xml", "")]))
        z.writestr("word/document.xml", doc)
        z.writestr("word/header1.xml", hdr)
        z.writestr(
            "word/_rels/document.xml.rels",
            rels(
                [
                    ("rId1", "header", "header1.xml", ""),
                    ("rId2", "hyperlink", "https://example.com/image2.png", ' TargetMode="External"'),
                ]
                + [(R[m], "image", ("/word/" if m == "image14.png" else "") + "media/" + m, "") for m in media]
            ),
        )
        z.writestr("word/_rels/header1.xml.rels", rels([("rId1", "image", "media/image2.png", "")]))
        for m, f in media.items():
            z.write(P + f, "word/media/" + m)
        for a, b in extra:
            z.writestr(a, b)


tricky("tricky.docx")
tricky("signed.docx", [("_xmlsignatures/origin.sigs", "")])
r = random.Random(5)
words = "".join(text("".join(r.choice("abcdefghijklmnopqrstuvwxyz     ") for _ in range(400))) for _ in range(9000))
with zipfile.ZipFile(W + "textonly.docx", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr(
        "[Content_Types].xml",
        types.replace(
            '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/media/image4.png" ContentType="image/png"/>',
            "",
        ),
    )
    z.writestr("_rels/.rels", rels([("rId1", "officeDocument", "word/document.xml", "")]))
    z.writestr(
        "word/document.xml",
        f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document {NS}><w:body>{words}</w:body></w:document>',
    )
open(W + "damaged.docx", "wb").write(open(W + "tricky.docx", "rb").read()[:200000])
open(W + "notword.docx", "wb").write(b"hello" * 999)
print({f: round(os.path.getsize(W + f) / 1e6, 2) for f in sorted(os.listdir(W)) if os.path.isfile(W + f)})
print({f: round(os.path.getsize(P + f) / 1e6, 2) for f in sorted(os.listdir(P))})
