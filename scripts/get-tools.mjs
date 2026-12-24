// Fetches Google's three Android build tools into android/tools/ and checks that they are the expected files.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAVEN = "https://dl.google.com/dl/android/maven2/com/android/tools";
const TOOLS = [
  ["aapt2", "build/aapt2/8.13.2-14304508/aapt2-8.13.2-14304508-windows.jar", "a9bf2d9b711ae31417f2fe2c01c58413f0d46dee"],
  ["r8", "r8/8.13.25/r8-8.13.25.jar", "bd7564f5058d382e9c488ed7d3140c13a2c50e86"],
  ["apksig", "build/apksig/8.13.2/apksig-8.13.2.jar", "f005788487574c7d6ba23dea63bf8cb3a4f164a6"],
];
if (!process.env.JAVA_HOME) throw new Error("Set JAVA_HOME to a JDK (version 21).");

for (const [name, url, sha1] of TOOLS) {
  const file = `android/tools/${name}/${name}.jar`;
  if (!fs.existsSync(file)) {
    const answer = await fetch(`${MAVEN}/${url}`);
    if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await answer.arrayBuffer()));
  }
  if (crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex") !== sha1)
    throw new Error(`${file} is not the expected file. Delete it and try again.`);
  console.log(file, "ok");
}
// aapt2 is a normal program packed in a jar
execFileSync(path.join(process.env.JAVA_HOME, "bin/jar.exe"), ["--extract", "--file", "aapt2.jar", "aapt2.exe"], {
  cwd: "android/tools/aapt2",
});
