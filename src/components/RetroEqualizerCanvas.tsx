import React, { useEffect, useRef } from "react";
import {
  DEFAULT_AMBIENT_PALETTE,
  type AlbumPalette,
} from "../lib/albumPalette";
import type { PlaybackPhase } from "../types";

interface RetroEqualizerCanvasProps {
  audioElement: HTMLAudioElement | null;
  phase: PlaybackPhase;
  isPlaying: boolean;
  activeHostSlot: "A" | "B" | null;
  activeHostName?: string | null;
  trackId: string | null;
  genre: string;
  reducedMotion: boolean;
  palette?: AlbumPalette;
}

const BAND_COUNT = 24;
const SEGMENTS_PER_BAND = 12;

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

interface AudioCaptureAttachment {
  context: AudioContext;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
}

export default function RetroEqualizerCanvas({
  audioElement,
  phase,
  isPlaying,
  activeHostSlot,
  activeHostName = null,
  trackId,
  genre,
  reducedMotion,
  palette = DEFAULT_AMBIENT_PALETTE,
}: RetroEqualizerCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const captureRef = useRef<AudioCaptureAttachment | null>(null);
  const attachedSrcRef = useRef<string>("");
  const levelsRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const peaksRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const peakHoldFramesRef = useRef<Uint8Array>(new Uint8Array(BAND_COUNT));

  const stateRef = useRef({
    audioElement,
    phase,
    isPlaying,
    activeHostSlot,
    trackId,
    genre,
    reducedMotion,
    palette,
  });
  stateRef.current = {
    audioElement,
    phase,
    isPlaying,
    activeHostSlot,
    trackId,
    genre,
    reducedMotion,
    palette,
  };

  const drawSingleFrameRef = useRef<(() => void) | null>(null);

  // Attach non-destructive captureStream AnalyserNode ONLY for same-origin blob: sources
  // (never touches cross-origin iTunes/Spotify previews so CORS never silences audio).
  useEffect(() => {
    const audio = audioElement;
    if (!audio) return;

    const tryAttach = () => {
      const currentSrc = audio.currentSrc || audio.src || "";
      if (!currentSrc.startsWith("blob:")) {
        return;
      }

      if (attachedSrcRef.current === currentSrc && captureRef.current) {
        if (captureRef.current.context.state === "suspended") {
          void captureRef.current.context.resume();
        }
        return;
      }

      const captureFn =
        (
          audio as HTMLAudioElement & {
            captureStream?: () => MediaStream;
            mozCaptureStream?: () => MediaStream;
          }
        ).captureStream ??
        (
          audio as HTMLAudioElement & {
            mozCaptureStream?: () => MediaStream;
          }
        ).mozCaptureStream;

      if (typeof captureFn !== "function") {
        return;
      }

      try {
        const stream = captureFn.call(audio);
        if (!stream || stream.getAudioTracks().length === 0) {
          return;
        }

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) return;

        if (captureRef.current) {
          void captureRef.current.context.close().catch(() => {});
          captureRef.current = null;
        }

        const context = new AudioCtx();
        const source = context.createMediaStreamSource(stream);
        const analyser = context.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        const bins = new Uint8Array(
          new ArrayBuffer(analyser.frequencyBinCount),
        );
        captureRef.current = { context, analyser, bins };
        attachedSrcRef.current = currentSrc;
      } catch {
        // Fall back cleanly to synchronized spectral reactive synthesis
      }
    };

    if (isPlaying) {
      tryAttach();
    }

    audio.addEventListener("play", tryAttach);
    audio.addEventListener("loadeddata", tryAttach);
    return () => {
      audio.removeEventListener("play", tryAttach);
      audio.removeEventListener("loadeddata", tryAttach);
    };
  }, [audioElement, isPlaying, phase, trackId]);

  useEffect(() => {
    return () => {
      if (captureRef.current) {
        void captureRef.current.context.close().catch(() => {});
        captureRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId: number | null = null;
    let width = 0;
    let height = 0;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(240, Math.floor(rect.width));
      height = Math.max(64, Math.floor(rect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);

    const drawFrame = (nowMs: number) => {
      const {
        audioElement: audio,
        phase: curPhase,
        isPlaying: playing,
        activeHostSlot: hostSlot,
        trackId: curTrackId,
        genre: curGenre,
        reducedMotion: reduced,
        palette: curPalette,
      } = stateRef.current;

      const levels = levelsRef.current;
      const peaks = peaksRef.current;
      const peakHold = peakHoldFramesRef.current;

      // Read real FFT bins if attached to a same-origin blob stream and producing energy
      let usedLiveFft = false;
      const capture = captureRef.current;
      const curSrc = audio?.currentSrc || audio?.src || "";
      if (
        playing &&
        capture &&
        curSrc.startsWith("blob:") &&
        attachedSrcRef.current === curSrc
      ) {
        capture.analyser.getByteFrequencyData(capture.bins);
        let energySum = 0;
        for (let i = 0; i < capture.bins.length; i++) {
          energySum += capture.bins[i];
        }
        if (energySum > 12) {
          usedLiveFft = true;
          const vol = audio ? Math.max(0.05, audio.volume) : 1;
          for (let b = 0; b < BAND_COUNT; b++) {
            const binStart = Math.floor(
              (b / BAND_COUNT) * (capture.bins.length * 0.72),
            );
            const binEnd = Math.max(
              binStart + 1,
              Math.floor(((b + 1) / BAND_COUNT) * (capture.bins.length * 0.72)),
            );
            let peakBin = 0;
            for (let k = binStart; k < binEnd; k++) {
              if (capture.bins[k] > peakBin) peakBin = capture.bins[k];
            }
            const target = Math.min(1, (peakBin / 255) * (0.45 + 0.65 * vol));
            levels[b] =
              target > levels[b]
                ? levels[b] * 0.35 + target * 0.65
                : levels[b] * 0.82 + target * 0.18;
          }
        }
      }

      if (!usedLiveFft) {
        const tSec =
          audio && Number.isFinite(audio.currentTime) && audio.currentTime > 0
            ? audio.currentTime
            : nowMs / 1000;
        const seed = hashSeed(`${curTrackId ?? "studio"}:${curGenre}`);
        const volumeFactor =
          curPhase === "playing-track" && audio
            ? Math.max(0, Math.min(1, audio.volume))
            : 1;

        for (let b = 0; b < BAND_COUNT; b++) {
          let target = 0.04;

          if (playing && curPhase === "playing-track") {
            const normBand = b / (BAND_COUNT - 1);
            const tempo = 1.9 + seed * 0.9;
            const beatPulse = Math.pow(
              0.5 + 0.5 * Math.sin(tSec * Math.PI * tempo + seed * 6),
              2.2,
            );
            const bassShape = Math.exp(-normBand * 2.8) * (0.48 + 0.45 * beatPulse);
            const midGroove =
              Math.exp(-Math.pow((normBand - 0.44) * 3.1, 2)) *
              (0.35 +
                0.42 *
                  (0.5 +
                    0.5 *
                      Math.sin(tSec * (5.2 + seed * 2) + b * 0.65)));
            const highSparkle =
              normBand > 0.58
                ? (0.16 +
                    0.46 *
                      (0.5 +
                        0.5 *
                          Math.cos(tSec * (8.4 + seed * 3) + b * 1.15))) *
                  (1.15 - normBand * 0.35)
                : 0;
            const microJitter =
              0.08 * Math.sin(nowMs * 0.011 + b * 1.7 + seed * 12);

            target = Math.max(
              0.04,
              Math.min(
                0.98,
                (bassShape + midGroove + highSparkle + microJitter) *
                  volumeFactor,
              ),
            );
          } else if (playing && curPhase === "playing-break") {
            const normBand = b / (BAND_COUNT - 1);
            // Human vocal formant energy centered around bands 4..15
            const formantCenter = hostSlot === "B" ? 0.46 : 0.33;
            const envelope = Math.exp(
              -Math.pow((normBand - formantCenter) * 3.2, 2),
            );
            const syllableMod =
              0.42 +
              0.38 * Math.sin(nowMs * 0.014 + b * 0.55) +
              0.2 * Math.cos(nowMs * 0.023 - b * 0.9);
            const cadenceGate =
              0.65 + 0.35 * Math.sin(nowMs * 0.0045 + (hostSlot === "B" ? 2 : 0));
            target = Math.max(
              0.05,
              Math.min(0.94, envelope * syllableMod * cadenceGate * 1.18),
            );
          } else if (curPhase === "loading-break") {
            target =
              0.07 +
              0.08 * (0.5 + 0.5 * Math.sin(nowMs * 0.004 + b * 0.35));
          }

          if (reduced) {
            levels[b] = playing ? 0.32 : 0.06;
          } else {
            levels[b] =
              target > levels[b]
                ? levels[b] * 0.45 + target * 0.55
                : levels[b] * 0.8 + target * 0.2;
          }
        }
      }

      // Update retro peak-hold caps
      for (let b = 0; b < BAND_COUNT; b++) {
        if (levels[b] >= peaks[b]) {
          peaks[b] = levels[b];
          peakHold[b] = 14;
        } else if (peakHold[b] > 0) {
          peakHold[b] -= 1;
        } else {
          peaks[b] = Math.max(levels[b], peaks[b] - 0.022);
        }
      }

      // Clear dark plum retro VFD bezel canvas
      ctx.clearRect(0, 0, width, height);

      // Subtle CRT/VFD horizontal grid lines
      ctx.strokeStyle = "rgba(230, 218, 245, 0.06)";
      ctx.lineWidth = 1;
      for (let r = 1; r <= 3; r++) {
        const y = Math.round((height / 4) * r) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      const padX = 8;
      const padY = 6;
      const usableW = width - padX * 2;
      const usableH = height - padY * 2;
      const colGap = 3;
      const barW = Math.max(
        4,
        Math.floor((usableW - colGap * (BAND_COUNT - 1)) / BAND_COUNT),
      );
      const totalBarsW = barW * BAND_COUNT + colGap * (BAND_COUNT - 1);
      const startX = Math.floor((width - totalBarsW) / 2);

      const segGap = 2;
      const segH = Math.max(
        2.5,
        (usableH - segGap * (SEGMENTS_PER_BAND - 1)) / SEGMENTS_PER_BAND,
      );

      for (let b = 0; b < BAND_COUNT; b++) {
        const x = startX + b * (barW + colGap);
        const litCount = Math.round(levels[b] * SEGMENTS_PER_BAND);
        const peakSeg = Math.min(
          SEGMENTS_PER_BAND - 1,
          Math.floor(peaks[b] * SEGMENTS_PER_BAND),
        );

        for (let s = 0; s < SEGMENTS_PER_BAND; s++) {
          const y = height - padY - (s + 1) * segH - s * segGap;
          const isLit = s < litCount;
          const isPeakCap = playing && s === peakSeg && peaks[b] > 0.09;

          if (!isLit && !isPeakCap) {
            ctx.fillStyle = "rgba(229, 217, 255, 0.07)";
          } else if (curPhase === "playing-break" && hostSlot === "A") {
            ctx.fillStyle =
              s >= SEGMENTS_PER_BAND - 2
                ? "#FFE6CC"
                : s >= 6
                  ? "#FFD2B3"
                  : "#F5A86E";
          } else if (curPhase === "playing-break" && hostSlot === "B") {
            ctx.fillStyle =
              s >= SEGMENTS_PER_BAND - 2
                ? "#D6F9EB"
                : s >= 6
                  ? "#86EFD4"
                  : "#4AD2AF";
          } else {
            // Music pastel gradient derived directly from the active album cover
            if (s >= SEGMENTS_PER_BAND - 2) {
              ctx.fillStyle = curPalette.eqPeak;
            } else {
              const ratio = b / (BAND_COUNT - 1);
              ctx.fillStyle =
                ratio < 0.34
                  ? curPalette.eqLow
                  : ratio < 0.68
                    ? curPalette.eqMid
                    : curPalette.eqHigh;
            }
          }

          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(x, y, barW, segH, 1.5);
          } else {
            ctx.rect(x, y, barW, segH);
          }
          ctx.fill();
        }
      }

      if (!reduced) {
        rafId = requestAnimationFrame(drawFrame);
      }
    };

    drawSingleFrameRef.current = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      drawFrame(performance.now());
    };

    rafId = requestAnimationFrame(drawFrame);

    return () => {
      drawSingleFrameRef.current = null;
      observer?.disconnect();
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, []);

  useEffect(() => {
    drawSingleFrameRef.current?.();
  }, [reducedMotion, isPlaying, phase, activeHostSlot, trackId, palette]);

  const readoutModeLabel =
    phase === "playing-break"
      ? activeHostName
        ? `${activeHostName.toUpperCase()} · STUDIO MIC`
        : "ON AIR · VOICE"
      : phase === "playing-track" && isPlaying
        ? "STEREO · 33⅓ RPM"
        : phase === "loading-break"
          ? "CUEING DECK"
          : "STANDBY";

  return (
    <div
      className="w-full max-w-[430px] mb-5 rounded-2xl border border-white/75 bg-[#1B142B]/84 backdrop-blur-xl px-3.5 py-2.5 shadow-[inset_0_1px_1px_rgba(255,255,255,0.28),0_14px_28px_-10px_var(--ps-shadow)]"
      aria-label="Retro audio frequency equalizer"
    >
      <div className="flex items-center justify-between text-[10px] font-mono tracking-wider text-white/75 mb-1.5 px-0.5">
        <span className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={
              isPlaying
                ? activeHostSlot === "A"
                  ? "w-1.5 h-1.5 rounded-full bg-[#FFB98A]"
                  : activeHostSlot === "B"
                    ? "w-1.5 h-1.5 rounded-full bg-[#7CDAC0]"
                    : "w-1.5 h-1.5 rounded-full bg-[var(--ps-accent)]"
                : "w-1.5 h-1.5 rounded-full bg-[#6C5E82]"
            }
          />
          <span>EQ SPECTRUM</span>
        </span>
        <span className="text-[var(--ps-progress-via)]">{readoutModeLabel}</span>
      </div>

      <canvas
        ref={canvasRef}
        className="w-full h-[68px] sm:h-[76px] block rounded-lg bg-[#120D1E]/80 border border-white/10"
      />

      <div className="mt-1 flex items-center justify-between text-[9px] font-mono text-white/55 px-1">
        <span>60Hz</span>
        <span>250Hz</span>
        <span>1kHz</span>
        <span>4kHz</span>
        <span>14kHz</span>
      </div>
    </div>
  );
}
