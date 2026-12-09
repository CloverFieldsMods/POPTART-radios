export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  year: string;
  genre: string;
  art: string | null;
  preview: string | null;
  isLocalFile?: boolean;
  matched?: boolean;
}

export interface PlaylistResponse {
  name: string;
  tracks: Track[];
  sourceNote?: string;
}

export type HostVoiceName = "Charon" | "Zephyr" | "Puck" | "Kore" | "Fenrir";

export interface HostPersona {
  name: string;
  persona: string;
  voice: HostVoiceName;
}

export type HostDuo = [HostPersona, HostPersona];

export interface BanterTurn {
  host: string;
  slot?: "A" | "B";
  text: string;
}

export interface BreakSource {
  title: string;
  url: string;
}

export type BreakKind = "intro" | "break" | "outro";

export interface BreakResponse {
  turns: BanterTurn[];
  audio: string | null;
  mimeType: string | null;
  kind?: BreakKind;
  deepDive?: boolean;
  sources?: BreakSource[];
  ttsError?: string;
  ttsQuotaExceeded?: boolean;
}

export type BanterMode = "every" | "three" | "chill";

export type PlaybackPhase =
  | "idle"
  | "loading-break"
  | "playing-break"
  | "playing-track";
