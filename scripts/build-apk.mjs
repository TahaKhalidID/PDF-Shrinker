// Packs dist/pdf-shrinker.html into dist/PDF-Shrinker.apk and signs it. Run build-page.mjs and get-tools.mjs first.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const { JAVA_HOME, ANDROID_HOME } = process.env;
if (!JAVA_HOME || !ANDROID_HOME) throw new Error("Set JAVA_HOME (a JDK, version 21) and ANDROID_HOME (the Android SDK).");
const SDK = path.join(ANDROID_HOME, "platforms/android-35/android.jar");
if (!fs.existsSync(SDK)) throw new Error(`${SDK} is missing. Install "Android SDK Platform 35" first.`);

const TOOLS = "android/tools", OUT = "android/build", APK = "dist/PDF-Shrinker.apk";
const KEY = "android/signing/key.p12", PASSWORD = "android/signing/password.txt";

const run = (command, ...args) => {
  const text = execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
  if (text) console.log(text);
};
const java = (tool, ...args) => run(path.join(JAVA_HOME, `bin/${tool}.exe`), ...args);
const aapt2 = (...args) => run(`${TOOLS}/aapt2/aapt2.exe`, ...args);
const files = (dir) =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));

fs.rmSync(OUT, { recursive: true, force: true });
for (const dir of ["gen", "classes", "assets", "tools"]) fs.mkdirSync(`${OUT}/${dir}`, { recursive: true });
fs.copyFileSync("dist/pdf-shrinker.html", `${OUT}/assets/index.html`);

// resources and manifest
aapt2("compile", "--dir", "android/res", "-o", `${OUT}/res.zip`);
aapt2("link", "-I", SDK, "--manifest", "android/AndroidManifest.xml", "-A", `${OUT}/assets`, "--java", `${OUT}/gen`, "-o", `${OUT}/base.apk`, `${OUT}/res.zip`);

// Java code
java("javac", "--release", "11", "-nowarn", "-cp", SDK, "-d", `${OUT}/classes`, ...files("android/java"), ...files(`${OUT}/gen`));
java("java", "-cp", `${TOOLS}/r8/r8.jar`, "com.android.tools.r8.D8", "--release", "--min-api", "29", "--lib", SDK, "--output", OUT, ...files(`${OUT}/classes`));
java("jar", "--update", "--no-manifest", "--file", `${OUT}/base.apk`, "-C", OUT, "classes.dex");

// The signing key is made once. Keep it, or updates won't install over the old app.
if (!fs.existsSync(KEY)) {
  fs.mkdirSync("android/signing", { recursive: true });
  fs.writeFileSync(PASSWORD, crypto.randomBytes(18).toString("base64url"));
  java("keytool", "-genkeypair", "-keystore", KEY, "-storetype", "PKCS12", "-storepass:file", PASSWORD, "-alias", "app", "-keyalg", "RSA", "-keysize", "3072", "-validity", "18000", "-dname", "CN=PDF Shrinker");
}
java("javac", "-nowarn", "-cp", `${TOOLS}/apksig/apksig.jar`, "-d", `${OUT}/tools`, `${TOOLS}/Sign.java`);
java("java", "-cp", `${TOOLS}/apksig/apksig.jar;${OUT}/tools`, "Sign", `${OUT}/base.apk`, APK, KEY, fs.readFileSync(PASSWORD, "utf8").trim());

aapt2("dump", "badging", APK);
console.log(APK, (fs.statSync(APK).size / 1e6).toFixed(2), "MB");
