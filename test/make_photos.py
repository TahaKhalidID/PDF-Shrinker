"""Generated photos for the "PDF from photos" tests. No personal files. Each one shows its number, and has a red bar at its true top."""

import io, os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from concurrent.futures import ProcessPoolExecutor
import numpy as np
from PIL import Image, ImageDraw, ImageCms, ImageOps
from make_samples import scan, photo, font

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "samples", "photos")


def mark(im, n):
    d = ImageDraw.Draw(im)
    w, h = im.size
    d.rectangle((0, 0, w, h // 25), fill=(200, 30, 30))
    d.text((w * 0.7, h * 0.06), str(n), font=font(h // 7, "arial.ttf"), fill=(10, 90, 10))
    return im


def exif(turn=1, gps=False):
    e = Image.Exif()
    e[0x112] = turn
    e[0x10F] = "SecretCamera"
    if gps:
        e.get_ifd(0x8825).update({1: "N", 2: (51.0, 2.0, 3.0), 3: "W", 4: (114.0, 4.0, 5.0)})
    return e


UNDO = {
    1: None,
    2: Image.FLIP_LEFT_RIGHT,
    3: Image.ROTATE_180,
    4: Image.FLIP_TOP_BOTTOM,
    5: Image.TRANSPOSE,
    6: Image.ROTATE_90,
    7: Image.TRANSVERSE,
    8: Image.ROTATE_270,
}


def make(job):
    kind, n = job
    f = f"{OUT}/{kind}{n}"
    truth = None
    if kind == "turn":  # the same upright page, stored in each of the 8 ways a camera can store it
        up = mark(scan(500 + n, 1500, 2000), n)
        im = up.transpose(UNDO[n]) if UNDO[n] is not None else up
        im.save(f + ".jpg", quality=93, exif=exif(n, n == 6))
        truth = up
        back = ImageOps.exif_transpose(Image.open(f + ".jpg"))
        assert (
            back.size == up.size and np.abs(np.asarray(back.convert("L"), float) - np.asarray(up.convert("L"), float)).mean() < 4
        ), n
    elif kind == "page":
        truth = mark(scan(600 + n, 3456, 4608, noise=4), n)
        truth.save(f + ".jpg", quality=95, exif=exif(1, True))  # 16 MP, like a phone camera
    elif kind == "odd":
        if n == 1:
            truth = mark(photo(1, 2000, 1500), n)
            p3 = open("C:/Windows/System32/spool/drivers/color/sRGB Color Space Profile.icm", "rb").read()
            truth.save(f + ".jpg", quality=92, icc_profile=p3)
        if n == 2:
            truth = mark(scan(702, 1500, 2000), n).convert("L")
            truth.save(f + ".jpg", quality=92)
        if n == 3:  # see-through PNG: must come out on white
            a = mark(Image.new("RGB", (900, 1200), (255, 255, 255)), n)
            al = Image.new("L", a.size, 255)
            ImageDraw.Draw(al).ellipse((200, 500, 700, 1000), fill=0)
            a.putalpha(al)
            a.save(f + ".png")
            truth = Image.new("RGB", a.size, (255, 255, 255))
            truth.paste(a, mask=al)
        if n == 4:
            truth = mark(photo(4, 1600, 1200), n)
            truth.save(f + ".webp", quality=92)
        if n == 5:
            truth = mark(photo(5, 1600, 1200), n)
            truth.convert("CMYK").save(f + ".jpg", quality=92)
            truth = Image.open(f + ".jpg").convert("RGB")
        if n == 6:
            truth = mark(scan(706, 1500, 2000), n)
            b = io.BytesIO()
            truth.save(b, "JPEG", quality=92, progressive=True)
            open(f + ".jpg", "wb").write(b.getvalue() + b"\0\0\0\x18ftypmp42" + os.urandom(3_000_000))  # motion photo
        if n == 7:
            truth = Image.new("RGB", (1080, 9000), (250, 250, 250))
            d = ImageDraw.Draw(truth)
            mark(truth, n)
            for y in range(1800, 8900, 60):
                d.text((60, y), f"Chat line {y}: buffers, caches and page tables", font=font(34, "arial.ttf"), fill=(20, 20, 20))
            truth.save(f + ".png")
        if n == 8:
            truth = mark(photo(8, 8000, 6000), n)
            truth.save(f + ".jpg", quality=94)  # 48 MP
        if n == 9:
            open(f + ".jpg", "wb").write(b"\xff\xd8\xff\xe0 this is not a photo" * 40)
            return
    truth.convert("RGB").resize([max(1, round(v * min(1, 1000 / min(truth.size)))) for v in truth.size], Image.LANCZOS).save(
        f"{OUT}/truth/{kind}{n}.png"
    )


if __name__ == "__main__":
    os.makedirs(OUT + "/truth", exist_ok=True)
    with ProcessPoolExecutor(3) as ex:
        list(
            ex.map(
                make,
                [("odd", 8)]
                + [("page", n) for n in range(1, 13)]
                + [("turn", n) for n in range(1, 9)]
                + [("odd", n) for n in (1, 2, 3, 4, 5, 6, 7, 9)],
            )
        )
    print(
        sum(os.path.getsize(f"{OUT}/{f}") for f in os.listdir(OUT) if "." in f) // 1000000,
        "MB of photos",
        len(os.listdir(OUT)) - 1,
    )
