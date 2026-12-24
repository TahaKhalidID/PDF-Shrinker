<img src="docs/icon.svg" alt="" width="72">

# PDF Shrinker

**Choose your own file size, and this Android app shrinks your PDF or Word file to fit under it.** It also turns photos into a PDF at the size you choose, and it works offline.

**[Download the app](https://github.com/TahaKhalidID/pdf-shrinker/releases/latest)** (APK, 5 MB, Android 10 or newer)

![The same page before and after: the file went from 10.62 MB to 1.95 MB and the handwriting looks the same](docs/before-after.png)

<table>
  <tr>
    <td><img src="docs/choose.png" alt="A 10.62 MB PDF is chosen, with 1.99 MB as the target" width="220"></td>
    <td><img src="docs/result.png" alt="The saved file: 10.62 MB became 1.95 MB" width="220"></td>
    <td><img src="docs/photos.png" alt="Photos at full width with arrows to change their order" width="220"></td>
    <td><img src="docs/choice.png" alt="Two choices: clear but over the target, or smaller but blurry" width="220"></td>
  </tr>
  <tr>
    <td align="center">Pick a file and a size</td>
    <td align="center">Share or open the result</td>
    <td align="center">Put photos in order</td>
    <td align="center">You choose if it would blur</td>
  </tr>
</table>

## Features

- **You set the size.** Tap 1, 1.99, 5 or 10 MB, or type your own. The app finds the best quality that fits.
- **PDF and Word.** Takes `.pdf`, `.docx`, `.docm`, `.dotx` and `.dotm`. In Word files only the pictures change.
- **Photos to PDF.** One photo per page, in your order. Location and camera details are removed.
- **Never blurry by surprise.** If a file can't stay clear at your size, you choose between clear and small.
- **Works from the Share menu.** Share a PDF or Word file to the app and it starts by itself, aiming for 1.99 MB.
- **Keeps the file name.** The new file goes to `Downloads/PDF Shrinker`, and the original is not touched.
- **Private.** The app has no internet permission. A file only leaves the phone when you share it.

## Results

Measured on a Samsung Galaxy A32 with generated test files and a target of 1.99 MB.

| File | Before | After | Time |
|---|---|---|---|
| PDF, 400 pages of text | 4.52 MB | 0.55 MB | 2 s |
| PDF, 2 pages with a 48 MP photo | 19.27 MB | 1.02 MB | 11 s |
| PDF, 8 scanned pages | 4.05 MB | 1.93 MB | 18 s |
| PDF, 40 scanned pages | 85.47 MB | 9.02 MB* | 65 s |
| Word report with pictures | 5.33 MB | 1.98 MB | 12 s |
| 4 photos to one PDF | 21.21 MB | 1.95 MB | 20 s |

\* Reaching 1.99 MB would have made it blurry, so this is the clear version.

## Install

1. On your phone, open the [latest release](https://github.com/TahaKhalidID/pdf-shrinker/releases/latest) and download `PDF-Shrinker.apk`.
2. Open the file. Android asks you to allow installs from your browser, because the app is not from the Play Store.
3. Tap **Install**.

New versions install over the old one.

**On a PC:** download `pdf-shrinker.html` from the same page and open it in Microsoft Edge. It is the same tool in one file, and it also works offline.

## Use

**Shrink a file**

1. Tap **Choose PDF or Word file**.
2. Pick a size and tap **Shrink file**.
3. Tap **Share** or **Open**.

**Make a PDF from photos**

1. Tap **Make a PDF from photos** and select them.
2. Type a name and pick a size.
3. Check the order. Move a photo with the arrows, or hold it and drag.
4. Tap **Make PDF**.

## How it works

The app first cleans up the file without touching the pictures. If that is not enough, it tries a few pictures at different settings, predicts the total size, and saves again until the file is just under your target.

Photos and scans stay clear down to 150 DPI and JPEG quality 60, screenshots down to 200 DPI and quality 85. The app only goes lower if you choose the blurry version.

## Limits

- Files that are nearly all text can't shrink much.
- Password-protected files, signed Word files and old `.doc` files are not supported.
- A signed PDF loses its signature, because the file is written again.
- See-through pictures stay as they are.
- Tested on one phone, a Galaxy A32 with Android 13. HEIC photos straight from an iPhone are not tested.

## Build

You need Windows, [Node.js](https://nodejs.org) 24, a JDK (version 21) and Android SDK Platform 35. Set `JAVA_HOME` and `ANDROID_HOME`, or write both in a file named `.env`.

```powershell
git clone https://github.com/TahaKhalidID/pdf-shrinker.git
cd pdf-shrinker
npm install
npm run tools
npm run apk
```

The app is then in `dist/PDF-Shrinker.apk`. The first build makes its own signing key in `android/signing`, so remove the downloaded app before you install yours.

| Folder | What is in it |
|---|---|
| `src` | The screens and the shrinking code |
| `android` | The Android side: files, sharing, photos |
| `scripts` | Build scripts |
| `test` | Test file generators and tests |

<details>
<summary>Run the tests</summary>

The tests need Microsoft Edge, Microsoft Word, and Python with `pymupdf`, `pillow` and `numpy`. All test files are generated.

```powershell
python test/make_samples.py
python test/make_samples.py marked
python test/make_photos.py
python test/make_word.py
pwsh test/word.ps1 -Do make
node test/run.mjs
node test/photos.mjs
node test/app.mjs
python test/verify.py
python test/verify_photos.py
```

To compare a shrunk Word file with its original in the real Word:

```powershell
pwsh test/word.ps1 -Do check -Files "test/samples/word/report.docx,test/out/w_docx/report.docx"
python test/word_compare.py test/samples/word/report.docx test/out/w_docx/report.docx
```

</details>

## Made with

- [MuPDF.js](https://github.com/ArtifexSoftware/mupdf.js) reads and writes the PDFs
- JavaScript for the screens and the shrinking, Java for the Android side
- [esbuild](https://esbuild.github.io), aapt2, D8 and apksig for the build, [Playwright](https://playwright.dev) for the tests

## Licence

Copyright (C) 2026 Taha Khalid. Released under the [GNU AGPL 3.0](LICENSE) or later, the same licence as MuPDF.
