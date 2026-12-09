import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { sanitizeHostDuo } from "../src/lib/hosts.ts";
import type {
  BanterTurn,
  BreakKind,
  BreakSource,
  HostDuo,
  HostPersona,
  Track,
} from "../src/types.ts";

let cachedAi: GoogleGenAI | null = null;
let cachedAiKey: string | undefined;

function getAi(): GoogleGenAI {
  const key = process.env.GEMINI_API_KEY;
  if (!cachedAi || cachedAiKey !== key) {
    cachedAiKey = key;
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedAi;
}

let googleSearchBlockedUntil = 0;

function buildSystemPrompt(
  mode: "standard" | "intro" | "outro" | "deep",
  hostA: HostPersona,
  hostB: HostPersona,
): string {
  const roster = `- ${hostA.name}: ${hostA.persona}
- ${hostB.name}: ${hostB.persona}`;

  if (mode === "intro") {
    return `You are writing the live opening Show Intro for POP Studio between two warm, unscripted-sounding radio co-hosts:
${roster}

Voice & Style Rules:
1. Write 4 alternating turns between ${hostA.name} and ${hostB.name}. Stay true to each host's distinct personality and vibe.
2. Total length MUST be between 48 and 68 words (an inviting ~18-second show curtain-raiser).
3. Welcome listeners to POP Studio (and mention the show/mix name if provided), hint at the vibe of the crate, and smoothly introduce the opening record.
4. Sound genuinely human when read aloud: use clean natural contractions ("we're", "it's", "let's", "you're"), conversational reactions, commas, and varied pacing. Never write "Let is" or sound like a stiff announcer.
5. Write clean spoken dialogue ONLY. Never include stage directions, brackets like [laughs], asterisks, markdown, or emojis.
6. Output ONLY a JSON array of objects with shape {"host": "${hostA.name}" | "${hostB.name}", "text": "..."}.`;
  }

  if (mode === "outro") {
    return `You are writing the live closing Show Outro sign-off for POP Studio between two warm, unscripted-sounding radio co-hosts:
${roster}

Voice & Style Rules:
1. Write 4 alternating turns between ${hostA.name} and ${hostB.name}. Stay true to each host's distinct personality and vibe.
2. Total length MUST be between 45 and 65 words (a cozy ~16-second sign-off).
3. Briefly reflect on the closing track that just finished, nod to the show/mix as a whole, thank listeners for tuning into POP Studio, and give a genuine radio sign-off.
4. Sound genuinely human when read aloud: use clean natural contractions ("that's", "we've", "it's", "see you"), conversational warmth, and zero stiff presenter clichés. Never write "Let is".
5. Write clean spoken dialogue ONLY. Never include stage directions, brackets like [laughs], asterisks, markdown, or emojis.
6. Output ONLY a JSON array of objects with shape {"host": "${hostA.name}" | "${hostB.name}", "text": "..."}.`;
  }

  if (mode === "deep") {
    return `You are writing a "Deep Dive" segment on POP Studio between two warm, natural radio co-hosts:
${roster}

Voice & Style Rules:
1. Write 4 to 5 alternating turns between ${hostA.name} and ${hostB.name}. Stay true to each host's distinct personality and voice.
2. Total length MUST be between 65 and 85 words so there is room for one rich, specific insight without dragging.
3. Use real facts from the provided research notes or Google Search results, weaving 1–2 concrete details (studio gear, producer, sample, recording location, chart story, or songwriting quirk) naturally into casual conversation.
4. Sound genuinely human when read aloud: use contractions, natural reactions, varied pacing, and zero stiff presenter clichés. Never include stage directions, brackets, asterisks, markdown, or emojis.
5. Output ONLY a JSON array of objects with shape {"host": "${hostA.name}" | "${hostB.name}", "text": "..."}.`;
  }

  return `You are writing natural, unscripted-sounding live radio banter between two co-hosts on POP Studio:
${roster}

Voice & Style Rules:
1. Write 4 alternating turns between ${hostA.name} and ${hostB.name}. Stay true to each host's distinct personality and dynamic.
2. Total length MUST be between 45 and 65 words (snappy ~16-second break).
3. Sound genuinely human when read aloud: use clean natural contractions ("it's", "you've", "didn't", "let's"), conversational reactions ("Wait, really?", "Oh man,"), commas and natural breath, and varied sentence lengths. Never write "Let is" or sound like a stiff announcer. Avoid clichés like "Coming up next is..." or "Did you know...".
4. Write clean spoken dialogue ONLY. Never include stage directions, brackets like [laughs], asterisks, markdown, or emojis.
5. Only state music history facts you are genuinely confident are true. Otherwise talk about the groove, vocals, mood, or era.
6. If a previous track is provided, briefly react to what just played and smoothly introduce the next track. If there is no previous track, open the show warmly and introduce the opening song.
7. Output ONLY a JSON array of objects with shape {"host": "${hostA.name}" | "${hostB.name}", "text": "..."}.`;
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    return fenceMatch[1].trim();
  }
  const arrayMatch = trimmed.match(/\[[\s\S]*\]/);
  return arrayMatch ? arrayMatch[0].trim() : trimmed;
}

