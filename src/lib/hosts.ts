import type { HostDuo, HostPersona, HostVoiceName } from "../types";

export interface HostVoiceOption {
  value: HostVoiceName;
  label: string;
  description: string;
  browserPitch: number;
  browserRate: number;
  preferredKeywords: string[];
}

export const HOST_VOICE_OPTIONS: HostVoiceOption[] = [
  {
    value: "Charon",
    label: "Charon · Warm & Deep",
    description: "Relaxed FM storyteller tone",
    browserPitch: 0.94,
    browserRate: 0.97,
    preferredKeywords: ["daniel", "andrew", "brian", "oliver", "guy", "david", "mark", "george", "male"],
  },
  {
    value: "Zephyr",
    label: "Zephyr · Bright & Conversational",
    description: "Easygoing, upbeat studio banter",
    browserPitch: 1.03,
    browserRate: 1.0,
    preferredKeywords: ["aria", "jenny", "ava", "emma", "samantha", "zira", "hazel", "susan", "female"],
  },
  {
    value: "Puck",
    label: "Puck · Energetic & Playful",
    description: "Quick-witted, lively host energy",
    browserPitch: 1.05,
    browserRate: 1.03,
    preferredKeywords: ["google", "natural", "online", "guy", "oliver", "mark", "david"],
  },
  {
    value: "Kore",
    label: "Kore · Smooth & Expressive",
    description: "Velvet late-night radio warmth",
    browserPitch: 0.99,
    browserRate: 0.95,
    preferredKeywords: ["serena", "moira", "ava", "samantha", "karen", "zira", "hazel"],
  },
  {
    value: "Fenrir",
    label: "Fenrir · Rich Baritone",
    description: "Grounded, vinyl-historian cadence",
    browserPitch: 0.88,
    browserRate: 0.95,
    preferredKeywords: ["daniel", "brian", "andrew", "oliver", "david", "george", "google"],
  },
];

export interface HostDuoPreset {
  id: string;
  title: string;
  tagline: string;
  hosts: HostDuo;
}

export const DEFAULT_HOST_DUO: HostDuo = [
  {
    name: "Alex",
    persona:
      "Warm, enthusiastic music nerd who loves production details, studio gear, and behind-the-scenes stories.",
    voice: "Charon",
  },
  {
    name: "Sam",
    persona:
      "Witty, relaxed co-host who reacts like a real friend in the booth, asks sharp questions, and brings cultural vibe.",
    voice: "Zephyr",
  },
];

export const HOST_DUO_PRESETS: HostDuoPreset[] = [
  {
    id: "alex-sam",
    title: "Alex & Sam",
    tagline: "Classic warm studio nerds",
    hosts: DEFAULT_HOST_DUO,
  },
  {
    id: "maya-leo",
    title: "Maya & Leo",
    tagline: "Velvet late-night vinyl Lounge",
    hosts: [
      {
        name: "Maya",
        persona:
          "Soulful late-night crate digger with a poetic ear for basslines, harmonies, and after-hours mood.",
        voice: "Kore",
      },
      {
        name: "Leo",
        persona:
          "Laid-back midnight collector who drops intimate session stories and smooth, unhurried banter.",
        voice: "Charon",
      },
    ],
  },
  {
    id: "zoe-kai",
    title: "Zoe & Kai",
    tagline: "Playful indie & pop countdown",
    hosts: [
      {
        name: "Zoe",
        persona:
          "Sharp, high-energy pop culture watcher who brings infectious excitement, hooks, and playful teasing.",
        voice: "Zephyr",
      },
      {
        name: "Kai",
        persona:
          "Quick-witted DJ who spotlights clever samples, remixes, and live crowd energy.",
        voice: "Puck",
      },
    ],
  },
  {
    id: "devon-priya",
    title: "Devon & Priya",
    tagline: "Deep-cut music historians",
    hosts: [
      {
        name: "Devon",
        persona:
          "Grounded album historian obsessed with analog synths, drum machines, and studio folklore.",
        voice: "Fenrir",
      },
      {
        name: "Priya",
        persona:
          "Insightful music critic who connects scenes, cultural moments, and surprising artist turning points.",
        voice: "Kore",
      },
    ],
  },
];

const VALID_VOICES = new Set<HostVoiceName>([
  "Charon",
  "Zephyr",
  "Puck",
  "Kore",
  "Fenrir",
]);

function sanitizeSingleHost(
  candidate: Partial<HostPersona> | undefined,
  fallback: HostPersona,
): HostPersona {
  const rawName =
    typeof candidate?.name === "string"
      ? candidate.name.replace(/[\r\n:[\]*`]/g, " ").replace(/\s+/g, " ").trim()
      : "";
  const name = (rawName || fallback.name).slice(0, 24);

  const rawPersona =
    typeof candidate?.persona === "string"
      ? candidate.persona.replace(/[\r\n]/g, " ").replace(/\s+/g, " ").trim()
      : "";
  const persona = (rawPersona || fallback.persona).slice(0, 160);

  const voice = VALID_VOICES.has(candidate?.voice as HostVoiceName)
    ? (candidate?.voice as HostVoiceName)
    : fallback.voice;

  return { name, persona, voice };
}

export function sanitizeHostDuo(raw: unknown): HostDuo {
  const arr = Array.isArray(raw) ? raw : [];
  const hostA = sanitizeSingleHost(
    arr[0] as Partial<HostPersona> | undefined,
    DEFAULT_HOST_DUO[0],
  );
  const hostB = sanitizeSingleHost(
    arr[1] as Partial<HostPersona> | undefined,
    DEFAULT_HOST_DUO[1],
  );

  // Keep both speaker names distinct so multi-speaker TTS & dialogue turns never collide
  if (hostA.name.toLowerCase() === hostB.name.toLowerCase()) {
    hostB.name = `${hostB.name.slice(0, 21)} 2`;
  }

  return [hostA, hostB];
}

export function getVoiceOption(voice: HostVoiceName): HostVoiceOption {
  return (
    HOST_VOICE_OPTIONS.find((opt) => opt.value === voice) ??
    HOST_VOICE_OPTIONS[0]
  );
}
