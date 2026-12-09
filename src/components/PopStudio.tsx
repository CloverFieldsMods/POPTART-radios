import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnimatePresence, Reorder, motion, useReducedMotion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Disc3,
  Download,
  GripVertical,
  ListMusic,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Shuffle,
  SkipForward,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  DEFAULT_AMBIENT_PALETTE,
  extractAlbumPalette,
  type AlbumPalette,
} from "../lib/albumPalette";
import {
  DEFAULT_HOST_DUO,
  getVoiceOption,
  sanitizeHostDuo,
} from "../lib/hosts";
import { vinylSfx } from "../lib/sfx";
import HostSelectorModal from "./HostSelectorModal";
import RetroEqualizerCanvas from "./RetroEqualizerCanvas";
import type {
  BanterMode,
  BanterTurn,
  BreakKind,
  BreakResponse,
  BreakSource,
  HostDuo,
  HostPersona,
  PlaybackPhase,
  PlaylistResponse,
  Track,
} from "../types";

interface CachedBreak {
  turns: BanterTurn[];
  audioUrl: string | null;
  kind?: BreakKind;
  deepDive?: boolean;
  sources?: BreakSource[];
  ttsError?: string;
}

const SAMPLE_SONGS = [
  "Daft Punk - Get Lucky",
  "Fleetwood Mac - Dreams",
  "Frank Ocean - Pink + White",
  "OutKast - Hey Ya!",
  "Sade - Smooth Operator",
  "Tame Impala - The Less I Know the Better",
].join("\n");

const FADE_IN_SECONDS = 2.5;
const FADE_OUT_SECONDS = 3.0;
const SKIP_FADE_MS = 600;
const COMMENTARY_PAUSE_MS = 2000;

function easeCosine(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 0.5 - 0.5 * Math.cos(Math.PI * clamped);
}

function shuffleArray<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function parseFilenameMetadata(filename: string): {
  artist: string;
  title: string;
  line: string;
} {
  const withoutExt = filename.replace(/\.[^/.]+$/, "").replace(/_/g, " ").trim();
  const dashMatch = withoutExt.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dashMatch) {
    const artist = dashMatch[1].trim();
    const title = dashMatch[2].trim();
    return { artist, title, line: `${artist} - ${title}` };
  }
  return {
    artist: "Local Audio",
    title: withoutExt || "Untitled Track",
    line: withoutExt || "Untitled Track",
  };
}

function normalizeMatchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\b(feat|ft|remastered|remaster|radio edit|version)\b/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getActiveTurnIndex(
  turns: BanterTurn[],
  currentTime: number,
  duration: number,
): number {
  if (turns.length === 0) return -1;
  if (!Number.isFinite(duration) || duration <= 0) return 0;

  const progress = Math.min(Math.max(currentTime / duration, 0), 0.9999);
  const totalChars = turns.reduce(
    (sum, turn) => sum + Math.max(turn.text.length, 1),
    0,
  );
  if (totalChars === 0) return 0;

  let accumulated = 0;
  for (let i = 0; i < turns.length; i++) {
    const share = Math.max(turns[i].text.length, 1) / totalChars;
    accumulated += share;
    if (progress < accumulated) {
      return i;
    }
  }
  return turns.length - 1;
}

function base64ToAudioUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || "audio/wav" });
  return URL.createObjectURL(blob);
}

function getPlayableOrderPosition(list: Track[], targetIndex: number): number {
  let count = 0;
  for (let i = 0; i < targetIndex && i < list.length; i++) {
    if (list[i]?.preview) count += 1;
  }
  return count;
}

function shouldPlayBanter(
  trackIndex: number,
  mode: BanterMode,
  list: Track[] = [],
): boolean {
  if (mode === "every") return true;
  if (mode === "three") {
    const orderIdx =
      list.length > 0 ? getPlayableOrderPosition(list, trackIndex) : trackIndex;
    return orderIdx % 3 === 0;
  }
  return false;
}

function shouldUseDeepDive(
  trackIndex: number,
  mode: BanterMode,
  list: Track[] = [],
): boolean {
  if (mode === "three") return true;
  if (mode === "every") {
    const orderIdx =
      list.length > 0 ? getPlayableOrderPosition(list, trackIndex) : trackIndex;
    return orderIdx % 3 === 2;
  }
  return false;
}

function scoreVoiceNaturalness(voice: SpeechSynthesisVoice): number {
  const name = voice.name.toLowerCase();
  let score = 0;

  if (voice.lang.toLowerCase().startsWith("en-us")) score += 8;
  else if (voice.lang.toLowerCase().startsWith("en-gb")) score += 6;
  else if (voice.lang.toLowerCase().startsWith("en")) score += 4;

  const naturalBoosts = [
    "natural",
    "neural",
    "online",
    "enhanced",
    "premium",
    "google",
    "aria",
    "guy",
    "jenny",
    "ava",
    "andrew",
    "emma",
    "brian",
    "samantha",
    "daniel",
    "karen",
    "moira",
    "serena",
    "oliver",
  ];
  for (const kw of naturalBoosts) {
    if (name.includes(kw)) score += 35;
  }

  const roboticPenalties = [
    "espeak",
    "festival",
    "mbrola",
    "fred",
    "albert",
    "bad news",
    "bahh",
    "bells",
    "boing",
    "bubbles",
    "cellos",
    "deranged",
    "good news",
    "hysterical",
    "junior",
    "kathy",
    "organ",
    "princess",
    "ralph",
    "trinoids",
    "whisper",
    "zarvox",
  ];
  for (const kw of roboticPenalties) {
    if (name.includes(kw)) score -= 120;
  }

  if (!voice.localService) score += 12;
  return score;
}

const HOSTS_STORAGE_KEY = "pop-studio-hosts-v1";

function loadSavedHosts(): HostDuo {
  if (typeof window === "undefined") return DEFAULT_HOST_DUO;
  try {
    const raw = window.localStorage.getItem(HOSTS_STORAGE_KEY);
    if (!raw) return DEFAULT_HOST_DUO;
    return sanitizeHostDuo(JSON.parse(raw));
  } catch {
    return DEFAULT_HOST_DUO;
  }
}

function getHostSignature(hosts: HostDuo): string {
  return `${hosts[0].name}:${hosts[0].voice}:${hosts[0].persona}+${hosts[1].name}:${hosts[1].voice}:${hosts[1].persona}`;
}

function resolveTurnSlot(turn: BanterTurn, hosts: HostDuo): "A" | "B" {
  if (turn.slot === "A" || turn.slot === "B") return turn.slot;
  return turn.host.trim().toLowerCase() === hosts[1].name.toLowerCase()
    ? "B"
    : "A";
}

function scoreBrowserVoiceForHost(
  voice: SpeechSynthesisVoice,
  host: HostPersona,
): number {
  let score = scoreVoiceNaturalness(voice);
  const name = voice.name.toLowerCase();
  const option = getVoiceOption(host.voice);
  for (const kw of option.preferredKeywords) {
    if (name.includes(kw)) score += 24;
  }
  return score;
}

function pickNaturalSpeechVoices(
  voices: SpeechSynthesisVoice[],
  hosts: HostDuo,
): {
  voiceA: SpeechSynthesisVoice | null;
  voiceB: SpeechSynthesisVoice | null;
  singleVoice: boolean;
  hasEnglishVoice: boolean;
} {
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
  if (english.length === 0) {
    return {
      voiceA: null,
      voiceB: null,
      singleVoice: true,
      hasEnglishVoice: false,
    };
  }

  const poolA = [...english].sort(
    (a, b) => scoreBrowserVoiceForHost(b, hosts[0]) - scoreBrowserVoiceForHost(a, hosts[0]),
  );
  const voiceA = poolA[0] ?? null;

  const poolB = [...english].sort(
    (a, b) => scoreBrowserVoiceForHost(b, hosts[1]) - scoreBrowserVoiceForHost(a, hosts[1]),
  );
  const voiceB =
    poolB.find((v) => v.voiceURI !== voiceA?.voiceURI) ?? voiceA;

  return {
    voiceA,
    voiceB,
    singleVoice: !voiceA || voiceA.voiceURI === voiceB?.voiceURI,
    hasEnglishVoice: true,
  };
}

async function getLoadedSpeechVoices(): Promise<SpeechSynthesisVoice[]> {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return [];
  }
  const initial = window.speechSynthesis.getVoices();
  if (initial.length > 0) return initial;

  return await new Promise<SpeechSynthesisVoice[]>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      window.speechSynthesis.removeEventListener?.("voiceschanged", onChanged);
      resolve(window.speechSynthesis.getVoices());
    };
    const onChanged = () => finish();
    window.speechSynthesis.addEventListener?.("voiceschanged", onChanged);
    window.setTimeout(finish, 350);
  });
}

function VoiceBars({
  colorClass,
  reducedMotion,
}: {
  colorClass: string;
  reducedMotion: boolean;
}) {
  if (reducedMotion) {
    return null;
  }
  return (
    <span className="inline-flex items-end gap-0.5 h-3" aria-hidden="true">
      {[0, 1, 2, 3].map((bar) => (
        <motion.span
          key={bar}
          className={`w-0.5 rounded-full ${colorClass}`}
          style={{ height: "100%", originY: 1 }}
          animate={{ scaleY: [0.3, 1, 0.45, 0.92, 0.3] }}
          transition={{
            duration: 0.85,
            repeat: Infinity,
            delay: bar * 0.14,
            ease: "easeInOut",
          }}
        />
      ))}
    </span>
  );
}

