import express from "express";
import type { Express, Request, Response } from "express";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { lookupPlaylist } from "./itunes.ts";
import { generateBanterScript } from "./llm.ts";
import { synthesizeBanterAudio } from "./tts.ts";
import { sanitizeHostDuo } from "../src/lib/hosts.ts";
import type { BreakKind, BreakResponse, HostDuo, Track } from "../src/types.ts";

export interface PopStudioServerOptions {
  port?: number;
  host?: string;
  distDir: string;
  enableViteDev?: boolean;
}

export interface PopStudioServerHandle {
  app: Express;
  server: http.Server;
  port: number;
  close: () => Promise<void>;
}

function getSafeRemoteApiBase(): string | null {
  const raw = process.env.POP_STUDIO_API_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const isLocal =
      parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol === "https:" || (parsed.protocol === "http:" && isLocal)) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

const DEFAULT_WINDOWS_EXE_URL =
  "https://github.com/CloverFieldsMods/POP-Studio-EXE/releases/download/POP/POP.Studio.exe";

function getSafeWindowsExeUrl(): string {
  const raw =
    process.env.WINDOWS_EXE_URL?.trim() ||
    process.env.VITE_WINDOWS_EXE_URL?.trim() ||
    DEFAULT_WINDOWS_EXE_URL;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return DEFAULT_WINDOWS_EXE_URL;
  } catch {
    return DEFAULT_WINDOWS_EXE_URL;
  }
}

function findReleaseExe(releaseDir: string): {
  filename: string;
  fullPath: string;
  sizeBytes: number;
} | null {
  if (!fs.existsSync(releaseDir)) return null;
  let entries: string[];
  try {
    entries = fs.readdirSync(releaseDir);
  } catch {
    return null;
  }
  const exeFiles = entries.filter((name) => /^[A-Za-z0-9._-]+\.exe$/i.test(name));
  if (exeFiles.length === 0) return null;

  exeFiles.sort((a, b) => {
    const rank = (name: string) =>
      /setup\.exe$/i.test(name) ? 0 : /portable\.exe$/i.test(name) ? 1 : 2;
    return rank(a) - rank(b) || a.localeCompare(b);
  });

  const chosen = exeFiles[0];
  const fullPath = path.join(releaseDir, chosen);
  try {
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) return null;
    return { filename: chosen, fullPath, sizeBytes: stat.size };
  } catch {
    return null;
  }
}

