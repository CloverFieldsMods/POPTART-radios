import type { Track } from "../src/types.ts";
import { lookupTrack } from "./itunes.ts";

const ALLOWED_FETCH_HOSTS = new Set([
  "open.spotify.com",
  "music.apple.com",
  "itunes.apple.com",
]);

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MB cap for HTML/JSON pages
const REQUEST_TIMEOUT_MS = 8500;

export function sanitizeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function assertSafeAllowlistedUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid playlist link URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS Spotify and Apple Music links are supported.");
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_FETCH_HOSTS.has(host)) {
    throw new Error(
      "Unsupported link host. Paste a link from open.spotify.com or music.apple.com.",
    );
  }

  if (parsed.username || parsed.password) {
    throw new Error("Invalid playlist link URL.");
  }

  return parsed;
}

async function readTextWithLimit(
  response: globalThis.Response,
  maxBytes: number,
): Promise<string> {
  if (!response.body) {
    return await response.text();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Remote playlist page exceeded size limit.");
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function safeFetchAllowlisted(
  initialUrl: string,
  acceptHeader: string,
): Promise<string> {
  let currentUrl = assertSafeAllowlistedUrl(initialUrl).toString();

  for (let hop = 0; hop < 3; hop++) {
    const response = await fetch(currentUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: acceptHeader,
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    if (
      response.status >= 300 &&
      response.status < 400 &&
      response.headers.get("location")
    ) {
      const location = response.headers.get("location")!;
      const resolvedNext = new URL(location, currentUrl).toString();
      currentUrl = assertSafeAllowlistedUrl(resolvedNext).toString();
      continue;
    }

    if (!response.ok) {
      throw new Error(
        `Could not load playlist link (status ${response.status}).`,
      );
    }

    return await readTextWithLimit(response, MAX_RESPONSE_BYTES);
  }

  throw new Error("Too many redirects when loading playlist link.");
}

export type ParsedMusicLink =
  | {
      provider: "spotify";
      kind: "playlist" | "album" | "track";
      id: string;
    }
  | {
      provider: "apple-music";
      kind: "playlist" | "album" | "song";
      storefront: string;
      slug: string;
      id: string;
      trackId?: string;
    };

export function parseMusicLink(rawLine: string): ParsedMusicLink | null {
  const trimmed = rawLine.trim();
  if (!trimmed) return null;

  // Support spotify:playlist:<id>, spotify:album:<id>, spotify:track:<id>
  const uriMatch = trimmed.match(
    /^spotify:(playlist|album|track):([A-Za-z0-9]{10,40})$/,
  );
  if (uriMatch) {
    return {
      provider: "spotify",
      kind: uriMatch[1] as "playlist" | "album" | "track",
      id: uriMatch[2],
    };
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();

  if (host === "open.spotify.com") {
    const cleanPath = parsed.pathname.replace(/^\/intl-[a-z-]+(?=\/)/i, "");
    const parts = cleanPath.split("/").filter(Boolean);
    const offset = parts[0] === "embed" ? 1 : 0;
    const kind = parts[offset];
    const id = parts[offset + 1];

    if (
      (kind === "playlist" || kind === "album" || kind === "track") &&
      id &&
      /^[A-Za-z0-9]{10,40}$/.test(id)
    ) {
      return {
        provider: "spotify",
        kind,
        id,
      };
    }
    throw new Error(
      "Paste a Spotify playlist, album, or track link from open.spotify.com.",
    );
  }

  if (host === "music.apple.com") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    const hasStorefront = parts[0] && /^[a-z]{2}$/i.test(parts[0]);
    const storefront = hasStorefront ? parts[0].toLowerCase() : "us";
    const rest = hasStorefront ? parts.slice(1) : parts;
    const kind = rest[0];

    if (kind === "playlist") {
      // /playlist/<slug>/<pl.id> or /playlist/<pl.id>
      const id = rest[rest.length - 1];
      const slug = rest.length >= 3 ? rest[1] : "playlist";
      if (id && /^pl\.[A-Za-z0-9_-]{6,64}$/.test(id)) {
        return {
          provider: "apple-music",
          kind: "playlist",
          storefront,
          slug,
          id,
        };
      }
    }

    if (kind === "album") {
      const id = rest[rest.length - 1];
      const slug = rest.length >= 3 ? rest[1] : "album";
      const trackParam = parsed.searchParams.get("i");
      if (id && /^\d{5,20}$/.test(id)) {
        return {
          provider: "apple-music",
          kind: "album",
          storefront,
          slug,
          id,
          trackId:
            trackParam && /^\d{5,20}$/.test(trackParam)
              ? trackParam
              : undefined,
        };
      }
    }

    if (kind === "song") {
      const id = rest[rest.length - 1];
      const slug = rest.length >= 3 ? rest[1] : "song";
      if (id && /^\d{5,20}$/.test(id)) {
        return {
          provider: "apple-music",
          kind: "song",
          storefront,
          slug,
          id,
          trackId: id,
        };
      }
    }

    throw new Error(
      "Paste an Apple Music playlist, album, or song link from music.apple.com.",
    );
  }

  throw new Error(
    "Only open.spotify.com and music.apple.com links are supported. For other songs, paste 'Artist - Title' lines.",
  );
}

interface SpotifyEmbedTrack {
  title?: string;
  subtitle?: string;
  uri?: string;
  audioPreview?: {
    url?: string;
  };
}

interface SpotifyEmbedEntity {
  type?: string;
  name?: string;
  title?: string;
  subtitle?: string;
  releaseDate?: { isoString?: string };
  artists?: Array<{ name?: string }>;
  audioPreview?: { url?: string };
  visualIdentity?: { image?: Array<{ url?: string }> };
  coverArt?: { sources?: Array<{ url?: string }> };
  trackList?: SpotifyEmbedTrack[];
}

async function enrichTracksWithITunes(
  seeds: Array<{
    id: string;
    title: string;
    artist: string;
    album?: string;
    year?: string;
    art?: string | null;
    fallbackPreview?: string | null;
  }>,
  baseIndex: number,
): Promise<Track[]> {
  const results: Track[] = new Array(seeds.length);
  const concurrency = 5;

  for (let start = 0; start < seeds.length; start += concurrency) {
    const batch = seeds.slice(start, start + concurrency);
    const enriched = await Promise.all(
      batch.map(async (seed, offset) => {
        const queryLine = seed.artist
          ? `${seed.artist} - ${seed.title}`
          : seed.title;
        const itunes = await lookupTrack(queryLine, baseIndex + start + offset);
        const safePreview =
          sanitizeHttpsUrl(itunes.preview) ??
          sanitizeHttpsUrl(seed.fallbackPreview);

        return {
          id: seed.id,
          title: seed.title || itunes.title,
          artist: seed.artist || itunes.artist,
          album: itunes.album || seed.album || "",
          year: itunes.year || seed.year || "",
          genre: itunes.genre || "",
          art: sanitizeHttpsUrl(itunes.art) ?? sanitizeHttpsUrl(seed.art),
          preview: safePreview,
          matched: Boolean(safePreview || itunes.matched),
        } satisfies Track;
      }),
    );

    for (let i = 0; i < enriched.length; i++) {
      results[start + i] = enriched[i];
    }
  }

  return results;
}

async function importSpotifyLink(
  link: Extract<ParsedMusicLink, { provider: "spotify" }>,
  baseIndex: number,
  maxTracks: number,
): Promise<{ name: string; tracks: Track[] }> {
  const embedUrl = `https://open.spotify.com/embed/${link.kind}/${link.id}`;
  const html = await safeFetchAllowlisted(embedUrl, "text/html,application/xhtml+xml");

  const nextDataMatch = html.match(
    /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/,
  );
  if (!nextDataMatch?.[1]) {
    throw new Error(
      "Could not read that Spotify link. Make sure the playlist is public.",
    );
  }

  let parsed: {
    props?: { pageProps?: { state?: { data?: { entity?: SpotifyEmbedEntity } } } };
  };
  try {
    parsed = JSON.parse(nextDataMatch[1]);
  } catch {
    throw new Error("Could not parse Spotify playlist data.");
  }

  const entity = parsed?.props?.pageProps?.state?.data?.entity;
  if (!entity) {
    throw new Error(
      "Could not load tracks from that Spotify link. Make sure it is a public playlist, album, or track.",
    );
  }

  const collectionName = entity.name || entity.title || "Spotify Radio Mix";
  const coverArt =
    sanitizeHttpsUrl(
      entity.visualIdentity?.image?.[entity.visualIdentity.image.length - 1]?.url,
    ) ??
    sanitizeHttpsUrl(
      entity.coverArt?.sources?.[entity.coverArt.sources.length - 1]?.url,
    );

  if (link.kind === "track") {
    const artist =
      entity.artists
        ?.map((a) => a.name?.trim())
        .filter(Boolean)
        .join(", ") ||
      entity.subtitle ||
      "";
    const title = entity.name || entity.title || "Untitled Track";
    const year = entity.releaseDate?.isoString?.slice(0, 4) || "";
    const tracks = await enrichTracksWithITunes(
      [
        {
          id: `spotify-${link.id}-${baseIndex}`,
          title,
          artist,
          year,
          art: coverArt,
          fallbackPreview: entity.audioPreview?.url ?? null,
        },
      ],
      baseIndex,
    );
    return { name: title, tracks };
  }

  const rawList = Array.isArray(entity.trackList) ? entity.trackList : [];
  if (rawList.length === 0) {
    throw new Error(
      "That Spotify playlist appears empty or private. Make sure it is public.",
    );
  }

  const sliced = rawList.slice(0, maxTracks);
  const albumName = link.kind === "album" ? collectionName : "";
  const albumYear =
    link.kind === "album" ? entity.releaseDate?.isoString?.slice(0, 4) || "" : "";

  const seeds = sliced.map((item, idx) => ({
    id: `spotify-${link.id}-${idx}-${baseIndex + idx}`,
    title: item.title?.trim() || "Untitled Track",
    artist:
      item.subtitle?.trim() ||
      (link.kind === "album" ? entity.subtitle?.trim() || "" : ""),
    album: albumName,
    year: albumYear,
    art: link.kind === "album" ? coverArt : null,
    fallbackPreview: item.audioPreview?.url ?? null,
  }));

  const tracks = await enrichTracksWithITunes(seeds, baseIndex);
  return { name: collectionName, tracks };
}

interface ITunesLookupResult {
  wrapperType?: string;
  trackId?: number;
  collectionId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  releaseDate?: string;
  primaryGenreName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
}

async function lookupITunesByIds(
  ids: string[],
  storefront: string,
): Promise<ITunesLookupResult[]> {
  if (ids.length === 0) return [];
  const safeIds = ids.filter((id) => /^\d{5,20}$/.test(id)).slice(0, 50);
  if (safeIds.length === 0) return [];

  const lookupUrl = `https://itunes.apple.com/lookup?id=${safeIds.join(",")}&country=${encodeURIComponent(storefront)}`;
  const body = await safeFetchAllowlisted(lookupUrl, "application/json");
  const json = JSON.parse(body) as { results?: ITunesLookupResult[] };
  return Array.isArray(json.results) ? json.results : [];
}

function formatAppleArtworkTemplate(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const filled = raw
    .replace("{w}", "800")
    .replace("{h}", "800")
    .replace("{f}", "jpg");
  return sanitizeHttpsUrl(filled);
}

interface AppleTrackLockup {
  title?: string;
  artistName?: string;
  subtitleLinks?: Array<{ title?: string }>;
  tertiaryLinks?: Array<{ title?: string }>;
  artwork?: { dictionary?: { url?: string } };
  contentDescriptor?: {
    identifiers?: { storeAdamID?: string };
  };
}

interface AppleSerializedSection {
  itemKind?: string;
  items?: Array<
    AppleTrackLockup & {
      artwork?: { dictionary?: { url?: string } };
    }
  >;
}

async function importAppleMusicLink(
  link: Extract<ParsedMusicLink, { provider: "apple-music" }>,
  baseIndex: number,
  maxTracks: number,
): Promise<{ name: string; tracks: Track[] }> {
  // Single song link (/song/.../<id> or /album/.../<id>?i=<trackId>)
  if (link.kind === "song" || (link.kind === "album" && link.trackId)) {
    const targetId = link.trackId || link.id;
    const results = await lookupITunesByIds([targetId], link.storefront);
    const match = results.find((r) => r.trackName);
    if (match) {
      const art = sanitizeHttpsUrl(
        match.artworkUrl100?.replace("100x100", "800x800"),
      );
      const preview = sanitizeHttpsUrl(match.previewUrl);
      return {
        name: match.trackName || "Apple Music Track",
        tracks: [
          {
            id: `apple-${targetId}-${baseIndex}`,
            title: match.trackName || "Untitled Track",
            artist: match.artistName || "Unknown Artist",
            album: match.collectionName || "",
            year: match.releaseDate ? String(match.releaseDate).slice(0, 4) : "",
            genre: match.primaryGenreName || "",
            art,
            preview,
            matched: Boolean(preview || match.trackName),
          },
        ],
      };
    }
  }

  // Album link (/album/.../<albumId>) via fast iTunes Lookup API
  if (link.kind === "album") {
    const lookupUrl = `https://itunes.apple.com/lookup?id=${encodeURIComponent(link.id)}&entity=song&country=${encodeURIComponent(link.storefront)}`;
    try {
      const body = await safeFetchAllowlisted(lookupUrl, "application/json");
      const json = JSON.parse(body) as { results?: ITunesLookupResult[] };
      const results = Array.isArray(json.results) ? json.results : [];
      const albumInfo = results.find((r) => r.wrapperType === "collection");
      const songRows = results
        .filter((r) => r.wrapperType === "track" && r.trackName)
        .slice(0, maxTracks);

      if (songRows.length > 0) {
        const tracks: Track[] = songRows.map((item, idx) => {
          const art = sanitizeHttpsUrl(
            item.artworkUrl100?.replace("100x100", "800x800"),
          );
          const preview = sanitizeHttpsUrl(item.previewUrl);
          return {
            id: `apple-${item.trackId ?? `${link.id}-${idx}`}-${baseIndex + idx}`,
            title: item.trackName || "Untitled Track",
            artist: item.artistName || albumInfo?.artistName || "Unknown Artist",
            album: item.collectionName || albumInfo?.collectionName || "",
            year: item.releaseDate ? String(item.releaseDate).slice(0, 4) : "",
            genre: item.primaryGenreName || albumInfo?.primaryGenreName || "",
            art,
            preview,
            matched: Boolean(preview),
          };
        });
        return {
          name: albumInfo?.collectionName || "Apple Music Album",
          tracks,
        };
      }
    } catch {
      // Fall back to Apple Music HTML serialized-server-data below
    }
  }

  // Playlist or fallback album page via Apple Music serialized-server-data
  const safeSlug = encodeURIComponent(link.slug);
  const safeId = encodeURIComponent(link.id);
  const pageUrl = `https://music.apple.com/${link.storefront}/${link.kind}/${safeSlug}/${safeId}`;
  const html = await safeFetchAllowlisted(
    pageUrl,
    "text/html,application/xhtml+xml",
  );

  const ssrMatch = html.match(
    /<script type="application\/json" id="serialized-server-data">([\s\S]*?)<\/script>/,
  );
  if (!ssrMatch?.[1]) {
    throw new Error(
      "Could not read that Apple Music link. Make sure the playlist is public.",
    );
  }

  let ssrJson: {
    data?: Array<{ data?: { sections?: AppleSerializedSection[] } }>;
  };
  try {
    ssrJson = JSON.parse(ssrMatch[1]);
  } catch {
    throw new Error("Could not parse Apple Music playlist data.");
  }

  const sections = ssrJson?.data?.[0]?.data?.sections ?? [];
  const headerSection = sections.find(
    (s) => s.itemKind === "containerDetailHeaderLockup",
  );
  const headerItem = headerSection?.items?.[0];
  const playlistTitle = headerItem?.title?.trim() || "Apple Music Mix";
  const headerArt = formatAppleArtworkTemplate(
    headerItem?.artwork?.dictionary?.url,
  );

  const trackSection = sections.find((s) => s.itemKind === "trackLockup");
  const rawItems = Array.isArray(trackSection?.items) ? trackSection.items : [];
  if (rawItems.length === 0) {
    throw new Error(
      "That Apple Music playlist appears empty or private. Make sure it is shared publicly.",
    );
  }

  const sliced = rawItems.slice(0, maxTracks);
  const adamIds = sliced
    .map((item) => item.contentDescriptor?.identifiers?.storeAdamID)
    .filter((id): id is string => Boolean(id && /^\d{5,20}$/.test(id)));

  const lookupMap = new Map<string, ITunesLookupResult>();
  if (adamIds.length > 0) {
    try {
      const lookupResults = await lookupITunesByIds(adamIds, link.storefront);
      for (const row of lookupResults) {
        if (row.trackId) {
          lookupMap.set(String(row.trackId), row);
        }
      }
    } catch {
      // Fallback to individual iTunes lookup for tracks lacking preview
    }
  }

  const missingIndices: number[] = [];
  const tracks: Track[] = sliced.map((item, idx) => {
    const adamId = item.contentDescriptor?.identifiers?.storeAdamID;
    const lookedUp = adamId ? lookupMap.get(adamId) : undefined;
    const title = lookedUp?.trackName || item.title?.trim() || "Untitled Track";
    const artist =
      lookedUp?.artistName ||
      item.artistName?.trim() ||
      item.subtitleLinks?.[0]?.title?.trim() ||
      "Unknown Artist";
    const album =
      lookedUp?.collectionName ||
      item.tertiaryLinks?.[0]?.title?.trim() ||
      (link.kind === "album" ? playlistTitle : "");
    const art =
      formatAppleArtworkTemplate(item.artwork?.dictionary?.url) ??
      sanitizeHttpsUrl(lookedUp?.artworkUrl100?.replace("100x100", "800x800")) ??
      headerArt;
    const preview = sanitizeHttpsUrl(lookedUp?.previewUrl);

    if (!preview) {
      missingIndices.push(idx);
    }

    return {
      id: `apple-${adamId ?? `${link.id}-${idx}`}-${baseIndex + idx}`,
      title,
      artist,
      album,
      year: lookedUp?.releaseDate
        ? String(lookedUp.releaseDate).slice(0, 4)
        : "",
      genre: lookedUp?.primaryGenreName || "",
      art,
      preview,
      matched: Boolean(preview),
    };
  });

  if (missingIndices.length > 0) {
    const fallbackSeeds = missingIndices.map((idx) => ({
      idx,
      track: tracks[idx],
    }));
    const concurrency = 5;
    for (let start = 0; start < fallbackSeeds.length; start += concurrency) {
      const batch = fallbackSeeds.slice(start, start + concurrency);
      const resolved = await Promise.all(
        batch.map(async ({ idx, track }) => {
          const hit = await lookupTrack(
            `${track.artist} - ${track.title}`,
            baseIndex + idx,
          );
          return { idx, hit };
        }),
      );
      for (const { idx, hit } of resolved) {
        const preview = sanitizeHttpsUrl(hit.preview);
        if (preview) {
          tracks[idx] = {
            ...tracks[idx],
            preview,
            art: tracks[idx].art ?? sanitizeHttpsUrl(hit.art),
            album: tracks[idx].album || hit.album,
            year: tracks[idx].year || hit.year,
            genre: tracks[idx].genre || hit.genre,
            matched: true,
          };
        }
      }
    }
  }

  return { name: playlistTitle, tracks };
}

export async function importMusicLink(
  link: ParsedMusicLink,
  baseIndex: number,
  maxTracks: number,
): Promise<{ name: string; tracks: Track[] }> {
  if (link.provider === "spotify") {
    return importSpotifyLink(link, baseIndex, maxTracks);
  }
  return importAppleMusicLink(link, baseIndex, maxTracks);
}