export default function PopStudio() {
  const prefersReducedMotion = Boolean(useReducedMotion());

  const [songText, setSongText] = useState("");
  const [showName, setShowName] = useState("POP Studio");
  const [tracks, setTracks] = useState<Track[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(0);
  const [phase, setPhase] = useState<PlaybackPhase>("idle");
  const [isPlaying, setIsPlaying] = useState(false);
  const [banterMode, setBanterMode] = useState<BanterMode>("every");
  const [fadeEnabled, setFadeEnabled] = useState(true);
  const [sfxEnabled, setSfxEnabled] = useState(true);
  const [logoFailed, setLogoFailed] = useState(false);
  const [fadeStage, setFadeStage] = useState<"in" | "out" | null>(null);
  const [turns, setTurns] = useState<BanterTurn[]>([]);
  const [hosts, setHosts] = useState<HostDuo>(loadSavedHosts);
  const [isHostModalOpen, setIsHostModalOpen] = useState(false);
  const [breakKind, setBreakKind] = useState<BreakKind>("break");
  const [showCompleted, setShowCompleted] = useState(false);
  const [isDeepDive, setIsDeepDive] = useState(false);
  const [breakSources, setBreakSources] = useState<BreakSource[]>([]);
  const [pauseStage, setPauseStage] = useState<"pre" | "post" | null>(null);
  const [speechTurnIndex, setSpeechTurnIndex] = useState<number | null>(null);
  const [ttsNotice, setTtsNotice] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isBuildingPlaylist, setIsBuildingPlaylist] = useState(false);
  const [studioView, setStudioView] = useState<"input" | "arrange" | "booth">(
    "input",
  );
  const [crateNote, setCrateNote] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failedArtIds, setFailedArtIds] = useState<Record<string, boolean>>({});
  const [albumPalette, setAlbumPalette] = useState<AlbumPalette>(
    DEFAULT_AMBIENT_PALETTE,
  );
  const [exeDownload, setExeDownload] = useState<{
    url: string;
    filename: string;
    sizeBytes?: number;
  } | null>(() => {
    const envUrl = (
      import.meta.env as { VITE_WINDOWS_EXE_URL?: string }
    ).VITE_WINDOWS_EXE_URL?.trim();
    const url =
      envUrl ||
      "https://github.com/CloverFieldsMods/POP-Studio-EXE/releases/download/POP/POP.Studio.exe";
    return { url, filename: "POP.Studio.exe" };
  });
  const isDesktopApp =
    typeof window !== "undefined" &&
    Boolean(
      (window as Window & { popStudioDesktop?: { isDesktop?: boolean } })
        .popStudioDesktop?.isDesktop,
    );

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const matchFileInputRef = useRef<HTMLInputElement | null>(null);
  const turnRefs = useRef<(HTMLDivElement | null)[]>([]);

  const tracksRef = useRef<Track[]>(tracks);
  const turnsRef = useRef<BanterTurn[]>(turns);
  const hostsRef = useRef<HostDuo>(hosts);
  const originalTracksRef = useRef<Track[]>([]);
  const indexRef = useRef<number>(currentIndex);
  const phaseRef = useRef<PlaybackPhase>(phase);
  const breakKindRef = useRef<BreakKind>(breakKind);
  const showNameRef = useRef<string>(showName);
  const modeRef = useRef<BanterMode>(banterMode);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const fadeEnabledRef = useRef<boolean>(fadeEnabled);
  const isSkippingFadeRef = useRef<boolean>(false);
  const skipRafRef = useRef<number | null>(null);
  const volumeRafRef = useRef<number | null>(null);
  const prefetchTimerRef = useRef<number | null>(null);
  const pauseTimerRef = useRef<number | null>(null);
  const pauseResolveRef = useRef<((completed: boolean) => void) | null>(null);
  const speechTimerRef = useRef<number | null>(null);
  const speechPausedRef = useRef<boolean>(false);
  const speechRunIdRef = useRef<number>(0);
  const sessionIdRef = useRef<number>(0);
  const breakCacheRef = useRef<Map<string, Promise<CachedBreak | null>>>(
    new Map(),
  );
  const objectUrlsRef = useRef<string[]>([]);

  tracksRef.current = tracks;
  turnsRef.current = turns;
  hostsRef.current = hosts;
  indexRef.current = currentIndex;
  phaseRef.current = phase;
  breakKindRef.current = breakKind;
  showNameRef.current = showName;
  modeRef.current = banterMode;
  isPlayingRef.current = isPlaying;
  fadeEnabledRef.current = fadeEnabled;

  const [hostA, hostB] = hosts;

  const cancelSkipFade = useCallback(() => {
    if (skipRafRef.current !== null) {
      cancelAnimationFrame(skipRafRef.current);
      skipRafRef.current = null;
    }
    isSkippingFadeRef.current = false;
  }, []);

  const cancelPrefetchTimer = useCallback(() => {
    if (prefetchTimerRef.current !== null) {
      window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
  }, []);

  const cancelCommentaryPause = useCallback(() => {
    if (pauseTimerRef.current !== null) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
    if (pauseResolveRef.current) {
      const resolve = pauseResolveRef.current;
      pauseResolveRef.current = null;
      resolve(false);
    }
    setPauseStage(null);
  }, []);

  const waitCommentaryPause = useCallback(
    (stage: "pre" | "post", ms: number, sessionId: number): Promise<boolean> => {
      cancelCommentaryPause();
      if (ms <= 0) return Promise.resolve(sessionIdRef.current === sessionId);

      setPauseStage(stage);
      return new Promise<boolean>((resolve) => {
        pauseResolveRef.current = resolve;
        pauseTimerRef.current = window.setTimeout(() => {
          pauseTimerRef.current = null;
          pauseResolveRef.current = null;
          setPauseStage(null);
          resolve(sessionIdRef.current === sessionId);
        }, ms);
      });
    },
    [cancelCommentaryPause],
  );

  const cancelBrowserSpeech = useCallback(() => {
    speechRunIdRef.current += 1;
    speechPausedRef.current = false;
    if (speechTimerRef.current !== null) {
      window.clearInterval(speechTimerRef.current);
      speechTimerRef.current = null;
    }
    setSpeechTurnIndex(null);
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore speech synthesis errors
      }
    }
  }, []);

  const revokeAllObjectUrls = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current = [];
  }, []);

  // Pre-warm browser voice list so natural voices are ready if needed
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const warmVoices = () => {
      try {
        window.speechSynthesis.getVoices();
      } catch {
        // Ignore browser speech errors
      }
    };
    warmVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", warmVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.("voiceschanged", warmVoices);
    };
  }, []);

  useEffect(() => {
    if (isDesktopApp) return;
    let cancelled = false;
    fetch("/api/desktop-download")
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            available?: boolean;
            url?: string;
            filename?: string;
            sizeBytes?: number;
          } | null,
        ) => {
          if (cancelled || !data?.available || !data.url) return;
          setExeDownload({
            url: data.url,
            filename: data.filename || "POP-Studio-Setup.exe",
            sizeBytes: data.sizeBytes,
          });
        },
      )
      .catch(() => {
        // Ignore when running purely static without backend
      });
    return () => {
      cancelled = true;
    };
  }, [isDesktopApp]);

  useEffect(() => {
    return () => {
      cancelSkipFade();
      cancelPrefetchTimer();
      cancelCommentaryPause();
      cancelBrowserSpeech();
      if (volumeRafRef.current !== null) {
        cancelAnimationFrame(volumeRafRef.current);
      }
      revokeAllObjectUrls();
    };
  }, [
    cancelBrowserSpeech,
    cancelCommentaryPause,
    cancelPrefetchTimer,
    cancelSkipFade,
    revokeAllObjectUrls,
  ]);

  // Smooth volume envelope loop for fade-in and fade-out during track playback
  useEffect(() => {
    if (volumeRafRef.current !== null) {
      cancelAnimationFrame(volumeRafRef.current);
      volumeRafRef.current = null;
    }

    const tickVolume = () => {
      const audio = audioRef.current;
      if (!audio) return;

      if (phaseRef.current !== "playing-track") {
        if (!isSkippingFadeRef.current) {
          audio.volume = 1;
        }
        setFadeStage(null);
        return;
      }

      if (!isSkippingFadeRef.current) {
        if (!fadeEnabledRef.current) {
          audio.volume = 1;
          setFadeStage(null);
        } else {
          const t = audio.currentTime;
          const d = Number.isFinite(audio.duration) ? audio.duration : 0;

          let fadeIn = 1;
          if (t < FADE_IN_SECONDS) {
            fadeIn = easeCosine(t / FADE_IN_SECONDS);
          }

          let fadeOut = 1;
          if (
            d > FADE_IN_SECONDS + FADE_OUT_SECONDS &&
            d - t <= FADE_OUT_SECONDS
          ) {
            fadeOut = easeCosine(Math.max(0, d - t) / FADE_OUT_SECONDS);
          }

          const targetVolume = Math.max(0, Math.min(1, Math.min(fadeIn, fadeOut)));
          audio.volume = targetVolume;

          if (fadeOut < 0.98) {
            setFadeStage("out");
          } else if (fadeIn < 0.98) {
            setFadeStage("in");
          } else {
            setFadeStage(null);
          }
        }
      }

      if (isPlayingRef.current && phaseRef.current === "playing-track") {
        volumeRafRef.current = requestAnimationFrame(tickVolume);
      }
    };

    if (isPlaying && phase === "playing-track") {
      volumeRafRef.current = requestAnimationFrame(tickVolume);
    } else if (phase === "playing-break" && audioRef.current) {
      audioRef.current.volume = 1;
      setFadeStage(null);
    } else if (!fadeEnabled) {
      if (audioRef.current) {
        audioRef.current.volume = 1;
      }
      setFadeStage(null);
    }

    return () => {
      if (volumeRafRef.current !== null) {
        cancelAnimationFrame(volumeRafRef.current);
        volumeRafRef.current = null;
      }
    };
  }, [isPlaying, phase, fadeEnabled]);

  const activeTurnIndex = useMemo(() => {
    if (phase !== "playing-break") return -1;
    if (speechTurnIndex !== null) return speechTurnIndex;
    return getActiveTurnIndex(turns, currentTime, duration);
  }, [phase, speechTurnIndex, turns, currentTime, duration]);

  const activeHostSlot: "A" | "B" | null = useMemo(() => {
    if (phase !== "playing-break" || activeTurnIndex < 0) return null;
    const turn = turns[activeTurnIndex];
    if (!turn) return null;
    return resolveTurnSlot(turn, hosts);
  }, [phase, turns, activeTurnIndex, hosts]);

  const activeHostName: string | null = useMemo(() => {
    if (activeHostSlot === "A") return hostA.name;
    if (activeHostSlot === "B") return hostB.name;
    return null;
  }, [activeHostSlot, hostA.name, hostB.name]);

  const isOnAir = phase === "playing-break" && isPlaying;
  const isRecordSpinning = phase === "playing-track" && isPlaying;
  const isDiscPulledOut = phase === "playing-track" || phase === "playing-break";

  useEffect(() => {
    if (activeTurnIndex >= 0 && turnRefs.current[activeTurnIndex]) {
      turnRefs.current[activeTurnIndex]?.scrollIntoView({
        behavior: prefersReducedMotion ? "auto" : "smooth",
        block: "nearest",
      });
    }
  }, [activeTurnIndex, prefersReducedMotion]);

  const findNextPlayableIndex = useCallback(
    (startIndex: number, list: Track[] = tracksRef.current): number => {
      for (let i = startIndex; i < list.length; i++) {
        if (list[i]?.preview) {
          return i;
        }
      }
      return -1;
    },
    [],
  );

  const getOrPrefetchBreak = useCallback(
    (
      _sessionId: number,
      targetIndex: number,
      prevTrack: Track | null,
      nextTrack: Track | null,
      deepDive: boolean,
      kind: BreakKind = nextTrack === null ? "outro" : prevTrack === null ? "intro" : "break",
    ): Promise<CachedBreak | null> => {
      const showLabel = showNameRef.current;
      const trackCount = tracksRef.current.length;
      const activeHosts = hostsRef.current;
      const hostSig = getHostSignature(activeHosts);
      const cacheKey = `${hostSig}|${kind}:${showLabel}:${prevTrack?.id ?? "start"}->${nextTrack?.id ?? "end"}:${deepDive ? "deep" : "std"}`;
      const existing = breakCacheRef.current.get(cacheKey);
      if (existing) {
        return existing;
      }

      const promise = (async (): Promise<CachedBreak | null> => {
        try {
          const response = await fetch("/api/break", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              prev: prevTrack,
              next: nextTrack,
              deepDive,
              kind,
              showName: showLabel,
              trackCount,
              trackIndex: targetIndex,
              hosts: activeHosts,
            }),
          });

          const data = (await response.json()) as BreakResponse & {
            error?: string;
          };

          if (!response.ok) {
            breakCacheRef.current.delete(cacheKey);
            return null;
          }

          if (!Array.isArray(data.turns) || data.turns.length === 0) {
            breakCacheRef.current.delete(cacheKey);
            return null;
          }

          let audioUrl: string | null = null;
          if (data.audio && data.mimeType) {
            audioUrl = base64ToAudioUrl(data.audio, data.mimeType);
            objectUrlsRef.current.push(audioUrl);
          }

          return {
            turns: data.turns,
            audioUrl,
            kind: data.kind ?? kind,
            deepDive: data.deepDive,
            sources: data.sources,
            ttsError: data.ttsError,
          };
        } catch {
          breakCacheRef.current.delete(cacheKey);
          return null;
        }
      })();

      breakCacheRef.current.set(cacheKey, promise);
      return promise;
    },
    [],
  );

  const schedulePrefetchUpcomingBreak = useCallback(
    (currentIdx: number, sessionId: number) => {
      cancelPrefetchTimer();
      const list = tracksRef.current;
      const nextIdx = findNextPlayableIndex(currentIdx + 1, list);
      const hostSig = getHostSignature(hostsRef.current);

      if (nextIdx === -1) {
        if (modeRef.current === "chill") return;
        const lastTrack = list[currentIdx] ?? null;
        if (!lastTrack) return;

        const cacheKey = `${hostSig}|outro:${showNameRef.current}:${lastTrack.id}->end:std`;
        if (breakCacheRef.current.has(cacheKey)) return;

        prefetchTimerRef.current = window.setTimeout(() => {
          prefetchTimerRef.current = null;
          if (
            sessionIdRef.current === sessionId &&
            phaseRef.current === "playing-track"
          ) {
            void getOrPrefetchBreak(
              sessionId,
              currentIdx,
              lastTrack,
              null,
              false,
              "outro",
            );
          }
        }, 1_500);
        return;
      }

      if (!shouldPlayBanter(nextIdx, modeRef.current, list)) {
        return;
      }
      const prevTrack = list[currentIdx] ?? null;
      const nextTrack = list[nextIdx];
      if (!nextTrack) return;

      const deepDive = shouldUseDeepDive(nextIdx, modeRef.current, list);
      const cacheKey = `${hostSig}|break:${showNameRef.current}:${prevTrack?.id ?? "start"}->${nextTrack.id}:${deepDive ? "deep" : "std"}`;
      if (breakCacheRef.current.has(cacheKey)) {
        return;
      }

      // Prefetch upcoming break 1.5s into playback so transitions are instant
      prefetchTimerRef.current = window.setTimeout(() => {
        prefetchTimerRef.current = null;
        if (
          sessionIdRef.current === sessionId &&
          phaseRef.current === "playing-track"
        ) {
          void getOrPrefetchBreak(
            sessionId,
            nextIdx,
            prevTrack,
            nextTrack,
            deepDive,
            "break",
          );
        }
      }, 1_500);
    },
    [cancelPrefetchTimer, findNextPlayableIndex, getOrPrefetchBreak],
  );

  // Pre-warm opening Show Intro while user views/arranges the crate so Start the Show launches quickly
  const firstPlayableTrack = useMemo(
    () => tracks.find((t) => Boolean(t.preview)) ?? null,
    [tracks],
  );
  const firstPlayableIndex = useMemo(
    () => tracks.findIndex((t) => Boolean(t.preview)),
    [tracks],
  );

  useEffect(() => {
    if (
      studioView !== "arrange" ||
      banterMode === "chill" ||
      !firstPlayableTrack ||
      firstPlayableIndex < 0
    ) {
      return;
    }

    const activeSession = sessionIdRef.current;
    const deepDive = shouldUseDeepDive(
      firstPlayableIndex,
      banterMode,
      tracks,
    );
    const cacheKey = `${getHostSignature(hosts)}|intro:${showName}:${"start"}->${firstPlayableTrack.id}:${deepDive ? "deep" : "std"}`;
    if (breakCacheRef.current.has(cacheKey)) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (sessionIdRef.current === activeSession) {
        void getOrPrefetchBreak(
          activeSession,
          firstPlayableIndex,
          null,
          firstPlayableTrack,
          deepDive,
          "intro",
        );
      }
    }, 1_800);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    studioView,
    banterMode,
    showName,
    hosts,
    tracks,
    firstPlayableTrack,
    firstPlayableIndex,
    getOrPrefetchBreak,
  ]);

  useEffect(() => {
    if (phaseRef.current === "playing-track") {
      schedulePrefetchUpcomingBreak(indexRef.current, sessionIdRef.current);
    }
  }, [banterMode, schedulePrefetchUpcomingBreak]);

  const playTrackAudio = useCallback(
    async (targetIndex: number) => {
      cancelSkipFade();
      cancelCommentaryPause();
      cancelBrowserSpeech();
      cancelPrefetchTimer();

      const list = tracksRef.current;
      const playableIndex = findNextPlayableIndex(targetIndex, list);
      if (playableIndex === -1) {
        setPhase("idle");
        phaseRef.current = "idle";
        setIsPlaying(false);
        isPlayingRef.current = false;
        setCurrentTime(0);
        setDuration(0);
        setFadeStage(null);
        setNotice("Reached the end of the crate.");
        return;
      }

      const track = list[playableIndex];
      const audio = audioRef.current;
      if (!audio || !track.preview) return;

      setCurrentIndex(playableIndex);
      indexRef.current = playableIndex;
      setPhase("playing-track");
      phaseRef.current = "playing-track";
      setCurrentTime(0);
      setDuration(0);
      setNotice(null);

      audio.volume = fadeEnabledRef.current ? 0 : 1;
      setFadeStage(fadeEnabledRef.current ? "in" : null);
      audio.src = track.preview;
      audio.load();

      try {
        await audio.play();
        vinylSfx.playNeedleDrop();
        setIsPlaying(true);
        isPlayingRef.current = true;
      } catch {
        setIsPlaying(false);
        isPlayingRef.current = false;
      }

      schedulePrefetchUpcomingBreak(playableIndex, sessionIdRef.current);
    },
    [
      cancelBrowserSpeech,
      cancelCommentaryPause,
      cancelPrefetchTimer,
      cancelSkipFade,
      findNextPlayableIndex,
      schedulePrefetchUpcomingBreak,
    ],
  );

  const completeBroadcastCleanly = useCallback(
    async (sessionId: number, playStinger = true) => {
      if (playStinger) {
        setPhase("loading-break");
        phaseRef.current = "loading-break";
        setBreakKind("outro");
        breakKindRef.current = "outro";
        vinylSfx.playShowOutro();
        const ok = await waitCommentaryPause("post", 1500, sessionId);
        if (!ok || sessionIdRef.current !== sessionId) return;
      }

      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.volume = 1;
      }
      setPhase("idle");
      phaseRef.current = "idle";
      setIsPlaying(false);
      isPlayingRef.current = false;
      setCurrentTime(0);
      setDuration(0);
      setFadeStage(null);
      setShowCompleted(true);
      setNotice("Broadcast complete · Thanks for tuning into POP Studio!");
    },
    [waitCommentaryPause],
  );

  const transitionAfterBreak = useCallback(
    async (targetIndex: number, sessionId: number) => {
      if (breakKindRef.current === "outro") {
        await completeBroadcastCleanly(sessionId, true);
        return;
      }
      setPhase("loading-break");
      phaseRef.current = "loading-break";
      const ok = await waitCommentaryPause(
        "post",
        COMMENTARY_PAUSE_MS,
        sessionId,
      );
      if (!ok || sessionIdRef.current !== sessionId) return;
      await playTrackAudio(targetIndex);
    },
    [completeBroadcastCleanly, playTrackAudio, waitCommentaryPause],
  );

  const playBrowserHostedBreak = useCallback(
    async (breakTurns: BanterTurn[], targetIndex: number, sessionId: number) => {
      cancelBrowserSpeech();
      const runId = speechRunIdRef.current;
      speechPausedRef.current = false;

      const totalEstimatedDuration = Math.max(
        breakTurns.reduce(
          (sum, t) => sum + Math.max(2.6, t.text.split(/\s+/).length * 0.48),
          0,
        ),
        6,
      );
      setDuration(totalEstimatedDuration);
      setCurrentTime(0);

      const speechSupported =
        typeof window !== "undefined" && "speechSynthesis" in window;
      const voices = speechSupported ? await getLoadedSpeechVoices() : [];
      if (
        speechRunIdRef.current !== runId ||
        sessionIdRef.current !== sessionId ||
        phaseRef.current !== "playing-break"
      ) {
        return;
      }

      const activeHosts = hostsRef.current;
      const { voiceA, voiceB, singleVoice, hasEnglishVoice } =
        pickNaturalSpeechVoices(voices, activeHosts);

      // Avoid speaking English script with a non-English OS voice (e.g. Dutch nl-NL)
      const canSpeak = speechSupported && hasEnglishVoice;
      if (speechSupported && !hasEnglishVoice) {
        setTtsNotice((prev) =>
          prev
            ? `${prev} No English Windows speech voice found—showing captions instead of non-English speech.`
            : "No English system voice found and studio Gemini TTS is unconfigured—showing live host captions.",
        );
      }

      if (canSpeak) {
        // Give Windows SAPI5 a brief beat after cancel() before starting the first utterance
        await new Promise((r) => window.setTimeout(r, 80));
      }

      let elapsedBeforeTurn = 0;
      for (let i = 0; i < breakTurns.length; i++) {
        if (
          speechRunIdRef.current !== runId ||
          sessionIdRef.current !== sessionId ||
          phaseRef.current !== "playing-break"
        ) {
          return;
        }

        const turn = breakTurns[i];
        const slot = resolveTurnSlot(turn, activeHosts);
        const hostPersona = slot === "A" ? activeHosts[0] : activeHosts[1];
        const voiceOption = getVoiceOption(hostPersona.voice);

        setSpeechTurnIndex(i);
        setCurrentTime(elapsedBeforeTurn);

        const wordCount = Math.max(turn.text.split(/\s+/).length, 3);
        const estimatedMs = Math.max(2400, wordCount * 480);
        const hardMaxMs = Math.max(12_000, wordCount * 950 + 6000);

        await new Promise<void>((resolve) => {
          let settled = false;
          let activeElapsedMs = 0;
          let quietTicks = 0;
          let spokeStarted = false;
          let speechFailed = false;
          let lastTick = performance.now();

          const finish = (cancelledSpeech: boolean) => {
            if (settled) return;
            settled = true;
            if (speechTimerRef.current !== null) {
              window.clearInterval(speechTimerRef.current);
              speechTimerRef.current = null;
            }
            if (cancelledSpeech && canSpeak) {
              try {
                window.speechSynthesis.cancel();
              } catch {
                // Ignore
              }
            }
            resolve();
          };

          if (canSpeak) {
            try {
              // Prevent Chrome stuck-paused speech queue before starting next turn
              window.speechSynthesis.resume();
              const utterance = new SpeechSynthesisUtterance(turn.text);
              const chosenVoice = slot === "A" ? voiceA : voiceB;
              if (chosenVoice) {
                utterance.voice = chosenVoice;
                utterance.lang = chosenVoice.lang || "en-US";
              } else {
                utterance.lang = "en-US";
              }
              utterance.rate = singleVoice
                ? slot === "A"
                  ? 0.96
                  : 1.04
                : Math.max(0.92, Math.min(1.08, voiceOption.browserRate));
              const rawPitch = singleVoice
                ? slot === "A"
                  ? 0.88
                  : 1.15
                : (voiceOption.browserPitch + 1.0) / 2;
              utterance.pitch = Number(
                Math.max(0.85, Math.min(1.18, rawPitch)).toFixed(2),
              );
              utterance.onstart = () => {
                spokeStarted = true;
              };
              utterance.onend = () => finish(false);
              utterance.onerror = () => {
                if (spokeStarted && activeElapsedMs >= 1200) {
                  finish(false);
                } else {
                  speechFailed = true;
                }
              };
              window.speechSynthesis.speak(utterance);
            } catch {
              speechFailed = true;
            }
          }

          speechTimerRef.current = window.setInterval(() => {
            const now = performance.now();
            const dt = now - lastTick;
            lastTick = now;

            if (
              speechRunIdRef.current !== runId ||
              sessionIdRef.current !== sessionId ||
              phaseRef.current !== "playing-break"
            ) {
              finish(true);
              return;
            }

            if (speechPausedRef.current) {
              return;
            }

            activeElapsedMs += dt;
            setCurrentTime(
              Math.min(
                totalEstimatedDuration,
                elapsedBeforeTurn + activeElapsedMs / 1000,
              ),
            );

            if (canSpeak && !speechFailed) {
              if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
                spokeStarted = true;
                quietTicks = 0;
                // Keep Chrome's ~15s TTS engine alive cleanly without cutting words
                if (activeElapsedMs > 0 && activeElapsedMs % 7500 < 300) {
                  try {
                    window.speechSynthesis.resume();
                  } catch {
                    // Ignore
                  }
                }
              } else if (spokeStarted) {
                quietTicks += 1;
                // Confirm silence for ~1.5s before advancing so intra-sentence pauses never cut off
                if (quietTicks >= 6 && activeElapsedMs >= Math.min(2000, estimatedMs * 0.7)) {
                  finish(false);
                  return;
                }
              } else if (activeElapsedMs >= estimatedMs) {
                finish(false);
                return;
              }
            } else if (activeElapsedMs >= estimatedMs) {
              finish(false);
              return;
            }

            if (activeElapsedMs >= hardMaxMs) {
              finish(true);
            }
          }, 250);
        });

        // Wait cleanly while paused before advancing to next turn
        while (
          speechPausedRef.current &&
          speechRunIdRef.current === runId &&
          sessionIdRef.current === sessionId &&
          phaseRef.current === "playing-break"
        ) {
          await new Promise((r) => window.setTimeout(r, 150));
        }

        // Natural studio beat between host turns
        if (
          i < breakTurns.length - 1 &&
          speechRunIdRef.current === runId &&
          sessionIdRef.current === sessionId &&
          phaseRef.current === "playing-break"
        ) {
          await new Promise((r) => window.setTimeout(r, 240));
        }

        elapsedBeforeTurn += estimatedMs / 1000;
      }

      if (
        speechRunIdRef.current === runId &&
        sessionIdRef.current === sessionId &&
        phaseRef.current === "playing-break"
      ) {
        setSpeechTurnIndex(null);
        await transitionAfterBreak(targetIndex, sessionId);
      }
    },
    [cancelBrowserSpeech, transitionAfterBreak],
  );

  const startPlaybackAt = useCallback(
    async (
      requestedIndex: number,
      allowBanter: boolean,
      prevTrack: Track | null,
      explicitList?: Track[],
    ) => {
      cancelSkipFade();
      cancelCommentaryPause();
      cancelBrowserSpeech();
      cancelPrefetchTimer();

      const list = explicitList ?? tracksRef.current;
      const playableIndex = findNextPlayableIndex(requestedIndex, list);
      if (playableIndex === -1) {
        setPhase("idle");
        phaseRef.current = "idle";
        setIsPlaying(false);
        isPlayingRef.current = false;
        setFadeStage(null);
        setNotice(
          "None of the listed songs had a playable audio preview. Try adjusting the titles or upload local audio files.",
        );
        return;
      }

      const nextTrack = list[playableIndex];
      const activeSession = sessionIdRef.current;

      setCurrentIndex(playableIndex);
      indexRef.current = playableIndex;
      setCurrentTime(0);
      setDuration(0);
      setNotice(null);
      setShowCompleted(false);

      const isShowOpening = prevTrack === null;
      const desiredKind: BreakKind = isShowOpening ? "intro" : "break";

      if (
        allowBanter &&
        shouldPlayBanter(playableIndex, modeRef.current, list)
      ) {
        const transitionStart = performance.now();
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
        }
        setPhase("loading-break");
        phaseRef.current = "loading-break";
        setBreakKind(desiredKind);
        breakKindRef.current = desiredKind;
        setTurns([]);
        setIsDeepDive(false);
        setBreakSources([]);
        setTtsNotice(null);
        setFadeStage(null);
        setIsPlaying(true);
        isPlayingRef.current = true;

        // Cue Show Intro jingle on show open, or studio chime between records
        if (isShowOpening) {
          vinylSfx.playShowIntro();
        } else {
          vinylSfx.playRadioChime();
        }

        const deepDive = shouldUseDeepDive(
          playableIndex,
          modeRef.current,
          list,
        );
        const breakData = await getOrPrefetchBreak(
          activeSession,
          playableIndex,
          prevTrack,
          nextTrack,
          deepDive,
          desiredKind,
        );

        if (sessionIdRef.current !== activeSession) {
          return;
        }

        if (breakData) {
          // Ensure at least a 2-second breathing pause after intro jingle or previous track fade-out
          const elapsedMs = performance.now() - transitionStart;
          const remainingPrePause = Math.max(0, COMMENTARY_PAUSE_MS - elapsedMs);
          if (remainingPrePause > 0) {
            const ok = await waitCommentaryPause(
              "pre",
              remainingPrePause,
              activeSession,
            );
            if (!ok || sessionIdRef.current !== activeSession) {
              return;
            }
          }

          setTurns(breakData.turns);
          turnsRef.current = breakData.turns;
          const resolvedKind = breakData.kind ?? desiredKind;
          setBreakKind(resolvedKind);
          breakKindRef.current = resolvedKind;
          setIsDeepDive(Boolean(breakData.deepDive));
          setBreakSources(breakData.sources ?? []);
          setTtsNotice(breakData.ttsError ?? null);
          setPhase("playing-break");
          phaseRef.current = "playing-break";
          setCurrentTime(0);
          setDuration(0);

          if (breakData.audioUrl && audioRef.current) {
            setSpeechTurnIndex(null);
            audioRef.current.volume = 1;
            audioRef.current.src = breakData.audioUrl;
            audioRef.current.load();

            try {
              await audioRef.current.play();
              setIsPlaying(true);
              isPlayingRef.current = true;
              return;
            } catch {
              // Fall back cleanly to browser speech instead of skipping or halting commentary
            }
          }

          setIsPlaying(true);
          isPlayingRef.current = true;
          await playBrowserHostedBreak(
            breakData.turns,
            playableIndex,
            activeSession,
          );
          return;
        }
      } else if (allowBanter && isShowOpening) {
        // Even in Chill mode, open the broadcast with a warm musical Show Intro bumper
        const audio = audioRef.current;
        if (audio) {
          audio.pause();
        }
        setPhase("loading-break");
        phaseRef.current = "loading-break";
        setBreakKind("intro");
        breakKindRef.current = "intro";
        setIsPlaying(true);
        isPlayingRef.current = true;
        vinylSfx.playShowIntro();
        const ok = await waitCommentaryPause("pre", 1450, activeSession);
        if (!ok || sessionIdRef.current !== activeSession) {
          return;
        }
      }

      await playTrackAudio(playableIndex);
    },
    [
      cancelBrowserSpeech,
      cancelCommentaryPause,
      cancelPrefetchTimer,
      cancelSkipFade,
      findNextPlayableIndex,
      getOrPrefetchBreak,
      playBrowserHostedBreak,
      playTrackAudio,
      waitCommentaryPause,
    ],
  );

  const triggerShowOutro = useCallback(
    async (lastTrack: Track | null, sessionId: number) => {
      cancelSkipFade();
      cancelCommentaryPause();
      cancelBrowserSpeech();
      cancelPrefetchTimer();

      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        audio.volume = 1;
      }

      setShowCompleted(false);
      setFadeStage(null);

      if (modeRef.current === "chill") {
        await completeBroadcastCleanly(sessionId, true);
        return;
      }

      const transitionStart = performance.now();
      setPhase("loading-break");
      phaseRef.current = "loading-break";
      setBreakKind("outro");
      breakKindRef.current = "outro";
      setTurns([]);
      setIsDeepDive(false);
      setBreakSources([]);
      setTtsNotice(null);
      setIsPlaying(true);
      isPlayingRef.current = true;

      vinylSfx.playRadioChime();

      const outroData = await getOrPrefetchBreak(
        sessionId,
        indexRef.current,
        lastTrack,
        null,
        false,
        "outro",
      );

      if (sessionIdRef.current !== sessionId) return;

      if (outroData) {
        const elapsedMs = performance.now() - transitionStart;
        const remainingPrePause = Math.max(0, COMMENTARY_PAUSE_MS - elapsedMs);
        if (remainingPrePause > 0) {
          const ok = await waitCommentaryPause("pre", remainingPrePause, sessionId);
          if (!ok || sessionIdRef.current !== sessionId) return;
        }

        setTurns(outroData.turns);
        turnsRef.current = outroData.turns;
        setBreakKind("outro");
        breakKindRef.current = "outro";
        setIsDeepDive(false);
        setBreakSources(outroData.sources ?? []);
        setTtsNotice(outroData.ttsError ?? null);
        setPhase("playing-break");
        phaseRef.current = "playing-break";
        setCurrentTime(0);
        setDuration(0);

        if (outroData.audioUrl && audioRef.current) {
          setSpeechTurnIndex(null);
          audioRef.current.volume = 1;
          audioRef.current.src = outroData.audioUrl;
          audioRef.current.load();

          try {
            await audioRef.current.play();
            setIsPlaying(true);
            isPlayingRef.current = true;
            return;
          } catch {
            // Fall back cleanly to browser voices
          }
        }

        setIsPlaying(true);
        isPlayingRef.current = true;
        await playBrowserHostedBreak(outroData.turns, -1, sessionId);
        return;
      }

      await completeBroadcastCleanly(sessionId, true);
    },
    [
      cancelBrowserSpeech,
      cancelCommentaryPause,
      cancelPrefetchTimer,
      cancelSkipFade,
      completeBroadcastCleanly,
      getOrPrefetchBreak,
      playBrowserHostedBreak,
      waitCommentaryPause,
    ],
  );

  const handleAudioEnded = useCallback(() => {
    cancelSkipFade();
    if (phaseRef.current === "playing-break") {
      void transitionAfterBreak(indexRef.current, sessionIdRef.current);
      return;
    }

    if (phaseRef.current === "playing-track") {
      const prevTrack = tracksRef.current[indexRef.current] ?? null;
      const nextIdx = findNextPlayableIndex(indexRef.current + 1);
      if (nextIdx === -1) {
        void triggerShowOutro(prevTrack, sessionIdRef.current);
        return;
      }
      void startPlaybackAt(nextIdx, true, prevTrack);
    }
  }, [
    cancelSkipFade,
    findNextPlayableIndex,
    startPlaybackAt,
    transitionAfterBreak,
    triggerShowOutro,
  ]);

  const handleAudioError = useCallback(() => {
    cancelSkipFade();
    if (phaseRef.current === "playing-break") {
      if (turnsRef.current.length > 0) {
        void playBrowserHostedBreak(
          turnsRef.current,
          breakKindRef.current === "outro" ? -1 : indexRef.current,
          sessionIdRef.current,
        );
      } else if (breakKindRef.current === "outro") {
        void completeBroadcastCleanly(sessionIdRef.current, true);
      } else {
        void playTrackAudio(indexRef.current);
      }
      return;
    }

    if (phaseRef.current === "playing-track") {
      const nextIdx = findNextPlayableIndex(indexRef.current + 1);
      if (nextIdx !== -1) {
        void startPlaybackAt(
          nextIdx,
          false,
          tracksRef.current[indexRef.current] ?? null,
        );
      } else {
        void triggerShowOutro(
          tracksRef.current[indexRef.current] ?? null,
          sessionIdRef.current,
        );
      }
    }
  }, [
    cancelSkipFade,
    completeBroadcastCleanly,
    findNextPlayableIndex,
    playBrowserHostedBreak,
    playTrackAudio,
    startPlaybackAt,
    triggerShowOutro,
  ]);

  const handleTogglePlayPause = useCallback(async () => {
    if (tracksRef.current.length === 0) return;
    const audio = audioRef.current;

    if (phaseRef.current === "idle") {
      const startIdx = showCompleted ? 0 : indexRef.current || 0;
      await startPlaybackAt(startIdx, true, null);
      return;
    }

    if (phaseRef.current === "loading-break") return;

    // Pause/Resume cleanly during browser-voice commentary without skipping lines
    if (phaseRef.current === "playing-break" && speechTurnIndex !== null) {
      if (isPlayingRef.current) {
        speechPausedRef.current = true;
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
          try {
            window.speechSynthesis.pause();
          } catch {
            // Ignore
          }
        }
        setIsPlaying(false);
        isPlayingRef.current = false;
      } else {
        speechPausedRef.current = false;
        if (typeof window !== "undefined" && "speechSynthesis" in window) {
          try {
            window.speechSynthesis.resume();
          } catch {
            // Ignore
          }
        }
        setIsPlaying(true);
        isPlayingRef.current = true;
      }
      return;
    }

    if (!audio?.src) {
      const startIdx = showCompleted ? 0 : indexRef.current || 0;
      await startPlaybackAt(startIdx, true, null);
      return;
    }

    if (isPlayingRef.current) {
      cancelSkipFade();
      audio.pause();
      vinylSfx.playTonearmLift();
      setIsPlaying(false);
      isPlayingRef.current = false;
    } else {
      try {
        await audio.play();
        if (phaseRef.current === "playing-track") {
          vinylSfx.playNeedleDrop();
        }
        setIsPlaying(true);
        isPlayingRef.current = true;
      } catch {
        setIsPlaying(false);
        isPlayingRef.current = false;
      }
    }
  }, [cancelSkipFade, showCompleted, speechTurnIndex, startPlaybackAt]);

  const advanceToNextFromSkip = useCallback(() => {
    const prevTrack = tracksRef.current[indexRef.current] ?? null;
    const nextIdx = findNextPlayableIndex(indexRef.current + 1);
    if (nextIdx === -1) {
      void triggerShowOutro(prevTrack, sessionIdRef.current);
      return;
    }
    void startPlaybackAt(nextIdx, true, prevTrack);
  }, [findNextPlayableIndex, startPlaybackAt, triggerShowOutro]);

  const handleSkip = useCallback(() => {
    if (tracksRef.current.length === 0) return;
    vinylSfx.playTonearmLift();

    if (
      phaseRef.current === "loading-break" ||
      phaseRef.current === "playing-break"
    ) {
      sessionIdRef.current += 1;
      cancelCommentaryPause();
      cancelBrowserSpeech();
      if (breakKindRef.current === "outro") {
        void completeBroadcastCleanly(sessionIdRef.current, false);
        return;
      }
      void playTrackAudio(indexRef.current);
      return;
    }

    // If user clicks skip again mid-fade, advance right away
    if (isSkippingFadeRef.current) {
      cancelSkipFade();
      advanceToNextFromSkip();
      return;
    }

    const audio = audioRef.current;
    if (
      fadeEnabledRef.current &&
      audio &&
      phaseRef.current === "playing-track" &&
      isPlayingRef.current &&
      audio.volume > 0.05
    ) {
      isSkippingFadeRef.current = true;
      setFadeStage("out");
      const startVol = audio.volume;
      const startTime = performance.now();

      const stepFadeOut = (now: number) => {
        if (!isSkippingFadeRef.current || !audioRef.current) return;
        const progress = Math.min(1, (now - startTime) / SKIP_FADE_MS);
        audioRef.current.volume = Math.max(
          0,
          startVol * (1 - easeCosine(progress)),
        );
        if (progress < 1) {
          skipRafRef.current = requestAnimationFrame(stepFadeOut);
        } else {
          skipRafRef.current = null;
          isSkippingFadeRef.current = false;
          advanceToNextFromSkip();
        }
      };

      skipRafRef.current = requestAnimationFrame(stepFadeOut);
      return;
    }

    advanceToNextFromSkip();
  }, [
    advanceToNextFromSkip,
    cancelBrowserSpeech,
    cancelCommentaryPause,
    cancelSkipFade,
    completeBroadcastCleanly,
    playTrackAudio,
  ]);

  const handleJumpToTrack = useCallback(
    (targetIndex: number) => {
      if (!tracksRef.current[targetIndex]) return;
      const prevTrack = tracksRef.current[indexRef.current] ?? null;
      sessionIdRef.current += 1;
      cancelCommentaryPause();
      cancelBrowserSpeech();
      void startPlaybackAt(targetIndex, true, prevTrack);
    },
    [cancelBrowserSpeech, cancelCommentaryPause, startPlaybackAt],
  );

  const handleReorderStagedTracks = useCallback((reordered: Track[]) => {
    setTracks(reordered);
    tracksRef.current = reordered;
  }, []);

  const handleShuffleStagedTracks = useCallback(() => {
    const list = tracksRef.current;
    if (list.length <= 1) return;
    vinylSfx.playCrateShuffle();
    const shuffled = shuffleArray(list);
    setTracks(shuffled);
    tracksRef.current = shuffled;
  }, []);

  const handleResetStagedOrder = useCallback(() => {
    const original = originalTracksRef.current;
    if (original.length === 0) return;
    vinylSfx.playSoftSwitch();
    const restored = [...original];
    setTracks(restored);
    tracksRef.current = restored;
  }, []);

  const handleMoveStagedTrack = useCallback(
    (fromIndex: number, direction: -1 | 1) => {
      const list = tracksRef.current;
      const toIndex = fromIndex + direction;
      if (toIndex < 0 || toIndex >= list.length) return;
      vinylSfx.playSoftSwitch();
      const copy = [...list];
      const [moved] = copy.splice(fromIndex, 1);
      copy.splice(toIndex, 0, moved);
      setTracks(copy);
      tracksRef.current = copy;
    },
    [],
  );

  const handleRemoveStagedTrack = useCallback((removeIndex: number) => {
    const list = tracksRef.current;
    if (list.length <= 1) return;
    vinylSfx.playSoftSwitch();
    const next = list.filter((_, idx) => idx !== removeIndex);
    setTracks(next);
    tracksRef.current = next;
  }, []);

  const handleLaunchRadioFromCrate = useCallback(async () => {
    const list = tracksRef.current;
    if (list.length === 0) return;
    sessionIdRef.current += 1;
    setNotice(null);
    setShowCompleted(false);
    setBreakKind("intro");
    breakKindRef.current = "intro";
    setTurns([]);
    setIsDeepDive(false);
    setBreakSources([]);
    setTtsNotice(null);
    setCurrentIndex(0);
    indexRef.current = 0;
    setStudioView("booth");
    await startPlaybackAt(0, true, null, list);
  }, [startPlaybackAt]);

  const handleApplyHosts = useCallback(
    (nextHosts: HostDuo) => {
      const sanitized = sanitizeHostDuo(nextHosts);
      vinylSfx.playSoftSwitch();
      setHosts(sanitized);
      hostsRef.current = sanitized;
      try {
        window.localStorage.setItem(
          HOSTS_STORAGE_KEY,
          JSON.stringify(sanitized),
        );
      } catch {
        // Ignore storage errors
      }
      breakCacheRef.current.clear();
      cancelPrefetchTimer();
      setIsHostModalOpen(false);
      if (phaseRef.current === "playing-track") {
        schedulePrefetchUpcomingBreak(indexRef.current, sessionIdRef.current);
      }
    },
    [cancelPrefetchTimer, schedulePrefetchUpcomingBreak],
  );

  const handleReturnToCrate = useCallback(() => {
    vinylSfx.playSoftSwitch();
    sessionIdRef.current += 1;
    cancelSkipFade();
    cancelCommentaryPause();
    cancelPrefetchTimer();
    cancelBrowserSpeech();
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
    }
    setPhase("idle");
    phaseRef.current = "idle";
    setIsPlaying(false);
    isPlayingRef.current = false;
    setCurrentTime(0);
    setDuration(0);
    setFadeStage(null);
    setShowCompleted(false);
    setNotice(null);
    setStudioView("arrange");
  }, [cancelBrowserSpeech, cancelCommentaryPause, cancelPrefetchTimer, cancelSkipFade]);

  const handleBuildPlaylist = useCallback(
    async (customText?: string) => {
      const textToUse = (customText ?? songText).trim();
      if (!textToUse) {
        setNotice("Paste at least one song or upload audio files to begin.");
        return;
      }

      setIsBuildingPlaylist(true);
      setNotice(null);

      try {
        const response = await fetch("/api/playlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: textToUse }),
        });

        const data = (await response.json()) as PlaylistResponse & {
          error?: string;
        };

        if (!response.ok || !Array.isArray(data.tracks)) {
          throw new Error(data.error || "Could not load playlist.");
        }

        cancelSkipFade();
        cancelPrefetchTimer();
        cancelBrowserSpeech();
        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current.removeAttribute("src");
        }
        revokeAllObjectUrls();
        breakCacheRef.current.clear();
        sessionIdRef.current += 1;

        originalTracksRef.current = data.tracks;
        setShowName(data.name || "POP Studio");
        setCrateNote(data.sourceNote ?? null);
        setTracks(data.tracks);
        tracksRef.current = data.tracks;
        setCurrentIndex(0);
        indexRef.current = 0;
        setPhase("idle");
        phaseRef.current = "idle";
        setIsPlaying(false);
        isPlayingRef.current = false;
        setFailedArtIds({});
        setTurns([]);
        setTtsNotice(null);
        setStudioView("arrange");
        vinylSfx.playCrateShuffle();
      } catch (error) {
        setNotice(
          error instanceof Error ? error.message : "Failed to load playlist.",
        );
      } finally {
        setIsBuildingPlaylist(false);
      }
    },
    [
      cancelBrowserSpeech,
      cancelPrefetchTimer,
      cancelSkipFade,
      revokeAllObjectUrls,
      songText,
    ],
  );

  const handleFileUpload = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length === 0) return;

      const sortedFiles = [...files]
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, {
            numeric: true,
            sensitivity: "base",
          }),
        )
        .slice(0, 50);

      setIsBuildingPlaylist(true);
      setNotice(null);

      cancelSkipFade();
      cancelPrefetchTimer();
      cancelBrowserSpeech();
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
      }
      revokeAllObjectUrls();
      breakCacheRef.current.clear();
      sessionIdRef.current += 1;

      const parsedEntries = sortedFiles.map((file) => {
        const meta = parseFilenameMetadata(file.name);
        const localUrl = URL.createObjectURL(file);
        objectUrlsRef.current.push(localUrl);
        return { file, meta, localUrl };
      });

      let enrichedTracks: Track[] = parsedEntries.map((entry, idx) => ({
        id: `local-${idx}-${entry.file.name}`,
        title: entry.meta.title,
        artist: entry.meta.artist,
        album: "Local Upload",
        year: "",
        genre: "",
        art: null,
        preview: entry.localUrl,
        isLocalFile: true,
        matched: false,
      }));

      let resolvedName = "Local Vinyl Session";
      try {
        const lookupText = parsedEntries.map((e) => e.meta.line).join("\n");
        const response = await fetch("/api/playlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: lookupText }),
        });

        if (response.ok) {
          const data = (await response.json()) as PlaylistResponse;
          if (data.name) resolvedName = data.name;
          if (Array.isArray(data.tracks) && data.tracks.length > 0) {
            enrichedTracks = parsedEntries.map((entry, idx) => {
              const matched = data.tracks[idx];
              return {
                id: matched?.id
                  ? `local-${matched.id}-${idx}`
                  : `local-${idx}`,
                title: matched?.matched ? matched.title : entry.meta.title,
                artist: matched?.matched ? matched.artist : entry.meta.artist,
                album: matched?.album || "Local Upload",
                year: matched?.year || "",
                genre: matched?.genre || "",
                art: matched?.art ?? null,
                preview: entry.localUrl,
                isLocalFile: true,
                matched: matched?.matched ?? false,
              };
            });
          }
        }
      } catch {
        // Keep local parsed metadata if artwork lookup fails
      }

      originalTracksRef.current = enrichedTracks;
      setShowName(resolvedName);
      setCrateNote(null);
      setTracks(enrichedTracks);
      tracksRef.current = enrichedTracks;
      setCurrentIndex(0);
      indexRef.current = 0;
      setPhase("idle");
      phaseRef.current = "idle";
      setIsPlaying(false);
      isPlayingRef.current = false;
      setFailedArtIds({});
      setTurns([]);
      setTtsNotice(null);
      setIsBuildingPlaylist(false);
      setStudioView("arrange");
      vinylSfx.playCrateShuffle();
    },
    [
      cancelBrowserSpeech,
      cancelPrefetchTimer,
      cancelSkipFade,
      revokeAllObjectUrls,
    ],
  );

  const handleMatchLocalFiles = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length === 0 || tracksRef.current.length === 0) return;

      const parsedFiles = files.map((file) => {
        const meta = parseFilenameMetadata(file.name);
        return {
          file,
          normTitle: normalizeMatchText(meta.title),
          normArtist: normalizeMatchText(meta.artist),
          normFull: normalizeMatchText(file.name.replace(/\.[^/.]+$/, "").replace(/_/g, " ")),
        };
      });

      const usedFiles = new Set<number>();
      let matchedCount = 0;

      const upgradeList = (list: Track[]) =>
        list.map((track) => {
          const targetTitle = normalizeMatchText(track.title);
          const targetArtist = normalizeMatchText(track.artist);
          if (!targetTitle) return track;

          let bestIdx = -1;
          let bestScore = 0;

          for (let i = 0; i < parsedFiles.length; i++) {
            if (usedFiles.has(i)) continue;
            const candidate = parsedFiles[i];
            let score = 0;

            if (candidate.normTitle === targetTitle) {
              score += 10;
            } else if (
              candidate.normTitle.includes(targetTitle) ||
              targetTitle.includes(candidate.normTitle) ||
              candidate.normFull.includes(targetTitle)
            ) {
              score += 6;
            }

            if (
              score > 0 &&
              targetArtist &&
              (candidate.normArtist === targetArtist ||
                candidate.normFull.includes(targetArtist) ||
                targetArtist.includes(candidate.normArtist))
            ) {
              score += 5;
            }

            if (score > bestScore) {
              bestScore = score;
              bestIdx = i;
            }
          }

          if (bestIdx !== -1 && bestScore >= 6) {
            usedFiles.add(bestIdx);
            matchedCount += 1;
            const localUrl = URL.createObjectURL(parsedFiles[bestIdx].file);
            objectUrlsRef.current.push(localUrl);
            return {
              ...track,
              preview: localUrl,
              isLocalFile: true,
              matched: true,
            };
          }

          return track;
        });

      const updatedTracks = upgradeList(tracksRef.current);
      if (matchedCount > 0) {
        const upgradedIdMap = new Map(
          updatedTracks
            .filter((t) => t.isLocalFile)
            .map((t) => [t.id, t.preview] as const),
        );
        originalTracksRef.current = originalTracksRef.current.map((t) => {
          const localPreview = upgradedIdMap.get(t.id);
          return localPreview
            ? { ...t, preview: localPreview, isLocalFile: true, matched: true }
            : t;
        });
        setTracks(updatedTracks);
        tracksRef.current = updatedTracks;
        vinylSfx.playCrateShuffle();
        setNotice(
          `Matched ${matchedCount} ${matchedCount === 1 ? "track" : "tracks"} to full local audio files.`,
        );
      } else {
        setNotice(
          "No matching song filenames were found in this crate. Name files like 'Artist - Title.mp3' to match them.",
        );
      }
    },
    [],
  );

  const handleSeek = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const audio = audioRef.current;
    if (!audio || phaseRef.current !== "playing-track") return;
    const nextTime = Number(event.target.value);
    if (Number.isFinite(nextTime)) {
      audio.currentTime = nextTime;
      setCurrentTime(nextTime);
    }
  }, []);

  const lineCount = useMemo(() => {
    return songText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0).length;
  }, [songText]);

  const currentTrack = tracks[currentIndex] ?? null;

  const upNextTracks = useMemo(() => {
    return tracks
      .map((track, idx) => ({ track, idx }))
      .slice(currentIndex + 1, currentIndex + 9);
  }, [tracks, currentIndex]);

  const statusLine = useMemo(() => {
    if (phase === "loading-break") {
      if (breakKind === "intro") {
        if (pauseStage === "pre") {
          return "Show Intro · Tuning into POP Studio…";
        }
        if (pauseStage === "post") {
          return "Dropping the opening needle…";
        }
        return `${hostA.name} and ${hostB.name} are opening the show…`;
      }
      if (breakKind === "outro") {
        if (pauseStage === "pre") {
          return "Show Outro · Cueing the sign-off mics…";
        }
        if (pauseStage === "post") {
          return "Signing off POP Studio…";
        }
        return `${hostA.name} and ${hostB.name} are wrapping up the show…`;
      }
      if (pauseStage === "pre") {
        return "Cueing the studio mics…";
      }
      if (pauseStage === "post") {
        return "Dropping the needle next…";
      }
      return "The hosts are getting their notes together…";
    }
    if (phase === "playing-break") {
      if (breakKind === "intro") return "Hosts talking · Show Intro";
      if (breakKind === "outro") return "Hosts talking · Show Outro";
      return "Hosts talking";
    }
    if (phase === "playing-track") {
      const base = currentTrack?.isLocalFile
        ? "Playing your file"
        : "Playing 30-second preview";
      if (fadeStage === "in") return `${base} · Fading in`;
      if (fadeStage === "out") return `${base} · Fading out`;
      return base;
    }
    return "Needle resting";
  }, [phase, breakKind, pauseStage, currentTrack, fadeStage, hostA.name, hostB.name]);

  const glowColor =
    activeHostSlot === "A"
      ? "rgba(255, 182, 120, 0.65)"
      : activeHostSlot === "B"
        ? "rgba(130, 240, 200, 0.65)"
        : isRecordSpinning || studioView === "booth"
          ? albumPalette.glow
          : DEFAULT_AMBIENT_PALETTE.glow;

  const subtitleParts = useMemo(() => {
    if (!currentTrack) return "";
    const parts: string[] = [currentTrack.artist];
    if (currentTrack.album) {
      const albumWithYear = currentTrack.year
        ? `${currentTrack.album} (${currentTrack.year})`
        : currentTrack.album;
      parts.push(albumWithYear);
    } else if (currentTrack.year) {
      parts.push(`(${currentTrack.year})`);
    }
    return parts.join(" · ");
  }, [currentTrack]);

  const progressPercent =
    duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;

  const hasArt = Boolean(currentTrack?.art && !failedArtIds[currentTrack.id]);

  // Extract real ambient colors directly from the current playing song's album cover
  useEffect(() => {
    let cancelled = false;

    if (studioView !== "booth" || !currentTrack?.art || failedArtIds[currentTrack.id]) {
      setAlbumPalette(DEFAULT_AMBIENT_PALETTE);
      return;
    }

    void extractAlbumPalette(currentTrack.art).then((nextPalette) => {
      if (!cancelled) {
        setAlbumPalette(nextPalette);
      }
    });

    // Warm the next track's palette in background for instant transitions
    const nextArt = tracks[currentIndex + 1]?.art;
    if (nextArt) {
      void extractAlbumPalette(nextArt);
    }

    return () => {
      cancelled = true;
    };
  }, [studioView, currentTrack?.id, currentTrack?.art, failedArtIds, tracks, currentIndex]);

  // Sync extracted album cover ambient tokens onto CSS custom properties & data-ambient attribute
  useEffect(() => {
    const rootEl = document.documentElement;
    rootEl.dataset.ambient = albumPalette.isDarkAmbient ? "dark" : "light";
    const root = rootEl.style;
    root.setProperty("--ps-canvas", albumPalette.canvas);
    root.setProperty("--ps-cloud-1", albumPalette.cloud1);
    root.setProperty("--ps-cloud-2", albumPalette.cloud2);
    root.setProperty("--ps-cloud-3", albumPalette.cloud3);
    root.setProperty("--ps-ink", albumPalette.ink);
    root.setProperty("--ps-muted", albumPalette.muted);
    root.setProperty("--ps-accent", albumPalette.accent);
    root.setProperty("--ps-accent-hover", albumPalette.accentHover);
    root.setProperty("--ps-accent-border", albumPalette.accentBorder);
    root.setProperty("--ps-accent-ink", albumPalette.accentInk);
    root.setProperty("--ps-accent-2", albumPalette.accent2);
    root.setProperty("--ps-accent-2-border", albumPalette.accent2Border);
    root.setProperty("--ps-accent-2-ink", albumPalette.accent2Ink);
    root.setProperty("--ps-border", albumPalette.border);
    root.setProperty("--ps-glow", albumPalette.glow);
    root.setProperty("--ps-shadow", albumPalette.shadow);
    root.setProperty("--ps-progress-from", albumPalette.progressFrom);
    root.setProperty("--ps-progress-via", albumPalette.progressVia);
    root.setProperty("--ps-progress-to", albumPalette.progressTo);
  }, [albumPalette]);

  return (
    <div className="min-h-screen bg-[var(--ps-canvas)] text-[var(--ps-ink)] theme-transition flex flex-col relative overflow-x-hidden">
      {/* Full-Bleed Cover-Matched Ambient Backdrop & Drifting Glow Orbs */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 overflow-hidden"
      >
        {studioView === "booth" && hasArt && currentTrack?.art && (
          <>
            <img
              src={currentTrack.art}
              alt=""
              referrerPolicy="no-referrer"
              className={
                albumPalette.isDarkAmbient
                  ? "absolute inset-0 w-full h-full object-cover scale-125 blur-[92px] saturate-150 opacity-55 transition-opacity duration-700"
                  : "absolute inset-0 w-full h-full object-cover scale-125 blur-[90px] saturate-140 opacity-45 transition-opacity duration-700"
              }
            />
            {albumPalette.isDarkAmbient && (
              <div className="absolute inset-0 bg-black/22" />
            )}
          </>
        )}
        <motion.div
          className="absolute -top-28 -left-24 w-[520px] h-[520px] rounded-full bg-[var(--ps-cloud-1)] blur-3xl theme-transition"
          animate={
            prefersReducedMotion
              ? undefined
              : { x: [0, 28, 0], y: [0, 18, 0], scale: [1, 1.05, 1] }
          }
          transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
        />
        <motion.div
          className="absolute top-1/5 -right-32 w-[540px] h-[540px] rounded-full bg-[var(--ps-cloud-2)] blur-3xl theme-transition"
          animate={
            prefersReducedMotion
              ? undefined
              : { x: [0, -24, 0], y: [0, 22, 0], scale: [1, 1.06, 1] }
          }
          transition={{ duration: 22, repeat: Infinity, ease: "easeInOut" }}
        />
        <motion.div
          className="absolute -bottom-24 left-1/4 w-[500px] h-[500px] rounded-full bg-[var(--ps-cloud-3)] blur-3xl theme-transition"
          animate={
            prefersReducedMotion
              ? undefined
              : { x: [0, 20, 0], y: [0, -18, 0] }
          }
          transition={{ duration: 20, repeat: Infinity, ease: "easeInOut" }}
        />
      </div>

      <audio
        ref={audioRef}
        preload="auto"
        onTimeUpdate={() => {
          const audio = audioRef.current;
          if (audio) setCurrentTime(audio.currentTime);
        }}
        onLoadedMetadata={() => {
          const audio = audioRef.current;
          if (audio && Number.isFinite(audio.duration)) {
            setDuration(audio.duration);
          }
        }}
        onDurationChange={() => {
          const audio = audioRef.current;
          if (audio && Number.isFinite(audio.duration)) {
            setDuration(audio.duration);
          }
        }}
        onEnded={handleAudioEnded}
        onError={handleAudioError}
      />

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".mp3,.m4a,.wav,.flac,.ogg,audio/*"
        onChange={handleFileUpload}
        className="sr-only"
        aria-label="Upload MP3 or audio files"
      />

      <input
        ref={matchFileInputRef}
        type="file"
        multiple
        accept=".mp3,.m4a,.wav,.flac,.ogg,audio/*"
        onChange={handleMatchLocalFiles}
        className="sr-only"
        aria-label="Match local audio files to crate tracks"
      />

      {/* Liquid Glass Header */}
      <header className="relative z-20 border-b liquid-glass-bar">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8">
          <div className="flex items-center gap-3 shrink-0">
            <div className="w-9 h-9 rounded-xl border border-white/60 bg-white/40 overflow-hidden shadow-xs shrink-0 flex items-center justify-center">
              {!logoFailed ? (
                <img
                  src="/src/assets/images/pop_studio_vinyl_logo_1796832504922.jpg"
                  alt="POP Studio retro vinyl logo"
                  referrerPolicy="no-referrer"
                  onError={() => setLogoFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3
                  className="w-5 h-5 text-[var(--ps-muted)]"
                  aria-hidden="true"
                />
              )}
            </div>
            <span className="font-display text-xl font-bold tracking-tight text-[var(--ps-ink)] whitespace-nowrap shrink-0">
              POP Studio
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => {
                vinylSfx.playSoftSwitch();
                setIsHostModalOpen(true);
              }}
              aria-label={`Change commenters, currently ${hostA.name} and ${hostB.name}`}
              className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[var(--ps-ink)] liquid-glass-control rounded-lg whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
            >
              <Users className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="max-w-[130px] sm:max-w-none truncate">
                {hostA.name} &amp; {hostB.name}
              </span>
            </button>

            <button
              type="button"
              aria-pressed={sfxEnabled}
              aria-label={
                sfxEnabled
                  ? "Vinyl sound effects enabled"
                  : "Vinyl sound effects muted"
              }
              onClick={() => {
                const next = !sfxEnabled;
                setSfxEnabled(next);
                vinylSfx.setEnabled(next);
                if (next) vinylSfx.playSoftSwitch();
              }}
              className={
                sfxEnabled
                  ? "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[var(--ps-ink)] liquid-glass-control rounded-lg whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  : "inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[var(--ps-muted)] liquid-glass-subtle rounded-lg hover:text-[var(--ps-ink)] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
              }
            >
              {sfxEnabled ? (
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              ) : (
                <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">SFX</span>
            </button>

            {!isDesktopApp && exeDownload && (
              <a
                href={exeDownload.url}
                download={exeDownload.filename}
                target="_blank"
                rel="noopener noreferrer"
                title={
                  exeDownload.sizeBytes
                    ? `Download ${exeDownload.filename} (${Math.round(exeDownload.sizeBytes / (1024 * 1024))} MB)`
                    : `Download ${exeDownload.filename}`
                }
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[var(--ps-ink)] liquid-glass-control rounded-lg whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Download now</span>
              </a>
            )}

            {studioView === "booth" && tracks.length > 0 && (
              <button
                type="button"
                onClick={handleReturnToCrate}
                className="px-3.5 py-1.5 text-sm font-medium text-[var(--ps-ink)] liquid-glass-control rounded-lg whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
              >
                Edit crate
              </button>
            )}

            <div
              role="status"
              aria-live="polite"
              className={
                isOnAir
                  ? "flex items-center gap-2.5 px-3 py-1.5 rounded-lg border border-rose-200/75 bg-rose-500/20 backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.4)] whitespace-nowrap shrink-0 transition-colors"
                  : "flex items-center gap-2.5 px-3 py-1.5 rounded-lg liquid-glass-subtle whitespace-nowrap shrink-0 transition-colors"
              }
            >
              <span
                aria-hidden="true"
                className={
                  isOnAir
                    ? "w-2.5 h-2.5 rounded-full bg-[#FB7185] shadow-[0_0_12px_rgba(251,113,133,0.85)] transition-all duration-200"
                    : "w-2.5 h-2.5 rounded-full bg-current opacity-35 transition-all duration-200"
                }
              />
              <span
                className={
                  isOnAir
                    ? albumPalette.isDarkAmbient
                      ? "text-xs font-semibold tracking-wide text-rose-100"
                      : "text-xs font-semibold tracking-wide text-[#9D174D]"
                    : "text-xs font-medium tracking-wide text-[var(--ps-muted)]"
                }
              >
                {isOnAir ? "On air" : "Off air"}
              </span>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 flex-1 max-w-[1200px] w-full mx-auto px-5 sm:px-8 py-8 pb-32">
        <AnimatePresence mode="wait">
          {studioView === "input" ? (
            <motion.section
              key="setup-crate"
              aria-label="Playlist setup"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -10 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="max-w-3xl mx-auto pt-4 sm:pt-8"
            >
              <div className="flex items-center justify-between gap-6 mb-7">
                <div>
                  <h1 className="font-display text-3xl sm:text-5xl font-semibold tracking-tight text-[var(--ps-ink)] leading-[1.12] [text-wrap:balance]">
                    Paste your songs and {hostA.name} and {hostB.name} will host it.
                  </h1>
                  <button
                    type="button"
                    onClick={() => {
                      vinylSfx.playSoftSwitch();
                      setIsHostModalOpen(true);
                    }}
                    className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl liquid-glass-control text-xs font-medium text-[var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    <Users className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Change commenters</span>
                  </button>
                </div>

                <div
                  aria-hidden="true"
                  className="hidden sm:flex relative w-24 h-24 shrink-0 items-center justify-center"
                >
                  <div className="relative w-24 h-24 rounded-full vinyl-disc-realistic vinyl-rotor flex items-center justify-center">
                    <div className="w-8 h-8 rounded-full bg-gradient-to-br from-[#FFD7BA] via-[#FFD4E2] to-[#C7F5E4] flex items-center justify-center border border-white/80 shadow-inner relative">
                      <div className="w-1.5 h-1.5 rounded-full bg-[#2A213B] ring-1 ring-white/70" />
                    </div>
                  </div>
                  <div className="pointer-events-none absolute inset-0 rounded-full vinyl-specular-overlay" />
                </div>
              </div>

              <div className="liquid-glass-surface rounded-3xl p-6 sm:p-8 space-y-6">
                <div>
                  <div className="flex items-center justify-between gap-4 mb-2.5">
                    <label
                      htmlFor="playlist-textarea"
                      className="text-sm font-medium text-[var(--ps-ink)]"
                    >
                      Songs or Spotify / Apple Music Links (one per line)
                    </label>
                    <span className="text-xs font-mono tabular-nums text-[var(--ps-muted)]">
                      {Math.min(lineCount, 50)} / 50 lines
                    </span>
                  </div>

                  <textarea
                    id="playlist-textarea"
                    rows={8}
                    value={songText}
                    onChange={(e) => setSongText(e.target.value)}
                    placeholder="Daft Punk - Get Lucky&#10;https://open.spotify.com/playlist/...&#10;https://music.apple.com/us/playlist/..."
                    className="w-full rounded-2xl liquid-glass-subtle px-4 py-3 text-sm sm:text-base text-[var(--ps-ink)] placeholder:text-[var(--ps-muted)]/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA] studio-scroll resize-y"
                  />
                  <p className="mt-2 text-xs text-[var(--ps-muted)]">
                    Paste &ldquo;Artist - Title&rdquo; lines or public Spotify / Apple Music playlist, album, and track links (plays 30-second previews).
                  </p>
                  {lineCount > 50 && (
                    <p className="mt-1.5 text-xs text-[#9A4D1A]">
                      Only the first 50 lines will be queued for this pressing.
                    </p>
                  )}
                </div>

                {notice && (
                  <div
                    role="alert"
                    className="rounded-xl border border-white/70 bg-[#FFE8D6]/85 backdrop-blur-md px-4 py-3 text-sm text-[#7C3F12]"
                  >
                    {notice}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <motion.button
                    type="button"
                    whileHover={prefersReducedMotion ? undefined : { y: -1 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                    disabled={isBuildingPlaylist}
                    onClick={() => handleBuildPlaylist()}
                    className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-[var(--ps-accent)] hover:bg-[var(--ps-accent-hover)] text-[var(--ps-accent-ink)] border border-[var(--ps-accent-border)] font-semibold text-sm disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_8px_20px_-6px_var(--ps-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                  >
                    <ListMusic className="w-4 h-4" aria-hidden="true" />
                    <span>
                      {isBuildingPlaylist
                        ? "Pulling records…"
                        : "Build playlist"}
                    </span>
                  </motion.button>

                  <motion.button
                    type="button"
                    whileHover={prefersReducedMotion ? undefined : { y: -1 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                    disabled={isBuildingPlaylist}
                    onClick={() => {
                      setSongText(SAMPLE_SONGS);
                      void handleBuildPlaylist(SAMPLE_SONGS);
                    }}
                    className="inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[var(--ps-accent-2)]/85 border border-[var(--ps-accent-2-border)] text-[var(--ps-accent-2-ink)] backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.6)] text-sm font-medium hover:brightness-97 disabled:opacity-60 transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    <span>Load sample mix</span>
                  </motion.button>
                </div>

                <div className="pt-5 border-t border-white/55 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-[var(--ps-ink)]">
                      Spin your own digital records
                    </p>
                    <p className="text-xs text-[var(--ps-muted)] mt-0.5">
                      Files play locally in full and never leave your browser.
                    </p>
                  </div>

                  <motion.button
                    type="button"
                    whileHover={prefersReducedMotion ? undefined : { y: -1 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                    disabled={isBuildingPlaylist}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#D8FAEE]/80 backdrop-blur-md border border-white/80 text-sm font-medium text-[#115E49] hover:bg-[#C7F5E4]/90 disabled:opacity-60 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5EEAD4]"
                  >
                    <Upload className="w-4 h-4" aria-hidden="true" />
                    <span>Or upload MP3s to play full songs</span>
                  </motion.button>
                </div>
              </div>
            </motion.section>
          ) : studioView === "arrange" ? (
            <motion.section
              key="arrange-crate"
              aria-label="Arrange broadcast order"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -10 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="max-w-3xl mx-auto pt-2 sm:pt-6"
            >
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
                <div>
                  <h1 className="font-display text-2xl sm:text-4xl font-semibold tracking-tight text-[var(--ps-ink)] [text-wrap:balance]">
                    Arrange your crate
                  </h1>
                  <p className="mt-1.5 text-sm text-[var(--ps-muted)]">
                    Drag records into your order or shuffle before going on air
                    <span className="mx-1.5" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono tabular-nums">
                      {tracks.length} tracks
                    </span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <motion.button
                    type="button"
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                    disabled={tracks.length <= 1}
                    onClick={handleShuffleStagedTracks}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[var(--ps-accent-2)]/85 border border-[var(--ps-accent-2-border)] text-sm font-medium text-[var(--ps-accent-2-ink)] backdrop-blur-md shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] hover:brightness-97 disabled:opacity-50 transition-all whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    <Shuffle className="w-4 h-4" aria-hidden="true" />
                    <span>Shuffle</span>
                  </motion.button>

                  {tracks.some((t) => !t.isLocalFile) && (
                    <motion.button
                      type="button"
                      whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
                      onClick={() => matchFileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#D8FAEE]/80 backdrop-blur-md border border-white/80 text-sm font-medium text-[#115E49] hover:bg-[#C7F5E4]/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5EEAD4]"
                    >
                      <Upload className="w-4 h-4" aria-hidden="true" />
                      <span>Match full MP3s</span>
                    </motion.button>
                  )}

                  <button
                    type="button"
                    onClick={handleResetStagedOrder}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl liquid-glass-control text-sm font-medium text-[var(--ps-muted)] hover:text-[var(--ps-ink)] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Reset</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      vinylSfx.playSoftSwitch();
                      setNotice(null);
                      setStudioView("input");
                    }}
                    className="px-3.5 py-2.5 rounded-xl liquid-glass-control text-sm font-medium text-[var(--ps-muted)] hover:text-[var(--ps-ink)] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  >
                    Edit songs
                  </button>

                  <motion.button
                    type="button"
                    whileHover={prefersReducedMotion ? undefined : { y: -1 }}
                    whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                    onClick={() => void handleLaunchRadioFromCrate()}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[var(--ps-accent)] hover:bg-[var(--ps-accent-hover)] text-[var(--ps-accent-ink)] border border-[var(--ps-accent-border)] font-semibold text-sm transition-colors whitespace-nowrap shrink-0 shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_8px_20px_-6px_var(--ps-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
                  >
                    <Radio className="w-4 h-4" aria-hidden="true" />
                    <span>Start the show</span>
                  </motion.button>
                </div>
              </div>

              {(crateNote || notice) && (
                <div className="mb-4 space-y-2.5">
                  {crateNote && (
                    <div className="rounded-2xl liquid-glass-subtle px-4 py-3 text-xs sm:text-sm text-[var(--ps-ink)]">
                      {crateNote}
                    </div>
                  )}
                  {notice && (
                    <div
                      role="status"
                      className="rounded-2xl border border-white/80 bg-[#E8FDF5]/85 backdrop-blur-md px-4 py-3 text-xs sm:text-sm text-[#115E49]"
                    >
                      {notice}
                    </div>
                  )}
                </div>
              )}

              <div className="liquid-glass-surface rounded-3xl p-4 sm:p-5">
                <Reorder.Group
                  axis="y"
                  values={tracks}
                  onReorder={handleReorderStagedTracks}
                  className="space-y-2.5"
                >
                  {tracks.map((track, idx) => {
                    const playable = Boolean(track.preview);
                    return (
                      <Reorder.Item
                        key={track.id}
                        value={track}
                        whileDrag={{
                          scale: 1.015,
                          boxShadow: "0 16px 34px rgba(88, 68, 122, 0.16)",
                        }}
                        className="group flex items-center gap-3 p-2.5 sm:p-3 rounded-2xl liquid-glass-subtle hover:border-white cursor-grab active:cursor-grabbing select-none transition-colors"
                      >
                        <GripVertical
                          className="w-4 h-4 text-[var(--ps-muted)]/75 shrink-0"
                          aria-hidden="true"
                        />

                        <span className="w-6 text-xs font-mono tabular-nums text-[var(--ps-muted)] shrink-0 text-right">
                          {String(idx + 1).padStart(2, "0")}
                        </span>

                        <div className="w-11 h-11 rounded-lg overflow-hidden border border-white/75 bg-white/60 shrink-0 flex items-center justify-center">
                          {track.art && !failedArtIds[track.id] ? (
                            <img
                              src={track.art}
                              alt={`${track.title} cover`}
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setFailedArtIds((prev) => ({
                                  ...prev,
                                  [track.id]: true,
                                }))
                              }
                              className="w-full h-full object-cover pointer-events-none"
                            />
                          ) : (
                            <Disc3
                              className="w-5 h-5 text-[var(--ps-muted)]/65"
                              aria-hidden="true"
                            />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-[var(--ps-ink)] truncate">
                            {track.title}
                          </p>
                          <p className="text-xs text-[var(--ps-muted)] truncate">
                            {track.artist}
                            {track.album ? ` · ${track.album}` : ""}
                            {!playable
                              ? " · No preview"
                              : track.isLocalFile
                                ? " · Full song"
                                : " · 30s preview"}
                          </p>
                        </div>

                        <div
                          className="flex items-center gap-1 shrink-0"
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveStagedTrack(idx, -1)}
                            aria-label={`Move ${track.title} up`}
                            className="p-1.5 rounded-lg text-[var(--ps-muted)] hover:text-[var(--ps-ink)] hover:bg-white/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                          >
                            <ArrowUp className="w-4 h-4" aria-hidden="true" />
                          </button>

                          <button
                            type="button"
                            disabled={idx === tracks.length - 1}
                            onClick={() => handleMoveStagedTrack(idx, 1)}
                            aria-label={`Move ${track.title} down`}
                            className="p-1.5 rounded-lg text-[var(--ps-muted)] hover:text-[var(--ps-ink)] hover:bg-white/40 disabled:opacity-30 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                          >
                            <ArrowDown className="w-4 h-4" aria-hidden="true" />
                          </button>

                          {tracks.length > 1 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveStagedTrack(idx)}
                              aria-label={`Remove ${track.title}`}
                              className="p-1.5 rounded-lg text-[var(--ps-muted)] hover:text-[#9D174D] hover:bg-[#FFE4EE]/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                            >
                              <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </Reorder.Item>
                    );
                  })}
                </Reorder.Group>
              </div>
            </motion.section>
          ) : (
            <motion.div
              key="listening-booth"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -10 }}
              transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
              className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start"
            >
              {/* Hero Turntable Column */}
              <section
                aria-label="Now playing"
                className="lg:col-span-7 liquid-glass-surface rounded-3xl p-6 sm:p-8 flex flex-col items-center text-center overflow-hidden"
              >
                {/* Retro Segmented Frequency Equalizer Canvas */}
                <RetroEqualizerCanvas
                  audioElement={audioRef.current}
                  phase={phase}
                  isPlaying={isPlaying}
                  activeHostSlot={activeHostSlot}
                  activeHostName={activeHostName}
                  trackId={currentTrack?.id ?? null}
                  genre={currentTrack?.genre ?? ""}
                  reducedMotion={Boolean(prefersReducedMotion)}
                  palette={albumPalette}
                />

                {/* Turntable Sleeve + Peeking Spinning Vinyl + Soundwave Pulse + Tonearm */}
                <div className="relative w-full max-w-[430px] h-[248px] sm:h-[300px] mb-6 flex items-center justify-center">
                  {/* Soft Album-Matched Ambient Aura Glow */}
                  <motion.div
                    aria-hidden="true"
                    className="absolute inset-4 rounded-full blur-3xl pointer-events-none"
                    animate={{
                      backgroundColor: glowColor,
                      opacity: isPlaying ? 0.95 : 0.48,
                      scale: isRecordSpinning ? [1, 1.07, 1] : 1,
                    }}
                    transition={{
                      scale: isRecordSpinning
                        ? { duration: 3.4, repeat: Infinity, ease: "easeInOut" }
                        : { duration: 0.4 },
                      backgroundColor: {
                        duration: prefersReducedMotion ? 0 : 0.65,
                      },
                      opacity: { duration: prefersReducedMotion ? 0 : 0.45 },
                    }}
                  />

                  <div className="relative flex items-center justify-center w-[290px] sm:w-[366px] h-[220px] sm:h-[272px]">
                    {/* Peeking 12-inch Vinyl Disc on Machined Strobe Platter */}
                    <motion.div
                      aria-hidden="true"
                      className="absolute right-0 sm:right-2 w-[206px] h-[206px] sm:w-[254px] sm:h-[254px] flex items-center justify-center"
                      animate={{
                        x: isDiscPulledOut ? 14 : -48,
                      }}
                      transition={{
                        type: "spring",
                        stiffness: 170,
                        damping: 24,
                        duration: prefersReducedMotion ? 0 : undefined,
                      }}
                    >
                      {/* Brushed Aluminum Strobe Platter Rim */}
                      <div className="absolute -inset-1 rounded-full turntable-platter-rim opacity-90 border border-white/75 shadow-md" />

                      {/* Spinning 33 1/3 RPM Pressed Vinyl Record */}
                      <div
                        className={`relative w-full h-full rounded-full vinyl-disc-realistic vinyl-rotor flex items-center justify-center ${
                          isRecordSpinning ? "" : "is-paused"
                        }`}
                      >
                        {/* Pressed Paper Center Label with Album Art */}
                        <div className="w-[78px] h-[78px] sm:w-[96px] sm:h-[96px] rounded-full border-[3px] border-white/85 overflow-hidden bg-gradient-to-br from-[var(--ps-accent)] via-[var(--ps-accent-2)] to-[var(--ps-progress-to)] flex items-center justify-center relative shadow-[inset_0_0_0_1px_rgba(33,25,48,0.25)]">
                          {hasArt && currentTrack?.art && (
                            <img
                              src={currentTrack.art}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          )}
                          <div className="absolute inset-0 rounded-full ring-1 ring-inset ring-black/15 pointer-events-none" />
                          {/* Label Inner Groove Ring */}
                          <div className="absolute w-7 h-7 sm:w-8 sm:h-8 rounded-full border border-white/60 bg-white/25 pointer-events-none" />
                          {/* Brushed Chrome Center Spindle */}
                          <div className="absolute w-3.5 h-3.5 rounded-full bg-gradient-to-br from-[#FFFFFF] via-[#D8CEE8] to-[#8C7CA8] border border-[#43345D]/40 shadow-sm" />
                        </div>
                      </div>

                      {/* Stationary Anisotropic Light Sheen Overlay */}
                      <div className="pointer-events-none absolute inset-0 rounded-full vinyl-specular-overlay" />
                    </motion.div>

                    {/* Realistic Brushed S-Curve Tonearm */}
                    <motion.div
                      aria-hidden="true"
                      className="hidden sm:block absolute -top-2 -right-3 w-28 h-48 pointer-events-none z-20"
                      style={{ transformOrigin: "82px 20px" }}
                      animate={{
                        rotate: isRecordSpinning ? 25 : 2,
                      }}
                      transition={{
                        type: "spring",
                        stiffness: 120,
                        damping: 20,
                        duration: prefersReducedMotion ? 0 : undefined,
                      }}
                    >
                      <svg
                        viewBox="0 0 112 192"
                        fill="none"
                        className="w-full h-full drop-shadow-[0_6px_10px_rgba(18,12,28,0.34)]"
                      >
                        <defs>
                          <linearGradient id="tonearmMetal" x1="0" y1="0" x2="1" y2="1">
                            <stop offset="0%" stopColor="#FFFFFF" />
                            <stop offset="50%" stopColor="#D6CEE6" />
                            <stop offset="100%" stopColor="#8A7BA6" />
                          </linearGradient>
                        </defs>
                        {/* Gimbal Base & Counterweight */}
                        <rect
                          x="74"
                          y="3"
                          width="16"
                          height="10"
                          rx="2.5"
                          fill="#6E5F8A"
                          stroke="#4B3E63"
                          strokeWidth="1"
                        />
                        <circle
                          cx="82"
                          cy="20"
                          r="13"
                          fill="#F8F5FD"
                          stroke="#C8BCDF"
                          strokeWidth="1.5"
                        />
                        <circle
                          cx="82"
                          cy="20"
                          r="7"
                          fill="url(#tonearmMetal)"
                          stroke="#6C5E82"
                          strokeWidth="1"
                        />
                        {/* S-Shaped Brushed Metal Arm */}
                        <path
                          d="M82 24 C81 68 86 94 74 118 C64 136 53 142 47 154"
                          stroke="url(#tonearmMetal)"
                          strokeWidth="4.2"
                          strokeLinecap="round"
                        />
                        {/* Headshell + Finger Lift + Cartridge */}
                        <path
                          d="M44 156 L36 151"
                          stroke="#8C7CA8"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                        />
                        <rect
                          x="36"
                          y="150"
                          width="14"
                          height="24"
                          rx="3"
                          transform="rotate(28 43 162)"
                          fill="var(--ps-accent)"
                          stroke="#4D3E66"
                          strokeWidth="1.4"
                        />
                        <rect
                          x="38"
                          y="167"
                          width="6"
                          height="6"
                          rx="1"
                          transform="rotate(28 41 170)"
                          fill="#352A4B"
                        />
                        <circle cx="38" cy="173" r="2" fill="#EC4899" />
                      </svg>
                    </motion.div>

                    {/* Square Album Sleeve */}
                    <AnimatePresence mode="wait">
                      <motion.div
                        key={currentTrack?.id ?? "empty-sleeve"}
                        initial={
                          prefersReducedMotion
                            ? false
                            : { opacity: 0, x: -12, rotate: -1.5, scale: 0.96 }
                        }
                        animate={{ opacity: 1, x: 0, rotate: 0, scale: 1 }}
                        exit={
                          prefersReducedMotion
                            ? undefined
                            : { opacity: 0, x: 8, scale: 0.96 }
                        }
                        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                        className="relative z-10 mr-auto w-[212px] h-[212px] sm:w-[260px] sm:h-[260px] rounded-2xl overflow-hidden border border-white/65 bg-white/30 backdrop-blur-md shadow-[0_20px_44px_-8px_var(--ps-shadow)] flex items-center justify-center"
                      >
                        <div
                          aria-hidden="true"
                          className="absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-white/50 to-transparent pointer-events-none z-10"
                        />

                        {hasArt && currentTrack?.art ? (
                          <img
                            src={currentTrack.art}
                            alt={`${currentTrack.title} by ${currentTrack.artist} cover art`}
                            referrerPolicy="no-referrer"
                            onError={() => {
                              if (currentTrack) {
                                setFailedArtIds((prev) => ({
                                  ...prev,
                                  [currentTrack.id]: true,
                                }));
                              }
                            }}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center p-6 bg-gradient-to-br from-[var(--ps-accent)] via-[var(--ps-accent-2)] to-[var(--ps-progress-to)]">
                            <Disc3
                              className="w-14 h-14 text-[var(--ps-accent-ink)]/70 mb-3"
                              aria-hidden="true"
                            />
                            <span className="font-display text-base sm:text-lg font-semibold text-[var(--ps-accent-ink)] line-clamp-2">
                              {currentTrack?.title}
                            </span>
                            <span className="text-xs sm:text-sm text-[var(--ps-accent-ink)]/80 mt-1">
                              {currentTrack?.artist}
                            </span>
                          </div>
                        )}
                      </motion.div>
                    </AnimatePresence>
                  </div>
                </div>

                {/* Track Title & Metadata */}
                <div className="w-full max-w-lg">
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={`meta-${currentTrack?.id ?? "none"}`}
                      initial={
                        prefersReducedMotion ? false : { opacity: 0, y: 6 }
                      }
                      animate={{ opacity: 1, y: 0 }}
                      exit={
                        prefersReducedMotion ? undefined : { opacity: 0, y: -6 }
                      }
                      transition={{ duration: 0.22, ease: "easeOut" }}
                    >
                      <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[var(--ps-ink)] [text-wrap:balance]">
                        {currentTrack?.title ?? "POP Studio"}
                      </h1>

                      {subtitleParts && (
                        <p className="mt-1.5 text-sm sm:text-base text-[var(--ps-muted)]">
                          {subtitleParts}
                        </p>
                      )}
                    </motion.div>
                  </AnimatePresence>

                  {/* Host Speaker Chips */}
                  <div
                    className="mt-5 flex items-center justify-center gap-3"
                    aria-label="Co-hosts"
                  >
                    <motion.div
                      animate={
                        activeHostSlot === "A" && !prefersReducedMotion
                          ? { scale: 1.04 }
                          : { scale: 1 }
                      }
                      transition={{ duration: 0.2 }}
                      className={
                        activeHostSlot === "A"
                          ? "inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg border border-amber-200/85 bg-[#FFD6AD]/90 backdrop-blur-md text-[#472006] text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-colors duration-200"
                          : "inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg liquid-glass-subtle text-[var(--ps-muted)] text-xs font-medium transition-colors duration-200"
                      }
                    >
                      <span>{hostA.name}</span>
                      {activeHostSlot === "A" && (
                        <>
                          <VoiceBars
                            colorClass="bg-[#B45309]"
                            reducedMotion={prefersReducedMotion}
                          />
                          <span className="text-[11px]">Speaking</span>
                        </>
                      )}
                    </motion.div>

                    <motion.div
                      animate={
                        activeHostSlot === "B" && !prefersReducedMotion
                          ? { scale: 1.04 }
                          : { scale: 1 }
                      }
                      transition={{ duration: 0.2 }}
                      className={
                        activeHostSlot === "B"
                          ? "inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg border border-emerald-200/85 bg-[#BDF7E2]/90 backdrop-blur-md text-[#063A2B] text-xs font-semibold shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-colors duration-200"
                          : "inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg liquid-glass-subtle text-[var(--ps-muted)] text-xs font-medium transition-colors duration-200"
                      }
                    >
                      <span>{hostB.name}</span>
                      {activeHostSlot === "B" && (
                        <>
                          <VoiceBars
                            colorClass="bg-[#0F766E]"
                            reducedMotion={prefersReducedMotion}
                          />
                          <span className="text-[11px]">Speaking</span>
                        </>
                      )}
                    </motion.div>
                  </div>

                  {/* Progress Bar */}
                  <div className="mt-6 w-full">
                    <div className="relative h-5 flex items-center">
                      <div className="w-full h-2.5 rounded-full bg-white/30 border border-white/50 backdrop-blur-sm overflow-hidden shadow-[inset_0_1px_2px_rgba(12,8,22,0.14)]">
                        <div
                          className={
                            activeHostSlot === "A"
                              ? "h-full bg-[#F5A86E] transition-[width] duration-150"
                              : activeHostSlot === "B"
                                ? "h-full bg-[#68D3B4] transition-[width] duration-150"
                                : "h-full bg-[linear-gradient(90deg,var(--ps-progress-from),var(--ps-progress-via),var(--ps-progress-to))] transition-[width] duration-150"
                          }
                          style={{ width: `${progressPercent}%` }}
                        />
                      </div>
                      {phase === "playing-track" && duration > 0 && (
                        <input
                          type="range"
                          min={0}
                          max={duration}
                          step={0.25}
                          value={Math.min(currentTime, duration)}
                          onChange={handleSeek}
                          aria-label="Seek track position"
                          className="absolute inset-0 w-full opacity-0 cursor-pointer"
                        />
                      )}
                    </div>

                    <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[var(--ps-muted)] mt-1">
                      <span>{formatTime(currentTime)}</span>
                      <span>{formatTime(duration)}</span>
                    </div>
                  </div>

                  {/* Animated Status Line + Replay CTA when broadcast completes */}
                  <div className="mt-3 min-h-[24px] flex flex-wrap items-center justify-center gap-2.5">
                    {isRecordSpinning && (
                      <VoiceBars
                        colorClass="bg-[var(--ps-accent)]"
                        reducedMotion={prefersReducedMotion}
                      />
                    )}
                    <AnimatePresence mode="wait">
                      <motion.p
                        key={notice ?? statusLine}
                        initial={
                          prefersReducedMotion ? false : { opacity: 0, y: 4 }
                        }
                        animate={{ opacity: 1, y: 0 }}
                        exit={
                          prefersReducedMotion ? undefined : { opacity: 0, y: -4 }
                        }
                        transition={{ duration: 0.18 }}
                        aria-live="polite"
                        className="text-sm font-medium text-[var(--ps-muted)]"
                      >
                        {notice ?? statusLine}
                      </motion.p>
                    </AnimatePresence>
                    {showCompleted && phase === "idle" && (
                      <button
                        type="button"
                        onClick={() => void handleLaunchRadioFromCrate()}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[var(--ps-accent)] hover:bg-[var(--ps-accent-hover)] text-[var(--ps-accent-ink)] border border-[var(--ps-accent-border)] text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                      >
                        <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Replay show</span>
                      </button>
                    )}
                  </div>
                </div>
              </section>

              {/* Right Booth Column: Liner Notes Transcript + Up Next Crate */}
              <div className="lg:col-span-5 flex flex-col gap-6">
                {/* Transcript Panel */}
                <section
                  aria-label="Host transcript"
                  className="liquid-glass-surface rounded-3xl p-5 sm:p-6 flex flex-col"
                >
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-white/30">
                    <h2 className="font-display text-base font-semibold text-[var(--ps-ink)] shrink-0">
                      Liner Notes &amp; Banter
                    </h2>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs text-[var(--ps-muted)] truncate">
                        {breakKind === "intro" && turns.length > 0
                          ? `Show Intro · ${showName}`
                          : breakKind === "outro" && turns.length > 0
                            ? `Show Outro · ${showName}`
                            : isDeepDive
                              ? `Deep Dive · ${showName}`
                              : showName}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          vinylSfx.playSoftSwitch();
                          setIsHostModalOpen(true);
                        }}
                        className="px-2 py-1 rounded-lg liquid-glass-control text-[11px] font-medium text-[var(--ps-ink)] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                      >
                        Change hosts
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 max-h-60 overflow-y-auto studio-scroll space-y-3.5 pr-1">
                    {ttsNotice && (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs rounded-xl liquid-glass-subtle px-3 py-2 text-[var(--ps-muted)]">
                        <span>{ttsNotice}</span>
                        {isDesktopApp && (
                          <button
                            type="button"
                            onClick={() => {
                              void (
                                window as Window & {
                                  popStudioDesktop?: {
                                    openConfigFolder?: () => Promise<string>;
                                  };
                                }
                              ).popStudioDesktop?.openConfigFolder?.();
                            }}
                            className="px-2 py-1 rounded-lg liquid-glass-control text-[11px] font-medium text-[var(--ps-ink)] whitespace-nowrap shrink-0"
                          >
                            Open .env folder
                          </button>
                        )}
                      </div>
                    )}

                    {phase === "loading-break" ? (
                      <div className="py-8 text-center text-sm text-[var(--ps-muted)]">
                        {breakKind === "intro"
                          ? pauseStage === "post"
                            ? "Dropping the needle on the opening track…"
                            : `Cueing the POP Studio intro… ${hostA.name} and ${hostB.name} are stepping up to the mic.`
                          : breakKind === "outro"
                            ? pauseStage === "post"
                              ? "Lifting the tonearm and fading out POP Studio…"
                              : "Wrapping up tonight's session for the Show Outro…"
                            : pauseStage === "pre"
                              ? `Pausing 2 seconds before ${hostA.name} and ${hostB.name} jump on air…`
                              : pauseStage === "post"
                                ? "Pausing 2 seconds before dropping the needle…"
                                : `${hostA.name} and ${hostB.name} are flipping through the sleeve notes…`}
                      </div>
                    ) : turns.length > 0 ? (
                      <>
                        {turns.map((turn, idx) => {
                          const isTurnActive =
                            phase === "playing-break" && idx === activeTurnIndex;
                          const slot = resolveTurnSlot(turn, hosts);
                          return (
                            <motion.div
                              key={`${idx}-${turn.host}`}
                              ref={(el) => {
                                turnRefs.current[idx] = el;
                              }}
                              animate={{
                                opacity: isTurnActive
                                  ? 1
                                  : phase === "playing-break"
                                    ? 0.48
                                    : 0.88,
                                x:
                                  isTurnActive && !prefersReducedMotion
                                    ? 5
                                    : 0,
                              }}
                              transition={{ duration: 0.2 }}
                            >
                              <span
                                className={
                                  slot === "A"
                                    ? albumPalette.isDarkAmbient
                                      ? "text-xs font-semibold text-[#FCD39D] mr-2"
                                      : "text-xs font-semibold text-[#B45309] mr-2"
                                    : albumPalette.isDarkAmbient
                                      ? "text-xs font-semibold text-[#7CEAD0] mr-2"
                                      : "text-xs font-semibold text-[#0F766E] mr-2"
                                }
                              >
                                {turn.host}
                              </span>
                              <span className="text-sm leading-relaxed text-[var(--ps-ink)]">
                                {turn.text}
                              </span>
                            </motion.div>
                          );
                        })}

                        {breakSources.length > 0 && (
                          <div className="pt-2.5 border-t border-white/25 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ps-muted)]">
                            <span>Sources:</span>
                            {breakSources.map((source) => (
                              <a
                                key={source.url}
                                href={source.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline decoration-[var(--ps-accent)] underline-offset-2 hover:text-[var(--ps-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA] rounded-sm"
                              >
                                {source.title}
                              </a>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="py-8 text-center text-sm text-[var(--ps-muted)]">
                        {banterMode === "chill"
                          ? "Chill mode is active — pure vinyl, no interruptions."
                          : "Host commentary appears here between records."}
                      </div>
                    )}
                  </div>
                </section>

                {/* Up Next Record Queue */}
                <section
                  aria-label="Up next"
                  className="liquid-glass-surface rounded-3xl p-5 sm:p-6"
                >
                  <div className="flex items-center justify-between gap-4 pb-3 border-b border-white/30">
                    <h2 className="font-display text-base font-semibold text-[var(--ps-ink)]">
                      Next in the Crate
                    </h2>

                    <span className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums text-[var(--ps-muted)]">
                      <ListMusic className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>
                        {currentIndex + 1} / {tracks.length}
                      </span>
                    </span>
                  </div>

                  {upNextTracks.length === 0 ? (
                    <p className="py-6 text-center text-sm text-[var(--ps-muted)]">
                      Final record on Side B.
                    </p>
                  ) : (
                    <ul className="mt-3 divide-y divide-white/25">
                      {upNextTracks.map(({ track, idx }) => {
                        const playable = Boolean(track.preview);
                        return (
                          <motion.li
                            key={track.id}
                            layout={!prefersReducedMotion}
                            transition={{
                              type: "spring",
                              stiffness: 320,
                              damping: 28,
                            }}
                          >
                            <button
                              type="button"
                              disabled={!playable}
                              onClick={() => handleJumpToTrack(idx)}
                              className="group w-full py-2.5 px-2 -mx-2 rounded-xl flex items-center gap-3 text-left hover:bg-white/18 disabled:opacity-45 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                            >
                              <div className="relative w-12 h-10 shrink-0 flex items-center">
                                <span
                                  aria-hidden="true"
                                  className="absolute right-0 w-9 h-9 rounded-full vinyl-grooves-pastel border border-white/55 transition-transform duration-200 group-hover:translate-x-1.5"
                                />
                                <div className="relative z-10 w-10 h-10 rounded-lg overflow-hidden border border-white/65 bg-white/35 flex items-center justify-center">
                                  {track.art && !failedArtIds[track.id] ? (
                                    <img
                                      src={track.art}
                                      alt={`${track.title} cover`}
                                      referrerPolicy="no-referrer"
                                      onError={() =>
                                        setFailedArtIds((prev) => ({
                                          ...prev,
                                          [track.id]: true,
                                        }))
                                      }
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    <Disc3
                                      className="w-5 h-5 text-[var(--ps-muted)]/70"
                                      aria-hidden="true"
                                    />
                                  )}
                                </div>
                              </div>

                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-[var(--ps-ink)] truncate transition-colors">
                                  {track.title}
                                </p>
                                <p className="text-xs text-[var(--ps-muted)] truncate">
                                  {track.artist}
                                  {!playable ? " · No preview" : ""}
                                </p>
                              </div>
                            </button>
                          </motion.li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Fixed Liquid Glass Bottom Transport Bar */}
      <footer className="fixed bottom-0 inset-x-0 z-30 border-t liquid-glass-bar">
        <div className="max-w-[1200px] mx-auto px-3 sm:px-8 h-16 sm:h-20 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <motion.button
              type="button"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.93 }}
              disabled={
                studioView !== "booth" ||
                tracks.length === 0 ||
                phase === "loading-break"
              }
              onClick={handleTogglePlayPause}
              aria-label={isPlaying ? "Pause playback" : "Play playback"}
              className="w-11 h-11 rounded-full bg-[var(--ps-accent)] hover:bg-[var(--ps-accent-hover)] text-[var(--ps-accent-ink)] border border-[var(--ps-accent-border)] flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed transition-colors shadow-[inset_0_1px_0_rgba(255,255,255,0.65),0_8px_18px_-6px_var(--ps-shadow)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA] focus-visible:ring-offset-2 focus-visible:ring-offset-white"
            >
              {isPlaying ? (
                <Pause className="w-5 h-5 fill-current" aria-hidden="true" />
              ) : (
                <Play
                  className="w-5 h-5 fill-current translate-x-0.5"
                  aria-hidden="true"
                />
              )}
            </motion.button>

            <motion.button
              type="button"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
              disabled={studioView !== "booth" || tracks.length === 0}
              onClick={handleSkip}
              aria-label="Skip forward"
              className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl liquid-glass-control text-xs sm:text-sm font-medium text-[var(--ps-ink)] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
            >
              <SkipForward className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Skip</span>
            </motion.button>

            <motion.button
              type="button"
              whileTap={prefersReducedMotion ? undefined : { scale: 0.95 }}
              aria-pressed={fadeEnabled}
              aria-label={
                fadeEnabled
                  ? "Slow fade in and out enabled"
                  : "Slow fade in and out disabled"
              }
              onClick={() => {
                vinylSfx.playSoftSwitch();
                setFadeEnabled((prev) => !prev);
              }}
              className={
                fadeEnabled
                  ? albumPalette.isDarkAmbient
                    ? "inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl bg-emerald-400/25 backdrop-blur-md border border-emerald-200/60 text-xs sm:text-sm font-semibold text-emerald-100 shadow-[inset_0_1px_0_rgba(255,255,255,0.35)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5EEAD4]"
                    : "inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl bg-[#D8FAEE]/80 backdrop-blur-md border border-white/85 text-xs sm:text-sm font-semibold text-[#115E49] shadow-[inset_0_1px_0_rgba(255,255,255,0.85)] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5EEAD4]"
                  : "inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl liquid-glass-subtle text-xs sm:text-sm font-medium text-[var(--ps-muted)] hover:text-[var(--ps-ink)] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5EEAD4]"
              }
            >
              <AudioLines className="w-4 h-4" aria-hidden="true" />
              <span className="hidden md:inline">Smooth fade</span>
            </motion.button>
          </div>

          <div
            role="radiogroup"
            aria-label="Host banter frequency"
            className="flex items-center p-1 rounded-xl liquid-glass-subtle overflow-x-auto"
          >
            {(
              [
                { value: "every", label: "Every song" },
                { value: "three", label: "Every 3 songs" },
                { value: "chill", label: "Chill mode" },
              ] as const
            ).map((option) => {
              const selected = banterMode === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => {
                    vinylSfx.playSoftSwitch();
                    setBanterMode(option.value);
                  }}
                  className={
                    selected
                      ? "px-2.5 sm:px-3 py-1.5 rounded-lg liquid-glass-control text-[var(--ps-ink)] text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                      : "px-2.5 sm:px-3 py-1.5 rounded-lg text-[var(--ps-muted)] hover:text-[var(--ps-ink)] text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A78BFA]"
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
      </footer>

      <HostSelectorModal
        open={isHostModalOpen}
        hosts={hosts}
        onClose={() => setIsHostModalOpen(false)}
        onApply={handleApplyHosts}
      />
    </div>
  );
}
