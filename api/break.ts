import type { IncomingMessage, ServerResponse } from "node:http";
import { generateBanterScript } from "../server/llm.ts";
import { synthesizeBanterAudio } from "../server/tts.ts";
import { sanitizeHostDuo } from "../src/lib/hosts.ts";
import type { BreakKind, BreakResponse, HostDuo, Track } from "../src/types.ts";

type JsonRequest = IncomingMessage & { body?: unknown };

const breakCache = new Map<string, BreakResponse>();

async function readJsonBody(req: JsonRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === "object") {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === "string" && req.body.trim()) {
    return JSON.parse(req.body) as Record<string, unknown>;
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > 1024 * 1024) {
      throw new Error("Request body too large.");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

export default async function handler(req: JsonRequest, res: ServerResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    sendJson(res, 405, { error: "Method not allowed." });
    return;
  }

  try {
    const body = (await readJsonBody(req)) as {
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
      sendJson(res, 400, {
        error: "A next track is required to generate radio banter.",
      });
      return;
    }

    const hostSig = `${hosts[0].name}:${hosts[0].voice}:${hosts[0].persona}+${hosts[1].name}:${hosts[1].voice}:${hosts[1].persona}`;
    const cacheKey = `${hostSig}|${kind}:${showName ?? ""}:${prev?.id ?? "start"}->${next?.id ?? "end"}:${prev?.title ?? ""}->${next?.title ?? ""}:${deepDive ? "deep" : "std"}`;
    const cached = breakCache.get(cacheKey);
    if (cached && cached.audio) {
      sendJson(res, 200, cached);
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
      sendJson(res, 200, payload);
    } catch (ttsErr) {
      const status = (ttsErr as { status?: number })?.status;
      const isQuota = status === 429;
      const ttsError = isQuota
        ? "Studio Gemini TTS daily/minute free-tier limit reached. Using browser voices — upgrade your API key in Settings > Secrets for higher studio voice quota."
        : ttsErr instanceof Error
          ? ttsErr.message
          : "Studio voice synthesis unavailable.";

      sendJson(res, 200, {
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
      typeof status === "number" && status >= 400 && status < 600 ? status : 500;
    const message =
      error instanceof Error ? error.message : "Failed to generate host banter.";
    sendJson(res, httpStatus, { error: message });
  }
}