function formatTrackDescription(track: Track): string {
  const parts = [`"${track.title}" by ${track.artist}`];
  if (track.album) parts.push(`from ${track.album}`);
  if (track.year) parts.push(`(${track.year})`);
  if (track.genre) parts.push(`[${track.genre}]`);
  return parts.join(" ");
}

function sanitizeSourceUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function sanitizeTurns(
  rawText: string,
  hostA: HostPersona,
  hostB: HostPersona,
): BanterTurn[] {
  const cleaned = stripCodeFences(rawText);
  const parsed = JSON.parse(cleaned) as unknown;

  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Host script returned an empty banter sequence.");
  }

  const normA = hostA.name.toLowerCase();
  const normB = hostB.name.toLowerCase();
  const sanitized: BanterTurn[] = [];

  for (const item of parsed) {
    if (
      item &&
      typeof item === "object" &&
      "host" in item &&
      "text" in item &&
      typeof item.text === "string"
    ) {
      const rawHost =
        typeof item.host === "string" ? item.host.trim().toLowerCase() : "";
      let slot: "A" | "B";
      if (rawHost === normB || (rawHost.includes(normB) && !rawHost.includes(normA))) {
        slot = "B";
      } else if (rawHost === normA || rawHost.includes(normA)) {
        slot = "A";
      } else {
        slot = sanitized.length % 2 === 0 ? "A" : "B";
      }

      const cleanText = item.text
        .replace(/\[[^\]]*\]/g, "")
        .replace(/\*[^*]*\*/g, "")
        .replace(/\s+/g, " ")
        .trim();

      if (cleanText.length > 0) {
        sanitized.push({
          host: slot === "A" ? hostA.name : hostB.name,
          slot,
          text: cleanText,
        });
      }
    }
  }

  if (sanitized.length === 0) {
    throw new Error("Host script could not be parsed into spoken lines.");
  }

  return sanitized.slice(0, 6);
}

