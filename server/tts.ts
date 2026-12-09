import { GoogleGenAI } from "@google/genai";
import { sanitizeHostDuo } from "../src/lib/hosts.ts";
import type { BanterTurn, HostDuo, HostPersona } from "../src/types.ts";

let cachedTtsAi: GoogleGenAI | null = null;
let cachedTtsKey: string | undefined;

function getTtsAi(): GoogleGenAI {
  const key = process.env.GEMINI_API_KEY;
  if (!cachedTtsAi || cachedTtsKey !== key) {
    cachedTtsKey = key;
    cachedTtsAi = new GoogleGenAI({
      apiKey: key,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedTtsAi;
}

const TTS_TIMEOUT_MS = 16_000;

let ttsBlockedUntil = 0;

function resolveTurnPersona(
  turn: BanterTurn,
  hostA: HostPersona,
  hostB: HostPersona,
): HostPersona {
  if (turn.slot === "B") return hostB;
  if (turn.slot === "A") return hostA;
  return turn.host.trim().toLowerCase() === hostB.name.toLowerCase()
    ? hostB
    : hostA;
}

function shapeConversationalLine(
  speakerName: string,
  text: string,
): string {
  const withPacing = text.replace(/\s+—\s+/g, ", ").trim();
  return `${speakerName}: ${withPacing}`;
}

export async function synthesizeBanterAudio(
  turns: BanterTurn[],
  rawHosts?: HostDuo,
): Promise<{ audio: string; mimeType: string }> {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      "GEMINI_API_KEY is not configured. Check the Secrets panel in AI Studio.",
    );
  }

  if (Date.now() < ttsBlockedUntil) {
    const quotaErr = new Error(
      "Studio Gemini TTS free-tier quota reached.",
    ) as Error & { status?: number };
    quotaErr.status = 429;
    throw quotaErr;
  }

  const [hostA, hostB] = sanitizeHostDuo(rawHosts);

  try {
    const response = await Promise.race([
      getTtsAi().models.generateContent({
        model: "gemini-3.8-flash-tts",
        contents: [
          {
            role: "user",
            parts: turns.map((turn) => {
              const persona = resolveTurnPersona(turn, hostA, hostB);
              return {
                text: shapeConversationalLine(persona.name, turn.text),
                speechMetadata: {
                  speaker: persona.name,
                  style: `${persona.persona} Speaking naturally in real-time FM radio co-host banter, unhurried cadence, never stiff or robotic.`,
                },
              };
            }),
          },
        ],
        config: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            multiSpeakerVoiceConfig: {
              speakerVoiceConfigs: [
                {
                  speaker: hostA.name,
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: hostA.voice },
                  },
                },
                {
                  speaker: hostB.name,
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: hostB.voice },
                  },
                },
              ],
            },
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Studio voice generation timed out.")),
          TTS_TIMEOUT_MS,
        ),
      ),
    ]);

    const parts = response.candidates?.[0]?.content?.parts ?? [];
    const audioPart = parts.find((part) => part.inlineData?.data);
    const base64Audio = audioPart?.inlineData?.data;

    if (!base64Audio) {
      throw new Error("Multi-speaker TTS returned no audio data.");
    }

    return {
      audio: base64Audio,
      mimeType: "audio/wav",
    };
  } catch (error) {
    const status = (error as { status?: number })?.status;
    const msg = error instanceof Error ? error.message : String(error);
    if (status === 429) {
      // Cache quota block briefly so subsequent breaks respond in <1s
      const cooldownMs = msg.includes("PerDay") ? 5 * 60_000 : 45_000;
      ttsBlockedUntil = Date.now() + cooldownMs;
    }
    throw error;
  }
}