async function proxyJsonPost(
  remoteOrigin: string,
  routePath: string,
  body: unknown,
): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`${remoteOrigin}${routePath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, data };
}

export async function createPopStudioServer(
  options: PopStudioServerOptions,
): Promise<PopStudioServerHandle> {
  const {
    port = 3000,
    host = "0.0.0.0",
    distDir,
    enableViteDev = false,
  } = options;

  const breakCache = new Map<string, BreakResponse>();
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.post("/api/playlist", async (req: Request, res: Response) => {
    try {
      const body = req.body as { text?: unknown };
      const text = typeof body?.text === "string" ? body.text : "";

      if (!text.trim()) {
        res.status(400).json({ error: "Please provide at least one song." });
        return;
      }

      const remoteOrigin = getSafeRemoteApiBase();
      if (remoteOrigin && !process.env.GEMINI_API_KEY) {
        const proxied = await proxyJsonPost(remoteOrigin, "/api/playlist", { text });
        res.status(proxied.status).json(proxied.data);
        return;
      }

      const playlist = await lookupPlaylist(text);
      res.json(playlist);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to look up playlist.";
      res.status(500).json({ error: message });
    }
  });

  app.post("/api/break", async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        prev?: Track | null;
        next?: Track | null;
        deepDive?: boolean;
        kind?: BreakKind;
        showName?: string;
        trackCount?: number;
        hosts?: HostDuo;
      };
      const prev = body?.prev ?? null;
      const next = body?.next ?? null;
      const deepDive = Boolean(body?.deepDive);
      const hosts = sanitizeHostDuo(body?.hosts);
      const kind: BreakKind =
        body?.kind === "intro" || body?.kind === "outro" || body?.kind === "break"
          ? body.kind
          : next === null
            ? "outro"
            : prev === null
              ? "intro"
              : "break";
      const showName =
        typeof body?.showName === "string" ? body.showName.slice(0, 120) : undefined;
      const trackCount =
        typeof body?.trackCount === "number" && Number.isFinite(body.trackCount)
          ? Math.max(0, Math.min(50, Math.floor(body.trackCount)))
          : undefined;

      if (kind !== "outro" && (!next || !next.title)) {
        res
          .status(400)
          .json({ error: "A next track is required to generate radio banter." });
        return;
      }

      const remoteOrigin = getSafeRemoteApiBase();
      if (remoteOrigin && !process.env.GEMINI_API_KEY) {
        const proxied = await proxyJsonPost(remoteOrigin, "/api/break", {
          prev,
          next,
          deepDive,
          kind,
          showName,
          trackCount,
          hosts,
        });
        res.status(proxied.status).json(proxied.data);
        return;
      }

      const hostSig = `${hosts[0].name}:${hosts[0].voice}:${hosts[0].persona}+${hosts[1].name}:${hosts[1].voice}:${hosts[1].persona}`;
      const cacheKey = `${hostSig}|${kind}:${showName ?? ""}:${prev?.id ?? "start"}->${next?.id ?? "end"}:${prev?.title ?? ""}->${next?.title ?? ""}:${deepDive ? "deep" : "std"}`;
      const cached = breakCache.get(cacheKey);
      if (cached && cached.audio) {
        res.json(cached);
        return;
      }

      const script = await generateBanterScript(prev, next, deepDive, {
        kind,
        showName,
        trackCount,
        hosts,
      });

      try {
        const { audio, mimeType } = await synthesizeBanterAudio(
          script.turns,
          hosts,
        );
        const payload: BreakResponse = {
          turns: script.turns,
          audio,
          mimeType,
          kind: script.kind,
          deepDive: script.deepDive,
          sources: script.sources,
        };
        if (breakCache.size > 40) {
          const oldestKey = breakCache.keys().next().value;
          if (oldestKey) breakCache.delete(oldestKey);
        }
        breakCache.set(cacheKey, payload);
        res.json(payload);
      } catch (ttsErr) {
        const status = (ttsErr as { status?: number })?.status;
        const isQuota = status === 429;
        const ttsError = isQuota
          ? "Studio Gemini TTS daily/minute free-tier limit reached. Using local voices."
          : ttsErr instanceof Error
            ? ttsErr.message
            : "Studio voice synthesis unavailable.";

        res.json({
          turns: script.turns,
          audio: null,
          mimeType: null,
          kind: script.kind,
          deepDive: script.deepDive,
          sources: script.sources,
          ttsQuotaExceeded: isQuota,
          ttsError,
        } satisfies BreakResponse);
      }
    } catch (error) {
      const status = (error as { status?: number })?.status;
      const httpStatus =
        typeof status === "number" && status >= 400 && status < 600
          ? status
          : 500;
      const message =
        error instanceof Error ? error.message : "Failed to generate host banter.";
      res.status(httpStatus).json({ error: message });
    }
  });

  const releaseDir = path.resolve(distDir, "..", "release");

  app.get("/api/desktop-download", (_req: Request, res: Response) => {
    const externalUrl = getSafeWindowsExeUrl();
    if (externalUrl) {
      let filename = "POP-Studio-Setup.exe";
      try {
        const lastSegment = path.posix.basename(new URL(externalUrl).pathname);
        if (/^[A-Za-z0-9._-]+\.exe$/i.test(lastSegment)) {
          filename = lastSegment;
        }
      } catch {
        // Keep default filename
      }
      res.json({ available: true, url: externalUrl, filename, external: true });
      return;
    }

    const localExe = findReleaseExe(releaseDir);
    if (localExe) {
      res.json({
        available: true,
        url: `/downloads/${encodeURIComponent(localExe.filename)}`,
        filename: localExe.filename,
        sizeBytes: localExe.sizeBytes,
        external: false,
      });
      return;
    }

    res.json({ available: false });
  });

  app.get("/downloads/:filename", (req: Request, res: Response) => {
    const rawName = String(req.params.filename ?? "");
    if (!/^[A-Za-z0-9._-]+\.exe$/i.test(rawName)) {
      res.status(400).json({ error: "Invalid executable filename." });
      return;
    }
    const targetPath = path.resolve(releaseDir, rawName);
    if (!targetPath.startsWith(releaseDir + path.sep) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: "Installer file not found." });
      return;
    }
    res.download(targetPath, rawName);
  });

  if (enableViteDev) {
    const vitePkg = "vite";
    const { createServer: createViteServer } = (await import(
      /* @vite-ignore */ vitePkg
    )) as typeof import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get("*", (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, "index.html");
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send("Build output not found.");
      }
    });
  }

  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort =
    typeof address === "object" && address !== null ? address.port : port;

  return {
    app,
    server,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