async function withRetry<T>(fn: () => Promise<T>, retries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const status = (error as { status?: number })?.status;
      if (status === 429 || status === 400 || status === 403) {
        throw error;
      }
      if (attempt < retries) {
        const delayMs = 300 * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

async function fetchWikipediaTrackResearch(
  track: Track,
): Promise<{ summary: string; sources: BreakSource[] } | null> {
  try {
    const primaryArtist = track.artist.split(/,|&|\bfeat\.?\b/i)[0].trim();
    const query = `${track.title} ${primaryArtist} song`;
    const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      query,
    )}&srlimit=2&format=json&origin=*`;

    const searchRes = await fetch(searchUrl, {
      headers: { "User-Agent": "POPStudio/1.0" },
      signal: AbortSignal.timeout(2500),
    });
    if (!searchRes.ok) return null;

    const searchData = (await searchRes.json()) as {
      query?: { search?: Array<{ title?: string }> };
    };
    const chosen = searchData.query?.search?.[0]?.title;
    if (!chosen) return null;

    const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
      chosen.replace(/ /g, "_"),
    )}`;
    const sumRes = await fetch(summaryUrl, {
      headers: { "User-Agent": "POPStudio/1.0" },
      signal: AbortSignal.timeout(2500),
    });
    if (!sumRes.ok) return null;

    const sumData = (await sumRes.json()) as {
      title?: string;
      extract?: string;
      content_urls?: { desktop?: { page?: string } };
    };

    const extract = sumData.extract?.trim();
    const pageUrl = sanitizeSourceUrl(sumData.content_urls?.desktop?.page);
    if (!extract) return null;

    return {
      summary: extract.slice(0, 750),
      sources: pageUrl
        ? [{ title: sumData.title || chosen, url: pageUrl }]
        : [],
    };
  } catch {
    return null;
  }
}

function buildFallbackBanterTurns(
  prev: Track | null,
  next: Track,
  hostA: HostPersona,
  hostB: HostPersona,
  wikiSummary?: string,
): BanterTurn[] {
  const yearNote = next.year ? ` from ${next.year}` : "";
  const albumNote = next.album ? ` off "${next.album}"` : "";
  const genreNote = next.genre ? `${next.genre.toLowerCase()} ` : "";
  const firstSentence = wikiSummary
    ?.split(/(?<=[.!?])\s+/)
    .find((s) => s.length > 25 && s.length < 180);

  if (!prev) {
    return [
      {
        host: hostA.name,
        slot: "A",
        text: `Welcome to POP Studio! I'm ${hostA.name}, and we're dropping the needle first on "${next.title}" by ${next.artist}${yearNote}.`,
      },
      {
        host: hostB.name,
        slot: "B",
        text: `And I'm ${hostB.name}. Such a good way to open the crate—that ${genreNote}vibe${albumNote} always sets the tone.`,
      },
      {
        host: hostA.name,
        slot: "A",
        text:
          firstSentence ||
          `Everything sits right in the pocket on this pressing, from the rhythm section to the hook.`,
      },
      {
        host: hostB.name,
        slot: "B",
        text: `Let's spin it and let the studio speakers breathe.`,
      },
    ];
  }

  return [
    {
      host: hostB.name,
      slot: "B",
      text: `Man, "${prev.title}" by ${prev.artist} still hits every single time it leaves the platter.`,
    },
    {
      host: hostA.name,
      slot: "A",
      text: `Right? And shifting gears into "${next.title}" by ${next.artist}${yearNote} keeps that momentum moving nicely.`,
    },
    {
      host: hostB.name,
      slot: "B",
      text:
        firstSentence ||
        `That transition works so well, especially with the ${genreNote}texture${albumNote}.`,
    },
    {
      host: hostA.name,
      slot: "A",
      text: `Needle's ready on the next groove, here we go.`,
    },
  ];
}

function buildFallbackOutroTurns(
  prev: Track | null,
  hostA: HostPersona,
  hostB: HostPersona,
  showName?: string,
  trackCount?: number,
): BanterTurn[] {
  const sessionLabel =
    showName && showName !== "POP Studio" ? `"${showName}"` : "tonight's crate";
  const countNote =
    trackCount && trackCount > 1 ? ` across ${trackCount} records` : "";
  const closingLine = prev
    ? `"${prev.title}" by ${prev.artist} was the perfect closer for ${sessionLabel}.`
    : `What a way to wrap up ${sessionLabel}.`;

  return [
    {
      host: hostA.name,
      slot: "A",
      text: `${closingLine} That brings us to the end of the runout groove.`,
    },
    {
      host: hostB.name,
      slot: "B",
      text: `Honestly, that whole set${countNote} flew by in the booth. Nothing beats spinning records start to finish.`,
    },
    {
      host: hostA.name,
      slot: "A",
      text: `Thanks so much for hanging out with ${hostB.name} and me here on POP Studio.`,
    },
    {
      host: hostB.name,
      slot: "B",
      text: `Keep the turntable warm, and we'll catch you on the next broadcast.`,
    },
  ];
}

