import { build } from "esbuild";
import { Jimp } from "jimp";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "..");

function buildIcoFromPngBuffers(entries) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  let offset = headerSize + dirEntrySize * entries.length;
  const directory = Buffer.alloc(dirEntrySize * entries.length);

  entries.forEach((entry, index) => {
    const pos = index * dirEntrySize;
    const dim = entry.size >= 256 ? 0 : entry.size;
    directory.writeUInt8(dim, pos);
    directory.writeUInt8(dim, pos + 1);
    directory.writeUInt8(0, pos + 2);
    directory.writeUInt8(0, pos + 3);
    directory.writeUInt16LE(1, pos + 4);
    directory.writeUInt16LE(32, pos + 6);
    directory.writeUInt32LE(entry.buffer.length, pos + 8);
    directory.writeUInt32LE(offset, pos + 12);
    offset += entry.buffer.length;
  });

  return Buffer.concat([header, directory, ...entries.map((e) => e.buffer)]);
}

async function generateDesktopIcons() {
  const logoPath = path.join(
    rootDir,
    "src/assets/images/pop_studio_vinyl_logo_1796832504922.jpg",
  );
  const buildDir = path.join(rootDir, "build");
  fs.mkdirSync(buildDir, { recursive: true });

  const source = await Jimp.read(logoPath);
  const pngSizes = [16, 32, 48, 64, 128, 256];
  const entries = [];

  for (const size of pngSizes) {
    const resized = source.clone().resize({ w: size, h: size });
    const buffer = await resized.getBuffer("image/png");
    entries.push({ size, buffer });
    if (size === 256) {
      fs.writeFileSync(path.join(buildDir, "icon.png"), buffer);
    }
  }

  const icoBuffer = buildIcoFromPngBuffers(entries);
  fs.writeFileSync(path.join(buildDir, "icon.ico"), icoBuffer);
  console.log("Generated build/icon.png and build/icon.ico");
}

async function bundleElectronProcess() {
  const outDir = path.join(rootDir, "dist-electron");
  fs.mkdirSync(outDir, { recursive: true });

  await build({
    entryPoints: [path.join(rootDir, "electron/main.ts")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: path.join(outDir, "main.cjs"),
    external: ["electron", "vite"],
    sourcemap: false,
    minify: false,
  });

  await build({
    entryPoints: [path.join(rootDir, "electron/preload.ts")],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    outfile: path.join(outDir, "preload.cjs"),
    external: ["electron"],
    sourcemap: false,
    minify: false,
  });

  console.log("Bundled dist-electron/main.cjs and dist-electron/preload.cjs");
}

await generateDesktopIcons();
await bundleElectronProcess();
