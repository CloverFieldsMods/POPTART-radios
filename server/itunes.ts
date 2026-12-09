import type { Track } from "../src/types.ts";
import { importMusicLink, parseMusicLink } from "./links.ts";

interface ITunesResult {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  releaseDate?: string;
  primaryGenreName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
}

interface ParsedLine {
  artist: string;
  title: string;
  query: string;
}

export function parseSongLine(rawLine: string): ParsedLine {
  const cleaned = rawLine.trim();
  const match = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (match) {
    const artist = match[1].trim();
    const title = match[2].trim();
    return {
      artist,
      title,
      query: `${artist} ${title}`,
    };
  }

  return {
    artist: "",
    title: cleaned,
    query: cleaned,
  };
}

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, "").trim();
}

function scoreResult(item: ITunesResult, parsed: ParsedLine): number {
  let score = 0;
  if (item.previewUrl) {
    score += 10;
  }
  const itemArtist = normalize(item.artistName ?? "");
  const itemTitle = normalize(item.trackName ?? "");
  const targetArtist = normalize(parsed.artist);
  const targetTitle = normalize(parsed.title);

  if (targetArtist && itemArtist) {
    if (itemArtist === targetArtist) {
      score += 8;
    } else if (
      itemArtist.includes(targetArtist) ||
      targetArtist.includes(itemArtist)
    ) {
      score += 4;
    }
  }

  if (targetTitle && itemTitle) {
    if (itemTitle === targetTitle) {
      score += 8;
    } else if (
      itemTitle.includes(targetTitle) ||
      targetTitle.includes(itemTitle)
    ) {
      score += 4;
    }
  }

  return score;
}

export async function lookupTrack(
  rawLine: string,
  index: number,
): Promise<Track> {
  const parsed = parseSongLine(rawLine);
  const fallback: Track = {
    id: `track-${index}-${Date.now()}`,
    title: parsed.title || rawLine.trim(),
    artist: parsed.artist || "Independent Artist",
    album: "",
    year: "",
    genre: "",
    art: null,
    preview: null,
    matched: false,
  };

  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(
      parsed.query,
    )}&media=music&entity=song&limit=5&country=US`;

    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      return fallback;
    }

    const data = (await response.json()) as { results?: ITunesResult[] };
    const results = Array.isArray(data.results) ? data.results : [];
    if (results.length === 0) {
      return fallback;
    }

    let best = results[0];
    let bestScore = scoreResult(best, parsed);
    for (let i = 1; i < results.length; i++) {
      const candidateScore = scoreResult(results[i], parsed);
      if (candidateScore > bestScore) {
        best = results[i];
        bestScore = candidateScore;
      }
    }

    const art = best.artworkUrl100
      ? best.artworkUrl100.replace("100x100", "800x800")
      : null;
    const year = best.releaseDate ? String(best.releaseDate).slice(0, 4) : "";

    return {
      id: best.trackId ? `itunes-${best.trackId}-${index}` : fallback.id,
      title: best.trackName || fallback.title,
      artist: best.artistName || fallback.artist,
      album: best.collectionName || "",
      year,
      genre: best.primaryGenreName || "",
      art,
      preview: best.previewUrl || null,
      matched: Boolean(best.previewUrl || best.trackName),
    };
  } catch {
    return fallback;
  }
}

export async function lookupPlaylist(
  text: string,
): Promise<{ name: string; tracks: Track[]; sourceNote?: string }> {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 50);

  const tracks: Track[] = [];
  const textEntries: Array<{ line: string; targetIndex: number }> = [];
  const importedNames: string[] = [];
  const providersUsed = new Set<"spotify" | "apple-music">();
  let linkCount = 0;

  for (const line of lines) {
    if (tracks.length + textEntries.length >= 50) break;

    const parsedLink = parseMusicLink(line);
    if (parsedLink) {
      linkCount += 1;
      if (linkCount > 5) {
        throw new Error("Please paste at most 5 playlist or album links at once.");
      }

      const remaining = 50 - (tracks.length + textEntries.length);
      if (remaining <= 0) break;

      const imported = await importMusicLink(
        parsedLink,
        tracks.length + textEntries.length,
        remaining,
      );
      providersUsed.add(parsedLink.provider);
      if (imported.name) {
        importedNames.push(imported.name);
      }

      for (const track of imported.tracks) {
        if (tracks.length + textEntries.length >= 50) break;
        tracks.push(track);
      }
      continue;
    }

    textEntries.push({
      line,
      targetIndex: tracks.length + textEntries.length,
    });
  }

  if (textEntries.length > 0) {
    const resolvedTextTracks: Track[] = new Array(textEntries.length);
    const concurrency = 5;

    for (let start = 0; start < textEntries.length; start += concurrency) {
      const batch = textEntries.slice(start, start + concurrency);
      const resolved = await Promise.all(
        batch.map((entry) => lookupTrack(entry.line, entry.targetIndex)),
      );
      for (let i = 0; i < resolved.length; i++) {
        resolvedTextTracks[start + i] = resolved[i];
      }
    }

    for (const track of resolvedTextTracks) {
      if (tracks.length >= 50) break;
      tracks.push(track);
    }
  }

  const genreCounts = new Map<string, number>();
  for (const track of tracks) {
    if (track.genre) {
      genreCounts.set(track.genre, (genreCounts.get(track.genre) ?? 0) + 1);
    }
  }

  let topGenre = "";
  let topCount = 0;
  for (const [genre, count] of genreCounts.entries()) {
    if (count > topCount) {
      topGenre = genre;
      topCount = count;
    }
  }

  const name =
    importedNames.length === 1
      ? importedNames[0]
      : topGenre
        ? `${topGenre} Late Session`
        : "POP Studio Live Mix";

  let sourceNote: string | undefined;
  if (providersUsed.size > 0) {
    const labels = [
      providersUsed.has("spotify") ? "Spotify" : null,
      providersUsed.has("apple-music") ? "Apple Music" : null,
    ].filter(Boolean);
    sourceNote = `Imported from ${labels.join(" & ")} · Public links play 30-second previews due to streaming DRM. Match local audio files below to play full songs.`;
  }

  return { name, tracks, sourceNote };
}