function createTurnSchema(hostA: HostPersona, hostB: HostPersona) {
  return {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        host: {
          type: Type.STRING,
          enum: [hostA.name, hostB.name],
        },
        text: {
          type: Type.STRING,
        },
      },
      required: ["host", "text"],
    },
  };
}

export interface BanterScriptOptions {
  kind?: BreakKind;
  showName?: string;
  trackCount?: number;
  hosts?: HostDuo;
}

export async function generateBanterScript(
  prev: Track | null,
  next: Track | null,
  deepDive = false,
  options: BanterScriptOptions = {},
): Promise<{
  turns: BanterTurn[];
  deepDive: boolean;
  sources: BreakSource[];
  kind: BreakKind;
}> {
  const [hostA, hostB] = sanitizeHostDuo(options.hosts);
  const resolvedKind: BreakKind =
    options.kind ?? (next === null ? "outro" : prev === null ? "intro" : "break");
  const showLabel = options.showName?.trim() || "POP Studio";
  const countLabel =
    options.trackCount && options.trackCount > 0
      ? `${options.trackCount}-track crate`
      : "vinyl crate";

  if (resolvedKind === "outro") {
    const outroPrompt = prev
      ? `Closing song that just finished: ${formatTrackDescription(prev)}.\nShow / playlist name: ${showLabel} (${countLabel}).\nWrite the POP Studio closing Show Outro with ${hostA.name} and ${hostB.name} thanking listeners and signing off.`
      : `Show / playlist name: ${showLabel} (${countLabel}).\nWrite the POP Studio closing Show Outro with ${hostA.name} and ${hostB.name} thanking listeners and signing off.`;

    if (!process.env.GEMINI_API_KEY) {
      return {
        turns: buildFallbackOutroTurns(
          prev,
          hostA,
          hostB,
          options.showName,
          options.trackCount,
        ),
        deepDive: false,
        sources: [],
        kind: "outro",
      };
    }

    try {
      const response = await withRetry(() =>
        getAi().models.generateContent({
          model: "gemini-3.1-flash-lite",
          contents: outroPrompt,
          config: {
            systemInstruction: buildSystemPrompt("outro", hostA, hostB),
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            responseMimeType: "application/json",
            responseSchema: createTurnSchema(hostA, hostB),
          },
        }),
      );

      const turns = sanitizeTurns(response.text ?? "", hostA, hostB);
      return { turns, deepDive: false, sources: [], kind: "outro" };
    } catch {
      return {
        turns: buildFallbackOutroTurns(
          prev,
          hostA,
          hostB,
          options.showName,
          options.trackCount,
        ),
        deepDive: false,
        sources: [],
        kind: "outro",
      };
    }
  }

  if (!next) {
    throw new Error("A next track is required to generate radio banter.");
  }

  const basePrompt =
    resolvedKind === "intro" || !prev
      ? `Opening the "${showLabel}" broadcast on POP Studio (${countLabel}).\nFirst track up next: ${formatTrackDescription(next)}.\nWrite a warm, lively opening Show Intro with ${hostA.name} and ${hostB.name} welcoming listeners and introducing this opening song.`
      : `Just played: ${formatTrackDescription(prev)}.\nUp next: ${formatTrackDescription(next)}.\nWrite the radio break between these two tracks with ${hostA.name} and ${hostB.name}.`;

  if (!process.env.GEMINI_API_KEY) {
    const wiki = deepDive ? await fetchWikipediaTrackResearch(next) : null;
    return {
      turns: buildFallbackBanterTurns(prev, next, hostA, hostB, wiki?.summary),
      deepDive,
      sources: wiki?.sources ?? [],
      kind: resolvedKind,
    };
  }

  if (deepDive) {
    if (Date.now() > googleSearchBlockedUntil) {
      try {
        const groundedPrompt = `${basePrompt}\nUse Google Search to uncover one surprising, verified behind-the-scenes recording, production, sampling, or chart fact about "${next.title}" by ${next.artist}, and weave it naturally into ${hostA.name} and ${hostB.name}'s conversation. Output ONLY a JSON array of {"host": "${hostA.name}" | "${hostB.name}", "text": "..."}.`;

        const groundedRes = await getAi().models.generateContent({
          model: "gemini-3.1-flash-lite",
          contents: groundedPrompt,
          config: {
            systemInstruction: buildSystemPrompt("deep", hostA, hostB),
            tools: [{ googleSearch: {} }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          },
        });

        const turns = sanitizeTurns(groundedRes.text ?? "", hostA, hostB);
        const rawChunks =
          groundedRes.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const sources: BreakSource[] = [];
        const seenUrls = new Set<string>();

        for (const chunk of rawChunks) {
          const safeUrl = sanitizeSourceUrl(chunk.web?.uri);
          if (safeUrl && !seenUrls.has(safeUrl)) {
            seenUrls.add(safeUrl);
            sources.push({
              title: chunk.web?.title?.trim() || "Google Search source",
              url: safeUrl,
            });
          }
        }

        return {
          turns,
          deepDive: true,
          sources: sources.slice(0, 3),
          kind: resolvedKind,
        };
      } catch (err) {
        const status = (err as { status?: number })?.status;
        if (status === 429) {
          googleSearchBlockedUntil = Date.now() + 5 * 60_000;
        }
      }
    }

    const wiki = await fetchWikipediaTrackResearch(next);
    const enrichedPrompt = wiki
      ? `${basePrompt}\nVerified track research notes:\n${wiki.summary}\nWeave 1–2 concrete details from these notes naturally into ${hostA.name} and ${hostB.name}'s conversation.`
      : `${basePrompt}\nGive listeners a richer deep-dive look into the songwriting, instrumentation, or production craft behind "${next.title}" by ${next.artist}.`;

    try {
      const response = await withRetry(() =>
        getAi().models.generateContent({
          model: "gemini-3.1-flash-lite",
          contents: enrichedPrompt,
          config: {
            systemInstruction: buildSystemPrompt("deep", hostA, hostB),
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
            responseMimeType: "application/json",
            responseSchema: createTurnSchema(hostA, hostB),
          },
        }),
      );

      const turns = sanitizeTurns(response.text ?? "", hostA, hostB);
      return {
        turns,
        deepDive: true,
        sources: wiki?.sources ?? [],
        kind: resolvedKind,
      };
    } catch {
      return {
        turns: buildFallbackBanterTurns(prev, next, hostA, hostB, wiki?.summary),
        deepDive: true,
        sources: wiki?.sources ?? [],
        kind: resolvedKind,
      };
    }
  }

  const standardSystemPrompt = buildSystemPrompt(
    resolvedKind === "intro" ? "intro" : "standard",
    hostA,
    hostB,
  );

  try {
    const response = await withRetry(() =>
      getAi().models.generateContent({
        model: "gemini-3.1-flash-lite",
        contents: basePrompt,
        config: {
          systemInstruction: standardSystemPrompt,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          responseMimeType: "application/json",
          responseSchema: createTurnSchema(hostA, hostB),
        },
      }),
    );

    const turns = sanitizeTurns(response.text ?? "", hostA, hostB);
    return { turns, deepDive: false, sources: [], kind: resolvedKind };
  } catch {
    return {
      turns: buildFallbackBanterTurns(prev, next, hostA, hostB),
      deepDive: false,
      sources: [],
      kind: resolvedKind,
    };
  }
}
