import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

const args =
  process.platform === "win32"
    ? ["--win", "--x64"]
    : [
        "--win",
        "portable",
        "--x64",
        "-c.win.signAndEditExecutable=false",
        "-c.compression=store",
      ];

const cliPath = path.join(rootDir, "node_modules", "electron-builder", "cli.js");
if (!fs.existsSync(cliPath)) {
  console.error("electron-builder is not installed. Run `npm install` first.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [cliPath, ...args], {
  cwd: rootDir,
  stdio: "inherit",
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const releaseDir = path.join(rootDir, "release");
const unpackedDir = path.join(releaseDir, "win-unpacked");
if (fs.existsSync(unpackedDir)) {
  const exeFiles = fs.readdirSync(releaseDir).filter((f) => f.endsWith(".exe"));
  if (exeFiles.length > 0) {
    fs.rmSync(unpackedDir, { recursive: true, force: true });
  }
}
