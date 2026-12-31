import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { init, miniApp, retrieveLaunchParams, viewport } from "@telegram-apps/sdk-react";
import {
  TrackRowItem,
  getTrackMonogram,
  type DropPosition,
  type PlaylistTrackRowData,
} from "./components/TrackRowItem";
import { SyncedLyricsViewport } from "./components/SyncedLyricsViewport";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string) || "http://127.0.0.1:8000";
const COVER_DB_NAME = "lyric_miniapp_covers_v1";
const COVER_STORE = "covers";
const SMALL_COVER_CACHE_KEY = "lyric_miniapp_small_covers_v1";
const DELETED_TRACKS_KEY = "lyric_miniapp_deleted_tracks_v1";
const DELETED_PLAYLISTS_KEY = "lyric_miniapp_deleted_playlists_v1";
const TRACK_ORDER_STORAGE_PREFIX = "monodeck_track_order_v1";
const TRACK_METADATA_OVERRIDES_KEY = "monodeck_track_metadata_overrides_v1";
const MAX_COVER_DATA_URL_CHARS = 2_500_000;
const STATUS_TOAST_MS = 1800;

const ALLOWED_AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".flac", ".dat"]);
const ALLOWED_AUDIO_MIME_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/flac",
  "audio/x-flac",
  "application/octet-stream",
]);

interface Track extends PlaylistTrackRowData {
  album: string | null;
  plain_lyrics: string | null;
  cover_url?: string | null;
}

interface Playlist {
  id: number;
  name: string;
}

interface LyricLine {
  time: number;
  text: string;
}

interface ExtractedId3Data {
  coverDataUrl: string | null;
  title?: string;
  artist?: string;
  album?: string;
}

interface MenuCoords {
  top: number;
  left: number;
  openUp: boolean;
}

interface TrackMetadataOverride {
  title: string;
  artist: string | null;
  album: string | null;
  synced_lrc: string | null;
  plain_lyrics: string | null;
  hasCustomCover?: boolean;
  updatedAt: number;
}

interface EditMetadataDraft {
  title: string;
  artist: string;
  album: string;
  synced_lrc: string;
  plain_lyrics: string;
  coverDataUrl: string | null;
  coverLabel: string | null;
  clearCover: boolean;
}

type UndoAction =
  | {
      kind: "delete-track";
      track: Track;
      coverDataUrl?: string;
      wasPlaying: boolean;
      previousPlaylistId: number | null;
      memberPlaylistIds: number[];
    }
  | {
      kind: "remove-from-playlist";
      track: Track;
      playlistId: number;
      playlistName: string;
    }
  | {
      kind: "delete-playlist";
      playlist: Playlist;
      tracksSnapshot: Track[];
    };

type VinylStyle = "classic" | "slate" | "holo";
type LoopMode = "off" | "track" | "queue";

interface DragSessionState {
  sourceIndex: number;
  insertIndex: number;
  targetIndex: number | null;
  position: DropPosition;
  source: "handle" | "row";
  startX: number;
  startY: number;
  pointerY: number;
  grabOffsetY: number;
  containerLeft: number;
  containerWidth: number;
  rowHeight: number;
  isDesktop: boolean;
  active: boolean;
}

interface DragOverlayState {
  sourceIndex: number;
  insertIndex: number;
  targetIndex: number | null;
  position: DropPosition;
  y: number;
  left: number;
  width: number;
  height: number;
  rowHeight: number;
  isDesktop: boolean;
  track: Track;
}

const VINYL_THEMES: Record<
  VinylStyle,
  {
    label: string;
    discBg: string;
    glow: string;
    accent: string;
    labelBg: string;
    overlayFill: string;
    overlayOpacity: number;
    grooveStroke: string;
  }
> = {
  classic: {
    label: "Classic Black",
    discBg:
      "repeating-radial-gradient(circle at 50% 50%, #07090d 0px, #07090d 2px, #171c26 3.2px, #0b0e14 5px)",
    glow: "radial-gradient(60% 65% at 50% 35%, rgba(96,165,250,0.22), rgba(11,14,20,0) 75%)",
    accent: "#60a5fa",
    labelBg: "linear-gradient(145deg, #1e293b 0%, #0b0e14 100%)",
    overlayFill: "url(#classicVinylSheen)",
    overlayOpacity: 0.42,
    grooveStroke: "rgba(255,255,255,0.12)",
  },
  slate: {
    label: "Matte Slate",
    discBg:
      "repeating-radial-gradient(circle at 50% 50%, #161d29 0px, #161d29 2px, #2b3648 3.2px, #121722 5px)",
    glow: "radial-gradient(60% 65% at 50% 35%, rgba(148,163,184,0.22), rgba(11,14,20,0) 75%)",
    accent: "#93c5fd",
    labelBg: "linear-gradient(145deg, #334155 0%, #0b0e14 100%)",
    overlayFill: "url(#slateVinylSheen)",
    overlayOpacity: 0.34,
    grooveStroke: "rgba(226,232,240,0.11)",
  },
  holo: {
    label: "Holographic",
    discBg:
      "conic-gradient(from 120deg, rgba(125,211,252,0.18), rgba(196,181,253,0.18), rgba(110,231,183,0.16), rgba(96,165,250,0.2), rgba(125,211,252,0.18)), repeating-radial-gradient(circle at 50% 50%, #0a0d14 0px, #0a0d14 2px, #20283a 3.5px, #0d111a 5px)",
    glow: "radial-gradient(60% 65% at 45% 30%, rgba(167,139,250,0.22), rgba(96,165,250,0.16) 50%, rgba(11,14,20,0) 78%)",
    accent: "#a5b4fc",
    labelBg: "linear-gradient(145deg, #3730a3 0%, #0f172a 100%)",
    overlayFill: "url(#holoVinylSheen)",
    overlayOpacity: 0.38,
    grooveStroke: "rgba(196,181,253,0.14)",
  },
};

const ShuffleIcon = memo(function ShuffleIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <polyline points="16 3 21 3 21 8" />
      <line x1="4" y1="20" x2="21" y2="3" />
      <polyline points="21 16 21 21 16 21" />
      <line x1="15" y1="15" x2="21" y2="21" />
      <line x1="4" y1="4" x2="9" y2="9" />
    </svg>
  );
});

const RepeatIcon = memo(function RepeatIcon({ mode }: { mode: LoopMode }) {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
      {mode === "track" && (
        <text x="12" y="14.5" textAnchor="middle" fill="currentColor" stroke="none" fontSize="7.5" fontWeight="700">
          1
        </text>
      )}
    </svg>
  );
});

const PrevFilledIcon = memo(function PrevFilledIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: "block" }}>
      <rect x="4.5" y="5" width="2.4" height="14" rx="1" />
      <path d="M19.2 5.7c0-.7-.8-1.1-1.4-.7l-8.6 6.3c-.5.4-.5 1.1 0 1.5l8.6 6.3c.6.4 1.4 0 1.4-.7V5.7z" />
    </svg>
  );
});

const NextFilledIcon = memo(function NextFilledIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: "block" }}>
      <path d="M4.8 5.7c0-.7.8-1.1 1.4-.7l8.6 6.3c.5.4.5 1.1 0 1.5l-8.6 6.3c-.6.4-1.4 0-1.4-.7V5.7z" />
      <rect x="17.1" y="5" width="2.4" height="14" rx="1" />
    </svg>
  );
});

const PlayFilledIcon = memo(function PlayFilledIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: "block", marginLeft: size <= 16 ? 1 : 2 }}>
      <path d="M7.3 5.2c0-.8.9-1.2 1.5-.8l10.6 6.8c.6.4.6 1.2 0 1.6L8.8 20.8c-.6.4-1.5 0-1.5-.8V5.2z" />
    </svg>
  );
});

const PauseFilledIcon = memo(function PauseFilledIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: "block" }}>
      <rect x="6.2" y="5" width="3.8" height="14" rx="1.2" />
      <rect x="14" y="5" width="3.8" height="14" rx="1.2" />
    </svg>
  );
});

const MoreVerticalIcon = memo(function MoreVerticalIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="5" r="1.25" />
      <circle cx="12" cy="12" r="1.25" />
      <circle cx="12" cy="19" r="1.25" />
    </svg>
  );
});

function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

function isSupportedAudioFile(file: File): boolean {
  const ext = getFileExtension(file.name);
  if (!ALLOWED_AUDIO_EXTENSIONS.has(ext)) return false;
  if (!file.type) return true;
  const mime = file.type.toLowerCase();
  if (ext === ".dat") return mime === "application/octet-stream" || mime.startsWith("audio/");
  return ALLOWED_AUDIO_MIME_TYPES.has(mime) || mime.startsWith("audio/");
}

function parseLRC(lrcText: string | null): LyricLine[] {
  if (!lrcText) return [];
  const regex = /^\[(\d{2}):(\d{2}(?:\.\d{1,3})?)\](.*)$/;
  return lrcText
    .split(/\r?\n/)
    .map((line) => {
      const m = line.trim().match(regex);
      if (!m) return null;
      const time = parseInt(m[1], 10) * 60 + parseFloat(m[2]);
      if (!Number.isFinite(time)) return null;
      return { time, text: m[3].trim() };
    })
    .filter((x): x is LyricLine => Boolean(x));
}

function findActiveLyricIndex(lyrics: LyricLine[], currentTime: number): number {
  if (lyrics.length === 0) return -1;
  let lo = 0;
  let hi = lyrics.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lyrics[mid].time <= currentTime) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function formatTime(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getTelegramUserId(): number {
  try {
    const lp = retrieveLaunchParams();
    const id = lp.tgWebAppData?.user?.id;
    if (typeof id === "number") return id;
  } catch {
    // Browser dev fallback
  }
  return 1001;
}

function readIdSet(key: string): Set<number> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return new Set();
    const arr = JSON.parse(raw) as number[];
    return new Set(arr.filter((n) => Number.isFinite(n)));
  } catch {
    return new Set();
  }
}

function writeIdSet(key: string, set: Set<number>): void {
  try {
    localStorage.setItem(key, JSON.stringify(Array.from(set)));
  } catch {
    // Ignore storage errors
  }
}

function getTrackOrderStorageKey(userId: number, playlistId: number | null): string {
  return `${TRACK_ORDER_STORAGE_PREFIX}:${userId}:${playlistId === null ? "all" : `playlist:${playlistId}`}`;
}

function readSavedTrackOrder(userId: number, playlistId: number | null): number[] {
  try {
    const raw = localStorage.getItem(getTrackOrderStorageKey(userId, playlistId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as number[];
    return Array.isArray(parsed) ? parsed.filter((id) => Number.isFinite(id)) : [];
  } catch {
    return [];
  }
}

function writeSavedTrackOrder(userId: number, playlistId: number | null, trackIds: number[]): void {
  try {
    localStorage.setItem(getTrackOrderStorageKey(userId, playlistId), JSON.stringify(trackIds));
  } catch {
    // Ignore storage errors
  }
}

function applySavedOrder<T extends { id: number }>(items: T[], savedIds: number[]): T[] {
  if (savedIds.length === 0 || items.length <= 1) return items;
  const rank = new Map<number, number>();
  savedIds.forEach((id, idx) => rank.set(id, idx));
  return [...items].sort((a, b) => {
    const ra = rank.get(a.id);
    const rb = rank.get(b.id);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return 0;
  });
}

function readTrackMetadataOverrides(): Record<number, TrackMetadataOverride> {
  try {
    const raw = localStorage.getItem(TRACK_METADATA_OVERRIDES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<TrackMetadataOverride>>;
    if (!parsed || typeof parsed !== "object") return {};

    const result: Record<number, TrackMetadataOverride> = {};
    for (const [key, entry] of Object.entries(parsed)) {
      const id = Number(key);
      if (!Number.isFinite(id) || !entry || typeof entry !== "object") continue;
      if (typeof entry.title !== "string") continue;
      result[id] = {
        title: entry.title,
        artist: typeof entry.artist === "string" ? entry.artist : null,
        album: typeof entry.album === "string" ? entry.album : null,
        synced_lrc: typeof entry.synced_lrc === "string" ? entry.synced_lrc : null,
        plain_lyrics: typeof entry.plain_lyrics === "string" ? entry.plain_lyrics : null,
        hasCustomCover: Boolean(entry.hasCustomCover),
        updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : 0,
      };
    }
    return result;
  } catch {
    return {};
  }
}

function writeTrackMetadataOverride(
  trackId: number,
  override: TrackMetadataOverride
): { ok: true; map: Record<number, TrackMetadataOverride> } | { ok: false; error: string } {
  const current = readTrackMetadataOverrides();
  const nextMap: Record<number, TrackMetadataOverride> = {
    ...current,
    [trackId]: override,
  };

  let serialized = "";
  try {
    serialized = JSON.stringify(nextMap);
  } catch {
    return { ok: false, error: "Could not serialize metadata changes for storage." };
  }

  try {
    localStorage.setItem(TRACK_METADATA_OVERRIDES_KEY, serialized);
    return { ok: true, map: nextMap };
  } catch (err) {
    const isQuota =
      err instanceof DOMException &&
      (err.name === "QuotaExceededError" || err.name === "NS_ERROR_DOM_QUOTA_REACHED");
    return {
      ok: false,
      error: isQuota
        ? "Browser storage quota reached. Shorten lyrics or clear unused cached covers."
        : "Failed to save metadata changes to local storage.",
    };
  }
}

function deleteTrackMetadataOverride(trackId: number): void {
  try {
    const current = readTrackMetadataOverrides();
    if (!(trackId in current)) return;
    const next = { ...current };
    delete next[trackId];
    localStorage.setItem(TRACK_METADATA_OVERRIDES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
}

function applyMetadataOverrideToTrack(track: Track, override?: TrackMetadataOverride): Track {
  if (!override) return track;
  return {
    ...track,
    title: override.title || track.title,
    artist: override.artist,
    album: override.album,
    synced_lrc: override.synced_lrc,
    plain_lyrics: override.plain_lyrics,
  };
}

function applyMetadataOverridesToTracks(
  list: Track[],
  overrides: Record<number, TrackMetadataOverride>
): Track[] {
  if (list.length === 0) return list;
  let changed = false;
  const next = list.map((track) => {
    const ov = overrides[track.id];
    if (!ov) return track;
    changed = true;
    return applyMetadataOverrideToTrack(track, ov);
  });
  return changed ? next : list;
}

function decodeSynchsafe(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function decodeUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function decodeTextFrame(data: Uint8Array): string {
  if (data.length === 0) return "";
  const encoding = data[0];
  const payload = data.subarray(1);
  try {
    if (encoding === 0) return new TextDecoder("latin1").decode(payload).replace(/\0+$/, "").trim();
    if (encoding === 3) return new TextDecoder("utf-8").decode(payload).replace(/\0+$/, "").trim();
    if (encoding === 1 || encoding === 2) return new TextDecoder("utf-16").decode(payload).replace(/\0+$/, "").trim();
  } catch {
    // Ignore malformed text frame
  }
  return "";
}

function parseApicFrame(data: Uint8Array): { mime: string; imageBytes: Uint8Array } | null {
  if (data.length < 4) return null;
  const encoding = data[0];
  let cursor = 1;
  const mimeStart = cursor;
  while (cursor < data.length && data[cursor] !== 0) cursor++;
  const rawMime = new TextDecoder("latin1").decode(data.subarray(mimeStart, cursor)).trim().toLowerCase();
  const mime = rawMime === "image/jpg" || !rawMime ? "image/jpeg" : rawMime;
  cursor++;
  if (cursor >= data.length) return null;
  cursor++;
  if (encoding === 1 || encoding === 2) {
    while (cursor + 1 < data.length) {
      if (data[cursor] === 0 && data[cursor + 1] === 0) {
        cursor += 2;
        break;
      }
      cursor += 2;
    }
  } else {
    while (cursor < data.length && data[cursor] !== 0) cursor++;
    cursor++;
  }
  if (cursor >= data.length) return null;
  const imageBytes = data.subarray(cursor);
  if (imageBytes.byteLength < 32) return null;
  return { mime, imageBytes };
}

function bufferToDataUrl(bytes: Uint8Array, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const blob = new Blob([new Uint8Array(bytes)], { type: mime });
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error || new Error("Failed to read cover blob"));
    reader.readAsDataURL(blob);
  });
}

function findMp4Box(bytes: Uint8Array, start: number, end: number, targetType: string): [number, number] | null {
  let offset = start;
  while (offset + 8 <= end) {
    let size = decodeUint32BE(bytes, offset);
    const type = new TextDecoder("latin1").decode(bytes.subarray(offset + 4, offset + 8));
    let headerSize = 8;
    if (size === 1 && offset + 16 <= end) {
      const hi = decodeUint32BE(bytes, offset + 8);
      const lo = decodeUint32BE(bytes, offset + 12);
      size = hi * 0x100000000 + lo;
      headerSize = 16;
    }
    if (size < headerSize || offset + size > end) break;
    if (type === targetType) return [offset + headerSize, offset + size];
    offset += size;
  }
  return null;
}

async function extractCoverFromFlac(file: File): Promise<string | null> {
  try {
    const slice = file.slice(0, Math.min(file.size, 8 * 1024 * 1024));
    const bytes = new Uint8Array(await slice.arrayBuffer());
    if (bytes.length < 8 || new TextDecoder("latin1").decode(bytes.subarray(0, 4)) !== "fLaC") return null;
    let offset = 4;
    while (offset + 4 <= bytes.length) {
      const header = bytes[offset];
      const isLast = (header & 0x80) !== 0;
      const blockType = header & 0x7f;
      const length = (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
      const bodyStart = offset + 4;
      const bodyEnd = bodyStart + length;
      if (bodyEnd > bytes.length) break;
      if (blockType === 6 && length >= 32) {
        let p = bodyStart + 4;
        const mimeLen = decodeUint32BE(bytes, p);
        p += 4 + mimeLen;
        const descLen = decodeUint32BE(bytes, p);
        p += 4 + descLen + 16;
        const dataLen = decodeUint32BE(bytes, p);
        p += 4;
        if (p + dataLen <= bodyEnd && dataLen > 32) {
          const imgBytes = bytes.subarray(p, p + dataLen);
          return await bufferToDataUrl(imgBytes, detectImageMime(imgBytes) || "image/jpeg");
        }
      }
      offset = bodyEnd;
      if (isLast) break;
    }
  } catch {
    // Ignore parse error
  }
  return null;
}

async function extractCoverFromM4a(file: File): Promise<string | null> {
  try {
    const slice = file.slice(0, Math.min(file.size, 8 * 1024 * 1024));
    const bytes = new Uint8Array(await slice.arrayBuffer());
    const moov = findMp4Box(bytes, 0, bytes.length, "moov");
    if (!moov) return null;
    const udta = findMp4Box(bytes, moov[0], moov[1], "udta");
    if (!udta) return null;
    const metaBox = findMp4Box(bytes, udta[0], udta[1], "meta");
    if (!metaBox) return null;
    const ilst = findMp4Box(bytes, metaBox[0] + 4, metaBox[1], "ilst");
    if (!ilst) return null;
    const covr = findMp4Box(bytes, ilst[0], ilst[1], "covr");
    if (!covr) return null;
    const dataBox = findMp4Box(bytes, covr[0], covr[1], "data");
    if (!dataBox) return null;
    const imgBytes = bytes.subarray(dataBox[0] + 8, dataBox[1]);
    if (imgBytes.byteLength < 32) return null;
    return await bufferToDataUrl(imgBytes, detectImageMime(imgBytes) || "image/jpeg");
  } catch {
    // Ignore parse error
  }
  return null;
}

async function extractId3FromMp3(file: File): Promise<ExtractedId3Data> {
  try {
    const headSlice = file.slice(0, Math.min(file.size, 4 * 1024 * 1024));
    const bytes = new Uint8Array(await headSlice.arrayBuffer());
    if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return { coverDataUrl: null };
    const majorVersion = bytes[3];
    const tagSize = decodeSynchsafe(bytes, 6);
    const endOffset = Math.min(bytes.length, 10 + tagSize);
    let offset = 10;
    let title: string | undefined;
    let artist: string | undefined;
    let album: string | undefined;
    let coverDataUrl: string | null = null;
    while (offset + 10 <= endOffset) {
      const frameId = new TextDecoder("latin1").decode(bytes.subarray(offset, offset + 4));
      if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
      const frameSize = majorVersion === 4 ? decodeSynchsafe(bytes, offset + 4) : decodeUint32BE(bytes, offset + 4);
      if (frameSize <= 0 || offset + 10 + frameSize > endOffset) break;
      const frameData = bytes.subarray(offset + 10, offset + 10 + frameSize);
      if (frameId === "TIT2" && !title) title = decodeTextFrame(frameData) || undefined;
      if (frameId === "TPE1" && !artist) artist = decodeTextFrame(frameData) || undefined;
      if (frameId === "TALB" && !album) album = decodeTextFrame(frameData) || undefined;
      if (frameId === "APIC" && !coverDataUrl) {
        const parsed = parseApicFrame(frameData);
        if (parsed) coverDataUrl = await bufferToDataUrl(parsed.imageBytes, parsed.mime);
      }
      offset += 10 + frameSize;
    }
    return { coverDataUrl, title, artist, album };
  } catch {
    return { coverDataUrl: null };
  }
}

async function extractAudioMetadata(file: File): Promise<ExtractedId3Data> {
  const ext = getFileExtension(file.name);
  const mime = file.type.toLowerCase();
  if (ext === ".mp3" || mime === "audio/mpeg" || mime === "audio/mp3") return extractId3FromMp3(file);
  if (ext === ".flac" || mime === "audio/flac" || mime === "audio/x-flac") return { coverDataUrl: await extractCoverFromFlac(file) };
  if (ext === ".m4a" || mime === "audio/mp4" || mime === "audio/x-m4a" || mime === "audio/m4a") return { coverDataUrl: await extractCoverFromM4a(file) };
  return { coverDataUrl: null };
}

function openCoverDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(COVER_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(COVER_STORE)) db.createObjectStore(COVER_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveCoverToCache(trackId: number, dataUrl: string): Promise<void> {
  const db = await openCoverDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(COVER_STORE, "readwrite");
        tx.objectStore(COVER_STORE).put(dataUrl, String(trackId));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  if (dataUrl.length < 120_000) {
    try {
      const raw = localStorage.getItem(SMALL_COVER_CACHE_KEY);
      const map: Record<string, string> = raw ? JSON.parse(raw) : {};
      map[String(trackId)] = dataUrl;
      localStorage.setItem(SMALL_COVER_CACHE_KEY, JSON.stringify(map));
    } catch {
      // Ignore quota exceeded
    }
  }
}

async function deleteCoverFromCache(trackId: number): Promise<void> {
  const db = await openCoverDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(COVER_STORE, "readwrite");
        tx.objectStore(COVER_STORE).delete(String(trackId));
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  try {
    const raw = localStorage.getItem(SMALL_COVER_CACHE_KEY);
    if (raw) {
      const map = JSON.parse(raw) as Record<string, string>;
      delete map[String(trackId)];
      localStorage.setItem(SMALL_COVER_CACHE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage errors
  }
}

async function loadAllCachedCovers(): Promise<Record<number, string>> {
  const result: Record<number, string> = {};
  try {
    const raw = localStorage.getItem(SMALL_COVER_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) {
        const id = Number(k);
        if (Number.isFinite(id) && typeof v === "string") result[id] = v;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  const db = await openCoverDb();
  if (db) {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(COVER_STORE, "readonly");
        const store = tx.objectStore(COVER_STORE);
        const keysReq = store.getAllKeys();
        const valsReq = store.getAll();
        keysReq.onsuccess = () => {
          valsReq.onsuccess = () => {
            const keys = keysReq.result as IDBValidKey[];
            const vals = valsReq.result as string[];
            for (let i = 0; i < keys.length; i++) {
              const id = Number(keys[i]);
              if (Number.isFinite(id) && typeof vals[i] === "string") result[id] = vals[i];
            }
            resolve();
          };
          valsReq.onerror = () => resolve();
        };
        keysReq.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
    db.close();
  }
  return result;
}

interface FilterPillProps {
  playlist: Playlist;
  active: boolean;
  isMenuOpen: boolean;
  onSelect: (playlistId: number) => void;
  onToggleMenu: (playlistId: number, btn: HTMLButtonElement) => void;
  setTriggerRef: (playlistId: number, el: HTMLButtonElement | null) => void;
}

const FilterPill = memo(function FilterPill({
  playlist,
  active,
  isMenuOpen,
  onSelect,
  onToggleMenu,
  setTriggerRef,
}: FilterPillProps) {
  return (
    <div className={`playlist-pill-wrap filter-item${active ? " is-active" : ""}`}>
      <button type="button" aria-pressed={active} className="playlist-pill-label" onClick={() => onSelect(playlist.id)}>
        {playlist.name}
      </button>
      <button
        ref={(el) => setTriggerRef(playlist.id, el)}
        type="button"
        className="playlist-more-btn"
        aria-label={`Options for playlist ${playlist.name}`}
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        onClick={(e) => {
          e.stopPropagation();
          onToggleMenu(playlist.id, e.currentTarget);
        }}
      >
        <MoreVerticalIcon size={15} />
      </button>
    </div>
  );
});

export function App() {
  const userId = useMemo(() => getTelegramUserId(), []);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [lyricsSnapToken, setLyricsSnapToken] = useState(0);
  const [uploading, setUploading] = useState(false);

  const [allTracksCount, setAllTracksCount] = useState<number | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [playlistMembership, setPlaylistMembership] = useState<Record<number, number[]>>({});
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<number | null>(null);
  const [showNewPlaylist, setShowNewPlaylist] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [creatingPlaylist, setCreatingPlaylist] = useState(false);
  const [status, setStatus] = useState("");
  const [audioError, setAudioError] = useState<string | null>(null);
  const [vinylStyle, setVinylStyle] = useState<VinylStyle>("classic");
  const [loopMode, setLoopMode] = useState<LoopMode>("off");
  const [shuffleEnabled, setShuffleEnabled] = useState(false);
  const [lyricsPreviewOpen, setLyricsPreviewOpen] = useState(false);
  const [lyricsExpanded, setLyricsExpanded] = useState(false);
  const [coverMap, setCoverMap] = useState<Record<number, string>>({});
  const [brokenCovers, setBrokenCovers] = useState<Record<number, boolean>>({});
  const [undoAction, setUndoAction] = useState<UndoAction | null>(null);

  const [dragOverlay, setDragOverlay] = useState<DragOverlayState | null>(null);
  const dragSessionRef = useRef<DragSessionState | null>(null);
  const dragGhostRef = useRef<HTMLDivElement | null>(null);
  const dragAutoScrollRafRef = useRef<number | null>(null);
  const dragAutoScrollSpeedRef = useRef(0);
  const mobileListRef = useRef<HTMLUListElement | null>(null);
  const sidebarTracksScrollRef = useRef<HTMLUListElement | null>(null);
  const mobileRowRefs = useRef<(HTMLLIElement | null)[]>([]);
  const sidebarRowRefs = useRef<(HTMLLIElement | null)[]>([]);

  const [openMenuTrackId, setOpenMenuTrackId] = useState<number | null>(null);
  const [menuCoords, setMenuCoords] = useState<MenuCoords | null>(null);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [inlineCreatePlaylist, setInlineCreatePlaylist] = useState(false);
  const [inlinePlaylistName, setInlinePlaylistName] = useState("");
  const menuPanelRef = useRef<HTMLDivElement | null>(null);
  const triggerRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const [openMenuPlaylistId, setOpenMenuPlaylistId] = useState<number | null>(null);
  const [playlistMenuCoords, setPlaylistMenuCoords] = useState<MenuCoords | null>(null);
  const [confirmDeletePlaylistId, setConfirmDeletePlaylistId] = useState<number | null>(null);
  const playlistMenuPanelRef = useRef<HTMLDivElement | null>(null);
  const playlistTriggerRefs = useRef<Record<number, HTMLButtonElement | null>>({});

  const [renamingPlaylist, setRenamingPlaylist] = useState<Playlist | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [savingRename, setSavingRename] = useState(false);

  const [editingTrack, setEditingTrack] = useState<Track | null>(null);
  const [editDraft, setEditDraft] = useState<EditMetadataDraft>({
    title: "",
    artist: "",
    album: "",
    synced_lrc: "",
    plain_lyrics: "",
    coverDataUrl: null,
    coverLabel: null,
    clearCover: false,
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const playAfterSwitchTimerRef = useRef<number | null>(null);
  const pendingAutoPlayIdRef = useRef<number | null>(null);
  const autoPlayTriggeredForIdRef = useRef<number | null>(null);
  const [audioSrc, setAudioSrc] = useState<string>("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [rowElapsedSec, setRowElapsedSec] = useState(0);
  const [volume, setVolume] = useState(0.85);

  const seekSliderRef = useRef<HTMLInputElement | null>(null);
  const modalSeekSliderRef = useRef<HTMLInputElement | null>(null);
  const currentTimeLabelRef = useRef<HTMLSpanElement | null>(null);
  const modalCurrentTimeLabelRef = useRef<HTMLSpanElement | null>(null);
  const durationLabelRef = useRef<HTMLSpanElement | null>(null);
  const modalDurationLabelRef = useRef<HTMLSpanElement | null>(null);
  const tonearmGroupRef = useRef<SVGGElement | null>(null);

  const durationRef = useRef(0);
  const currentTimeRef = useRef(0);
  const lastFormattedTimeRef = useRef("0:00");
  const lastRowSecRef = useRef(-1);

  const lyricsRef = useRef<LyricLine[]>([]);
  const activeIndexRef = useRef(-1);
  const tracksRef = useRef<Track[]>([]);
  const currentTrackRef = useRef<Track | null>(null);
  const loopModeRef = useRef<LoopMode>("off");
  const shuffleEnabledRef = useRef(false);
  const isPlayingRef = useRef(false);

  const vinylDiscGroupRef = useRef<SVGGElement | null>(null);
  const vinylAngleRef = useRef(0);
  const lastVinylRafTsRef = useRef<number | null>(null);
  const lastAudioTimeRef = useRef<number | null>(null);
  const coastVelocityRef = useRef(0);

  const undoTimerRef = useRef<number | null>(null);
  const statusTimerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  const showStatus = useCallback((msg: string) => {
    if (statusTimerRef.current !== null) {
      window.clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
    }
    setStatus(msg);
    if (!msg) return;
    statusTimerRef.current = window.setTimeout(() => {
      statusTimerRef.current = null;
      if (isMountedRef.current) {
        setStatus("");
      }
    }, STATUS_TOAST_MS);
  }, []);

  const cancelCreatePlaylist = useCallback(() => {
    setShowNewPlaylist(false);
    setNewPlaylistName("");
  }, []);

  const lyrics = useMemo(() => parseLRC(currentTrack?.synced_lrc ?? null), [currentTrack]);
  const theme = VINYL_THEMES[vinylStyle];

  const activeMenuTrack = useMemo(
    () => (openMenuTrackId === null ? null : tracks.find((t) => t.id === openMenuTrackId) ?? null),
    [openMenuTrackId, tracks]
  );

  const activeMenuPlaylist = useMemo(
    () => (openMenuPlaylistId === null ? null : playlists.find((p) => p.id === openMenuPlaylistId) ?? null),
    [openMenuPlaylistId, playlists]
  );

  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key;
      if (key === "+" || key === "=" || key === "-" || key === "_" || key === "0") {
        e.preventDefault();
      }
    };

    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    durationRef.current = duration;
    const formattedDur = formatTime(duration);
    if (durationLabelRef.current) durationLabelRef.current.textContent = formattedDur;
    if (modalDurationLabelRef.current) modalDurationLabelRef.current.textContent = formattedDur;
  }, [duration]);

  useEffect(() => {
    lyricsRef.current = lyrics;
  }, [lyrics]);

  useEffect(() => {
    activeIndexRef.current = activeIndex;
  }, [activeIndex]);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  useEffect(() => {
    loopModeRef.current = loopMode;
    if (audioRef.current) {
      audioRef.current.loop = loopMode === "track";
    }
  }, [loopMode]);

  useEffect(() => {
    shuffleEnabledRef.current = shuffleEnabled;
  }, [shuffleEnabled]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const applyPlaybackVisuals = useCallback((t: number, dur: number, playing: boolean) => {
    const safeT = Number.isFinite(t) && t >= 0 ? t : 0;
    const safeDur = Number.isFinite(dur) && dur > 0 ? dur : 0;
    currentTimeRef.current = safeT;

    const wholeSec = Math.floor(safeT);
    if (wholeSec !== lastRowSecRef.current) {
      lastRowSecRef.current = wholeSec;
      setRowElapsedSec(wholeSec);
    }

    const ratio = safeDur > 0 ? Math.min(1, Math.max(0, safeT / safeDur)) : 0;
    const pct = ratio * 100;
    const sliderBg = `linear-gradient(to right, #F3F4F6 ${pct}%, #2A2E37 ${pct}%)`;
    const maxVal = safeDur > 0 ? safeDur : 100;
    const sliderVal = Math.min(safeT, maxVal);

    if (seekSliderRef.current) {
      seekSliderRef.current.max = String(maxVal);
      seekSliderRef.current.value = String(sliderVal);
      seekSliderRef.current.style.background = sliderBg;
    }
    if (modalSeekSliderRef.current) {
      modalSeekSliderRef.current.max = String(maxVal);
      modalSeekSliderRef.current.value = String(sliderVal);
      modalSeekSliderRef.current.style.background = sliderBg;
    }

    const formatted = formatTime(safeT);
    if (formatted !== lastFormattedTimeRef.current) {
      lastFormattedTimeRef.current = formatted;
      if (currentTimeLabelRef.current) currentTimeLabelRef.current.textContent = formatted;
      if (modalCurrentTimeLabelRef.current) modalCurrentTimeLabelRef.current.textContent = formatted;
    }

    if (tonearmGroupRef.current) {
      const armAngle = playing ? 18 + ratio * 17 : -28;
      tonearmGroupRef.current.style.transform = `rotate(${armAngle}deg)`;
    }

    const nextIdx = findActiveLyricIndex(lyricsRef.current, safeT);
    if (nextIdx !== activeIndexRef.current) {
      activeIndexRef.current = nextIdx;
      setActiveIndex(nextIdx);
    }
  }, []);

  const playAudioSafely = useCallback((el: HTMLAudioElement | null) => {
    if (!el) return;
    const promise = el.play();
    if (promise && typeof promise.catch === "function") {
      promise.catch((err: unknown) => {
        const name = err instanceof DOMException ? err.name : "";
        if (name === "NotAllowedError" || name === "AbortError") {
          console.info(`[audio] Playback deferred (${name}):`, err);
        } else {
          console.warn("[audio] Playback failed:", err);
        }
      });
    }
  }, []);

  const revokeObjectAudioUrl = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  }, []);

  const clearPendingPlayTimer = useCallback(() => {
    if (playAfterSwitchTimerRef.current !== null) {
      window.clearTimeout(playAfterSwitchTimerRef.current);
      playAfterSwitchTimerRef.current = null;
    }
  }, []);

  const resetDeckForTrackSwitch = useCallback(() => {
    clearPendingPlayTimer();
    lastAudioTimeRef.current = null;
    lastRowSecRef.current = -1;
    coastVelocityRef.current = 0;
    vinylAngleRef.current = 0;
    if (vinylDiscGroupRef.current) {
      vinylDiscGroupRef.current.style.transform = "rotate(0deg)";
    }
    if (tonearmGroupRef.current) {
      tonearmGroupRef.current.style.transform = "rotate(-28deg)";
    }
    setRowElapsedSec(0);
    setActiveIndex(-1);
    activeIndexRef.current = -1;
    setLyricsSnapToken((n) => n + 1);
  }, [clearPendingPlayTimer]);

  const schedulePlayAfterSwitch = useCallback(
    (trackId: number) => {
      clearPendingPlayTimer();
      playAfterSwitchTimerRef.current = window.setTimeout(() => {
        playAfterSwitchTimerRef.current = null;
        if (pendingAutoPlayIdRef.current !== trackId) return;
        if (autoPlayTriggeredForIdRef.current === trackId) return;
        autoPlayTriggeredForIdRef.current = trackId;
        playAudioSafely(audioRef.current);
      }, 60);
    },
    [clearPendingPlayTimer, playAudioSafely]
  );

  const startTrackWithAutoPlay = useCallback(
    (track: Track) => {
      resetDeckForTrackSwitch();
      pendingAutoPlayIdRef.current = track.id;
      autoPlayTriggeredForIdRef.current = null;
      setCurrentTrack(track);
      schedulePlayAfterSwitch(track.id);
    },
    [resetDeckForTrackSwitch, schedulePlayAfterSwitch]
  );

  const triggerAutoPlayIfReady = useCallback(
    (el: HTMLAudioElement | null, trackId: number | undefined) => {
      if (!el || trackId == null) return;
      if (pendingAutoPlayIdRef.current !== trackId) return;
      if (autoPlayTriggeredForIdRef.current === trackId) return;
      autoPlayTriggeredForIdRef.current = trackId;
      clearPendingPlayTimer();
      playAudioSafely(el);
    },
    [clearPendingPlayTimer, playAudioSafely]
  );

  const advanceQueue = useCallback(
    (source: "ended" | "next" | "prev") => {
      const list = tracksRef.current;
      const cur = currentTrackRef.current;
      if (list.length === 0 || !cur) {
        setIsPlaying(false);
        return;
      }

      const mode = loopModeRef.current;
      if (source === "ended" && mode === "track") {
        const el = audioRef.current;
        if (el) {
          el.currentTime = 0;
          lastAudioTimeRef.current = 0;
          playAudioSafely(el);
        }
        return;
      }

      const dir: -1 | 1 = source === "prev" ? -1 : 1;
      const idx = list.findIndex((t) => t.id === cur.id);

      let nextTrack: Track | null = null;
      if (shuffleEnabledRef.current && list.length > 1) {
        const candidates = list.filter((t) => t.id !== cur.id);
        nextTrack = candidates[Math.floor(Math.random() * candidates.length)] ?? null;
      } else if (source === "ended") {
        if (idx >= 0 && idx < list.length - 1) {
          nextTrack = list[idx + 1];
        } else if (mode === "queue") {
          nextTrack = list[0];
        }
      } else {
        const safeIdx = idx >= 0 ? idx : 0;
        nextTrack = list[(safeIdx + dir + list.length) % list.length] ?? null;
      }

      if (!nextTrack) {
        pendingAutoPlayIdRef.current = null;
        autoPlayTriggeredForIdRef.current = null;
        clearPendingPlayTimer();
        setIsPlaying(false);
        applyPlaybackVisuals(0, durationRef.current, false);
        if (tonearmGroupRef.current) {
          tonearmGroupRef.current.style.transform = "rotate(-28deg)";
        }
        return;
      }

      startTrackWithAutoPlay(nextTrack);
    },
    [applyPlaybackVisuals, clearPendingPlayTimer, playAudioSafely, startTrackWithAutoPlay]
  );

  const handleEnded = useCallback(() => {
    advanceQueue("ended");
  }, [advanceQueue]);

  useEffect(() => {
    let rafId = 0;
    const DEG_PER_SEC = 24;

    const tick = (now: number) => {
      const prevTs = lastVinylRafTsRef.current;
      lastVinylRafTsRef.current = now;
      const dtSec = prevTs == null ? 0 : Math.min(0.1, Math.max(0, (now - prevTs) / 1000));

      const audio = audioRef.current;
      const playing = isPlayingRef.current;

      if (playing && audio && Number.isFinite(audio.currentTime)) {
        const t = audio.currentTime;
        const prevT = lastAudioTimeRef.current;
        if (prevT != null) {
          const deltaT = t - prevT;
          if (Math.abs(deltaT) < 2) {
            vinylAngleRef.current = (vinylAngleRef.current + deltaT * DEG_PER_SEC) % 360;
          } else {
            vinylAngleRef.current = (vinylAngleRef.current + dtSec * DEG_PER_SEC) % 360;
          }
        } else {
          vinylAngleRef.current = (vinylAngleRef.current + dtSec * DEG_PER_SEC) % 360;
        }
        lastAudioTimeRef.current = t;
        coastVelocityRef.current = DEG_PER_SEC;

        const dur = audio.duration && Number.isFinite(audio.duration) ? audio.duration : durationRef.current;
        applyPlaybackVisuals(t, dur, true);
      } else {
        lastAudioTimeRef.current = null;
        if (coastVelocityRef.current > 0.08 && dtSec > 0) {
          vinylAngleRef.current = (vinylAngleRef.current + coastVelocityRef.current * dtSec) % 360;
          coastVelocityRef.current *= Math.pow(0.08, dtSec);
        } else {
          coastVelocityRef.current = 0;
        }
      }

      if (vinylAngleRef.current < 0) vinylAngleRef.current += 360;
      const group = vinylDiscGroupRef.current;
      if (group) group.style.transform = `rotate(${vinylAngleRef.current.toFixed(3)}deg)`;

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      lastVinylRafTsRef.current = null;
    };
  }, [applyPlaybackVisuals]);

  const commitTrackReorder = useCallback(
    (sourceIndex: number, insertIndex: number) => {
      setTracks((prev) => {
        if (sourceIndex < 0 || sourceIndex >= prev.length) return prev;
        const next = [...prev];
        const [moved] = next.splice(sourceIndex, 1);
        const adjustedInsert = insertIndex > sourceIndex ? insertIndex - 1 : insertIndex;
        const clampedInsert = Math.max(0, Math.min(next.length, adjustedInsert));
        if (clampedInsert === sourceIndex) return prev;
        next.splice(clampedInsert, 0, moved);

        writeSavedTrackOrder(
          userId,
          selectedPlaylistId,
          next.map((t) => t.id)
        );
        showStatus(`Reordered "${moved.title}"`);
        return next;
      });
    },
    [selectedPlaylistId, showStatus, userId]
  );

  const measurePlaylistBounds = useCallback((isDesktop: boolean) => {
    const container = isDesktop ? sidebarTracksScrollRef.current : mobileListRef.current;
    if (!container) {
      return {
        left: 16,
        width: Math.max(240, window.innerWidth - 32),
        top: 76,
        bottom: window.innerHeight - 24,
        scrollHeight: 0,
        clientHeight: 0,
      };
    }
    const style = window.getComputedStyle(container);
    const padLeft = parseFloat(style.paddingLeft) || 0;
    const padRight = parseFloat(style.paddingRight) || 0;
    const rect = container.getBoundingClientRect();
    return {
      left: rect.left + padLeft,
      width: Math.max(160, rect.width - padLeft - padRight),
      top: rect.top,
      bottom: rect.bottom,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    };
  }, []);

  const syncDragContainerBounds = useCallback(() => {
    const session = dragSessionRef.current;
    if (!session || !session.active) return;
    const bounds = measurePlaylistBounds(session.isDesktop);
    session.containerLeft = bounds.left;
    session.containerWidth = bounds.width;
    setDragOverlay((prev) =>
      prev
        ? {
            ...prev,
            left: bounds.left,
            width: bounds.width,
          }
        : prev
    );
  }, [measurePlaylistBounds]);

  const computeDropTarget = useCallback((clientY: number, isDesktop: boolean, sourceIndex: number) => {
    const refs = isDesktop ? sidebarRowRefs.current : mobileRowRefs.current;
    let bestIndex: number | null = null;
    let bestPosition: DropPosition = null;
    let insertIndex = sourceIndex;

    for (let i = 0; i < refs.length; i++) {
      const el = refs[i];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (clientY >= rect.top - 6 && clientY <= rect.bottom + 6) {
        bestIndex = i;
        const before = clientY < rect.top + rect.height / 2;
        bestPosition = before ? "before" : "after";
        insertIndex = before ? i : i + 1;
        break;
      }
    }

    return { targetIndex: bestIndex, position: bestPosition, insertIndex };
  }, []);

  const stopDragAutoScroll = useCallback(() => {
    dragAutoScrollSpeedRef.current = 0;
    if (dragAutoScrollRafRef.current !== null) {
      cancelAnimationFrame(dragAutoScrollRafRef.current);
      dragAutoScrollRafRef.current = null;
    }
  }, []);

  const stepDragAutoScroll = useCallback(() => {
    const session = dragSessionRef.current;
    const speed = dragAutoScrollSpeedRef.current;
    if (!session || !session.active || speed === 0) {
      dragAutoScrollRafRef.current = null;
      return;
    }

    const container = session.isDesktop ? sidebarTracksScrollRef.current : mobileListRef.current;
    if (container && container.scrollHeight > container.clientHeight + 4) {
      container.scrollTop += speed;
    }

    const nextDrop = computeDropTarget(session.pointerY, session.isDesktop, session.sourceIndex);
    session.targetIndex = nextDrop.targetIndex;
    session.position = nextDrop.position;
    session.insertIndex = nextDrop.insertIndex;

    setDragOverlay((prev) =>
      prev
        ? {
            ...prev,
            targetIndex: nextDrop.targetIndex,
            position: nextDrop.position,
            insertIndex: nextDrop.insertIndex,
          }
        : prev
    );

    dragAutoScrollRafRef.current = requestAnimationFrame(stepDragAutoScroll);
  }, [computeDropTarget]);

  const updateEdgeAutoScroll = useCallback(
    (clientY: number, isDesktop: boolean) => {
      const EDGE_ZONE = 52;
      const MAX_SPEED = 10;
      const bounds = measurePlaylistBounds(isDesktop);
      if (bounds.scrollHeight <= bounds.clientHeight + 4) {
        stopDragAutoScroll();
        return;
      }

      const topEdge = bounds.top;
      const bottomEdge = bounds.bottom;

      let speed = 0;
      if (clientY < topEdge + EDGE_ZONE) {
        const ratio = Math.min(1, Math.max(0, (topEdge + EDGE_ZONE - clientY) / EDGE_ZONE));
        speed = -Math.max(2, ratio * MAX_SPEED);
      } else if (clientY > bottomEdge - EDGE_ZONE) {
        const ratio = Math.min(1, Math.max(0, (clientY - (bottomEdge - EDGE_ZONE)) / EDGE_ZONE));
        speed = Math.max(2, ratio * MAX_SPEED);
      }

      dragAutoScrollSpeedRef.current = speed;
      if (speed !== 0 && dragAutoScrollRafRef.current === null) {
        dragAutoScrollRafRef.current = requestAnimationFrame(stepDragAutoScroll);
      } else if (speed === 0) {
        stopDragAutoScroll();
      }
    },
    [measurePlaylistBounds, stepDragAutoScroll, stopDragAutoScroll]
  );

  const handleDragStartRow = useCallback(
    (index: number, source: "handle" | "row", clientX: number, clientY: number) => {
      const track = tracksRef.current[index];
      if (!track) return;
      const isDesktop = window.matchMedia("(min-width: 1024px)").matches;
      const rowEl = (isDesktop ? sidebarRowRefs.current : mobileRowRefs.current)[index];
      const rect = rowEl?.getBoundingClientRect();
      const bounds = measurePlaylistBounds(isDesktop);
      const rowHeight = rect?.height ?? 58;
      const y = rect?.top ?? clientY - rowHeight / 2;

      const session: DragSessionState = {
        sourceIndex: index,
        insertIndex: index,
        targetIndex: index,
        position: null,
        source,
        startX: clientX,
        startY: clientY,
        pointerY: clientY,
        grabOffsetY: clientY - y,
        containerLeft: bounds.left,
        containerWidth: bounds.width,
        rowHeight,
        isDesktop,
        active: source === "handle",
      };
      dragSessionRef.current = session;

      if (source === "handle") {
        setDragOverlay({
          sourceIndex: index,
          insertIndex: index,
          targetIndex: index,
          position: null,
          y,
          left: bounds.left,
          width: bounds.width,
          height: rowHeight,
          rowHeight,
          isDesktop,
          track,
        });
        updateEdgeAutoScroll(clientY, isDesktop);
      }
    },
    [measurePlaylistBounds, updateEdgeAutoScroll]
  );

  const handleRowPointerMove = useCallback(
    (clientX: number, clientY: number) => {
      const session = dragSessionRef.current;
      if (!session) return;

      session.pointerY = clientY;

      const distY = Math.abs(clientY - session.startY);
      const dist = Math.hypot(clientX - session.startX, clientY - session.startY);
      if (!session.active) {
        if (dist < 6 || distY < 4) return;
        session.active = true;
      }

      const bounds = measurePlaylistBounds(session.isDesktop);
      session.containerLeft = bounds.left;
      session.containerWidth = bounds.width;

      const y = clientY - session.grabOffsetY;
      if (dragGhostRef.current) {
        dragGhostRef.current.style.transform = `translate3d(0, ${y}px, 0) scale(1.02)`;
      }

      const nextDrop = computeDropTarget(clientY, session.isDesktop, session.sourceIndex);
      session.targetIndex = nextDrop.targetIndex;
      session.position = nextDrop.position;
      session.insertIndex = nextDrop.insertIndex;

      const track = tracksRef.current[session.sourceIndex];
      if (!track) return;

      setDragOverlay({
        sourceIndex: session.sourceIndex,
        insertIndex: nextDrop.insertIndex,
        targetIndex: nextDrop.targetIndex,
        position: nextDrop.position,
        y,
        left: bounds.left,
        width: bounds.width,
        height: session.rowHeight,
        rowHeight: session.rowHeight,
        isDesktop: session.isDesktop,
        track,
      });

      updateEdgeAutoScroll(clientY, session.isDesktop);
    },
    [computeDropTarget, measurePlaylistBounds, updateEdgeAutoScroll]
  );

  const handleRowPointerUp = useCallback(() => {
    stopDragAutoScroll();
    const session = dragSessionRef.current;
    dragSessionRef.current = null;
    setDragOverlay(null);
    if (!session || !session.active) return;
    if (session.insertIndex !== session.sourceIndex) {
      commitTrackReorder(session.sourceIndex, session.insertIndex);
    }
  }, [commitTrackReorder, stopDragAutoScroll]);

  const getRowShiftOffset = useCallback(
    (index: number): number => {
      if (!dragOverlay || index === dragOverlay.sourceIndex) return 0;
      const { sourceIndex, insertIndex, rowHeight } = dragOverlay;
      if (insertIndex > sourceIndex && index > sourceIndex && index < insertIndex) {
        return -rowHeight;
      }
      if (insertIndex < sourceIndex && index >= insertIndex && index < sourceIndex) {
        return rowHeight;
      }
      return 0;
    },
    [dragOverlay]
  );

  useEffect(() => {
    const onWindowPointerMove = (e: PointerEvent) => {
      if (!dragSessionRef.current) return;
      handleRowPointerMove(e.clientX, e.clientY);
    };
    const onWindowPointerUp = () => {
      if (!dragSessionRef.current) return;
      handleRowPointerUp();
    };
    const onViewportSync = () => {
      if (!dragSessionRef.current) return;
      syncDragContainerBounds();
    };
    window.addEventListener("pointermove", onWindowPointerMove, { passive: true });
    window.addEventListener("pointerup", onWindowPointerUp);
    window.addEventListener("pointercancel", onWindowPointerUp);
    window.addEventListener("resize", onViewportSync, { passive: true });
    window.addEventListener("scroll", onViewportSync, { passive: true });

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            if (dragSessionRef.current) syncDragContainerBounds();
          })
        : null;
    if (observer) {
      if (sidebarTracksScrollRef.current) observer.observe(sidebarTracksScrollRef.current);
      if (mobileListRef.current) observer.observe(mobileListRef.current);
    }

    return () => {
      window.removeEventListener("pointermove", onWindowPointerMove);
      window.removeEventListener("pointerup", onWindowPointerUp);
      window.removeEventListener("pointercancel", onWindowPointerUp);
      window.removeEventListener("resize", onViewportSync);
      window.removeEventListener("scroll", onViewportSync);
      observer?.disconnect();
    };
  }, [handleRowPointerMove, handleRowPointerUp, syncDragContainerBounds]);

  const closeOverflowMenu = useCallback(
    (restoreFocus = false) => {
      const prevId = openMenuTrackId;
      setOpenMenuTrackId(null);
      setMenuCoords(null);
      setSubmenuOpen(false);
      setInlineCreatePlaylist(false);
      setInlinePlaylistName("");
      if (restoreFocus && prevId !== null) {
        window.setTimeout(() => triggerRefs.current[prevId]?.focus(), 0);
      }
    },
    [openMenuTrackId]
  );

  const closePlaylistMenu = useCallback(
    (restoreFocus = false) => {
      const prevId = openMenuPlaylistId;
      setOpenMenuPlaylistId(null);
      setPlaylistMenuCoords(null);
      setConfirmDeletePlaylistId(null);
      if (restoreFocus && prevId !== null) {
        window.setTimeout(() => playlistTriggerRefs.current[prevId]?.focus(), 0);
      }
    },
    [openMenuPlaylistId]
  );

  function computeMenuCoords(btn: HTMLButtonElement, estimatedHeight = 256, width = 248): MenuCoords {
    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.min(width, window.innerWidth - 24);
    const margin = 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < estimatedHeight && rect.top > estimatedHeight;
    const rawTop = openUp ? rect.top - estimatedHeight - 6 : rect.bottom + 6;
    const top = Math.max(margin, Math.min(rawTop, window.innerHeight - estimatedHeight - margin));
    const rawLeft = rect.right - menuWidth;
    const left = Math.max(margin, Math.min(rawLeft, window.innerWidth - menuWidth - margin));
    return { top, left, openUp };
  }

  const toggleRowMenu = useCallback(
    (trackId: number, btn: HTMLButtonElement) => {
      closePlaylistMenu(false);
      if (openMenuTrackId === trackId) {
        closeOverflowMenu(false);
        return;
      }
      setMenuCoords(computeMenuCoords(btn, 256, 248));
      setOpenMenuTrackId(trackId);
      setSubmenuOpen(false);
      setInlineCreatePlaylist(false);
      setInlinePlaylistName("");
    },
    [openMenuTrackId, closeOverflowMenu, closePlaylistMenu]
  );

  const togglePlaylistMenu = useCallback(
    (playlistId: number, btn: HTMLButtonElement) => {
      closeOverflowMenu(false);
      if (openMenuPlaylistId === playlistId) {
        closePlaylistMenu(false);
        return;
      }
      setPlaylistMenuCoords(computeMenuCoords(btn, 148, 204));
      setOpenMenuPlaylistId(playlistId);
      setConfirmDeletePlaylistId(null);
    },
    [openMenuPlaylistId, closeOverflowMenu, closePlaylistMenu]
  );

  const setTrackTriggerRef = useCallback((trackId: number, el: HTMLButtonElement | null) => {
    triggerRefs.current[trackId] = el;
  }, []);

  const setPlaylistTriggerRef = useCallback((playlistId: number, el: HTMLButtonElement | null) => {
    playlistTriggerRefs.current[playlistId] = el;
  }, []);

  const handleCoverError = useCallback((trackId: number) => {
    setBrokenCovers((prev) => (prev[trackId] ? prev : { ...prev, [trackId]: true }));
  }, []);

  function markTrackInPlaylist(trackId: number, playlistId: number, present: boolean) {
    setPlaylistMembership((prev) => {
      const existing = new Set(prev[trackId] ?? []);
      if (present) existing.add(playlistId);
      else existing.delete(playlistId);
      return { ...prev, [trackId]: Array.from(existing) };
    });
  }

  function scheduleUndo(action: UndoAction) {
    setUndoAction(action);
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    undoTimerRef.current = window.setTimeout(() => setUndoAction(null), 5000);
  }

  async function syncMembershipForPlaylists(list: Playlist[]) {
    const map: Record<number, number[]> = {};
    await Promise.all(
      list.map(async (pl) => {
        try {
          const res = await fetch(`${API_BASE}/api/playlists/${pl.id}/tracks`);
          if (!res.ok) return;
          const plTracks: Track[] = await res.json();
          for (const t of plTracks) {
            if (!map[t.id]) map[t.id] = [];
            if (!map[t.id].includes(pl.id)) map[t.id].push(pl.id);
          }
        } catch {
          // Ignore individual playlist fetch failure
        }
      })
    );
    setPlaylistMembership((prev) => ({ ...prev, ...map }));
  }

  async function loadPlaylists() {
    const res = await fetch(`${API_BASE}/api/playlists?telegram_user_id=${userId}`);
    if (!res.ok) return;
    const data: Playlist[] = await res.json();
    const deletedIds = readIdSet(DELETED_PLAYLISTS_KEY);
    const filtered = data.filter((p) => !deletedIds.has(p.id));
    setPlaylists(filtered);
    await syncMembershipForPlaylists(filtered);
  }

  async function loadTracksForView(playlistId: number | null) {
    const url =
      playlistId === null
        ? `${API_BASE}/api/tracks?telegram_user_id=${userId}`
        : `${API_BASE}/api/playlists/${playlistId}/tracks`;

    const res = await fetch(url);
    if (!res.ok) return;
    const data: Track[] = await res.json();
    const deletedIds = readIdSet(DELETED_TRACKS_KEY);
    const filtered = data.filter((t) => !deletedIds.has(t.id));
    const ordered = applySavedOrder(filtered, readSavedTrackOrder(userId, playlistId));
    const overrides = readTrackMetadataOverrides();
    const hydrated = applyMetadataOverridesToTracks(ordered, overrides);

    setTracks(hydrated);
    if (playlistId === null) {
      setAllTracksCount(hydrated.length);
    }

    if (playlistId !== null) {
      setPlaylistMembership((prev) => {
        const next = { ...prev };
        for (const t of hydrated) {
          const set = new Set(next[t.id] ?? []);
          set.add(playlistId);
          next[t.id] = Array.from(set);
        }
        return next;
      });
    }

    setCurrentTrack((prev) => {
      const match = prev ? hydrated.find((t) => t.id === prev.id) : undefined;
      if (match) return match;
      return hydrated.length > 0 ? hydrated[0] : null;
    });
  }

  useEffect(() => {
    isMountedRef.current = true;
    try {
      init();
      if (miniApp.mount.isAvailable()) miniApp.mount();
      if (viewport.mount.isAvailable()) viewport.mount();
    } catch {
      // Outside Telegram WebView
    }
    loadAllCachedCovers().then((cached) => setCoverMap(cached));
    loadPlaylists();
    loadTracksForView(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!lyricsExpanded && !editingTrack && !renamingPlaylist) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function handleModalKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        if (renamingPlaylist) setRenamingPlaylist(null);
        else if (editingTrack) {
          setEditingTrack(null);
          setEditError(null);
        } else setLyricsExpanded(false);
      }
    }
    document.addEventListener("keydown", handleModalKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", handleModalKeyDown);
    };
  }, [lyricsExpanded, editingTrack, renamingPlaylist]);

  useEffect(() => {
    if (openMenuTrackId === null) return;
    function handlePointerDown(e: MouseEvent | TouchEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (menuPanelRef.current?.contains(target)) return;
      const trigger = openMenuTrackId !== null ? triggerRefs.current[openMenuTrackId] : null;
      if (trigger?.contains(target)) return;
      closeOverflowMenu(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeOverflowMenu(true);
      }
    }
    function handleScroll() {
      closeOverflowMenu(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, { passive: true });
    document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    window.addEventListener("resize", handleScroll);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll);
      document.removeEventListener("scroll", handleScroll, { capture: true });
      window.removeEventListener("resize", handleScroll);
    };
  }, [openMenuTrackId, closeOverflowMenu]);

  useEffect(() => {
    if (openMenuPlaylistId === null) return;
    function handlePointerDown(e: MouseEvent | TouchEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (playlistMenuPanelRef.current?.contains(target)) return;
      const trigger = openMenuPlaylistId !== null ? playlistTriggerRefs.current[openMenuPlaylistId] : null;
      if (trigger?.contains(target)) return;
      closePlaylistMenu(false);
    }
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closePlaylistMenu(true);
      }
    }
    function handleScroll() {
      closePlaylistMenu(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, { passive: true });
    document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    window.addEventListener("resize", handleScroll);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll);
      document.removeEventListener("scroll", handleScroll, { capture: true });
      window.removeEventListener("resize", handleScroll);
    };
  }, [openMenuPlaylistId, closePlaylistMenu]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    revokeObjectAudioUrl();
    setAudioError(null);

    if (!currentTrack) {
      pendingAutoPlayIdRef.current = null;
      autoPlayTriggeredForIdRef.current = null;
      resetDeckForTrackSwitch();
      setAudioSrc("");
      setIsPlaying(false);
      setDuration(0);
      setLyricsPreviewOpen(false);
      setLyricsExpanded(false);
      applyPlaybackVisuals(0, 0, false);
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
        audioRef.current.load();
      }
      return;
    }

    resetDeckForTrackSwitch();
    const nextDur = currentTrack.duration_sec ?? 0;
    setAudioSrc(`${API_BASE}/api/tracks/${currentTrack.id}/audio`);
    setDuration(nextDur);
    setIsPlaying(false);
    lastFormattedTimeRef.current = "";
    applyPlaybackVisuals(0, nextDur, false);
  }, [currentTrack?.id, currentTrack?.duration_sec, revokeObjectAudioUrl, resetDeckForTrackSwitch, applyPlaybackVisuals]);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      stopDragAutoScroll();
      revokeObjectAudioUrl();
      clearPendingPlayTimer();
      if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
      if (statusTimerRef.current !== null) {
        window.clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
    };
  }, [revokeObjectAudioUrl, clearPendingPlayTimer, stopDragAutoScroll]);

  const resolveCoverSrc = useCallback(
    (track: PlaylistTrackRowData): string | null => {
      if (brokenCovers[track.id]) return null;
      if (coverMap[track.id]) return coverMap[track.id];
      const fullTrack = (track as Track).cover_url;
      if (fullTrack) return fullTrack.startsWith("http") ? fullTrack : `${API_BASE}${fullTrack}`;
      return null;
    },
    [brokenCovers, coverMap]
  );

  const toggleShuffle = useCallback(() => {
    setShuffleEnabled((prev) => {
      const next = !prev;
      showStatus(next ? "Shuffle enabled" : "Shuffle disabled");
      return next;
    });
  }, [showStatus]);

  const cycleLoopMode = useCallback(() => {
    setLoopMode((prev) => {
      const next: LoopMode = prev === "off" ? "track" : prev === "track" ? "queue" : "off";
      showStatus(next === "off" ? "Loop off" : next === "track" ? "Looping current track" : "Looping queue");
      return next;
    });
  }, [showStatus]);

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrackRef.current || !audioSrc) return;
    if (el.paused) {
      pendingAutoPlayIdRef.current = currentTrackRef.current.id;
      autoPlayTriggeredForIdRef.current = currentTrackRef.current.id;
      playAudioSafely(el);
    } else {
      pendingAutoPlayIdRef.current = null;
      clearPendingPlayTimer();
      el.pause();
    }
  }, [audioSrc, clearPendingPlayTimer, playAudioSafely]);

  const handleCueToGroove = useCallback(() => {
    const el = audioRef.current;
    if (!el || !currentTrackRef.current) return;
    const rawDur = el.duration && Number.isFinite(el.duration) ? el.duration : durationRef.current;
    if (rawDur > 0 && currentTimeRef.current >= rawDur - 1) {
      el.currentTime = 0;
      applyPlaybackVisuals(0, rawDur, true);
    }
    pendingAutoPlayIdRef.current = currentTrackRef.current.id;
    autoPlayTriggeredForIdRef.current = currentTrackRef.current.id;
    playAudioSafely(el);
  }, [applyPlaybackVisuals, playAudioSafely]);

  const handleSelectTrack = useCallback(
    (rowTrack: PlaylistTrackRowData) => {
      const fullTrack = tracksRef.current.find((t) => t.id === rowTrack.id) ?? (rowTrack as Track);
      if (currentTrackRef.current?.id === fullTrack.id && audioRef.current && audioSrc) {
        if (audioRef.current.paused) {
          pendingAutoPlayIdRef.current = fullTrack.id;
          autoPlayTriggeredForIdRef.current = fullTrack.id;
          playAudioSafely(audioRef.current);
        } else {
          pendingAutoPlayIdRef.current = null;
          clearPendingPlayTimer();
          audioRef.current.pause();
        }
        return;
      }
      startTrackWithAutoPlay(fullTrack);
    },
    [audioSrc, clearPendingPlayTimer, playAudioSafely, startTrackWithAutoPlay]
  );

  const handlePlayNowFromMenu = useCallback(
    (track: Track) => {
      closeOverflowMenu(false);
      startTrackWithAutoPlay(track);
    },
    [closeOverflowMenu, startTrackWithAutoPlay]
  );

  const openEditTrackModal = useCallback(
    (track: Track) => {
      closeOverflowMenu(false);
      const latestTrack = tracksRef.current.find((t) => t.id === track.id) ?? track;
      const override = readTrackMetadataOverrides()[latestTrack.id];
      const merged = applyMetadataOverrideToTrack(latestTrack, override);
      const existingCover = resolveCoverSrc(merged);

      setEditError(null);
      setEditingTrack(merged);
      setEditDraft({
        title: merged.title,
        artist: merged.artist ?? "",
        album: merged.album ?? "",
        synced_lrc: merged.synced_lrc ?? "",
        plain_lyrics: merged.plain_lyrics ?? "",
        coverDataUrl: existingCover,
        coverLabel: existingCover ? "Current cover art" : null,
        clearCover: false,
      });
    },
    [closeOverflowMenu, resolveCoverSrc]
  );

  function handleEditCoverFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setEditError("Please choose a valid image file (PNG, JPEG, or WebP).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : null;
      if (!result) {
        setEditError("Could not read selected cover image.");
        return;
      }
      if (result.length > MAX_COVER_DATA_URL_CHARS) {
        setEditError("Cover image is too large for browser storage. Pick a smaller image.");
        return;
      }
      setEditError(null);
      setEditDraft((prev) => ({
        ...prev,
        coverDataUrl: result,
        coverLabel: file.name,
        clearCover: false,
      }));
    };
    reader.onerror = () => setEditError("Failed to load selected cover image.");
    reader.readAsDataURL(file);
  }

  async function handleSaveEditTrack(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTrack) return;

    const trackId = editingTrack.id;
    const nextTitle = editDraft.title.trim() || editingTrack.title;
    const nextArtist = editDraft.artist.trim() || null;
    const nextAlbum = editDraft.album.trim() || null;
    const nextLrc = editDraft.synced_lrc.trim() ? editDraft.synced_lrc : null;
    const nextPlain = editDraft.plain_lyrics.trim() ? editDraft.plain_lyrics : null;
    const hasCustomCover = !editDraft.clearCover && Boolean(editDraft.coverDataUrl?.startsWith("data:"));

    setSavingEdit(true);
    setEditError(null);

    const overrideRecord: TrackMetadataOverride = {
      title: nextTitle,
      artist: nextArtist,
      album: nextAlbum,
      synced_lrc: nextLrc,
      plain_lyrics: nextPlain,
      hasCustomCover,
      updatedAt: Date.now(),
    };

    const persisted = writeTrackMetadataOverride(trackId, overrideRecord);
    if (!persisted.ok) {
      setSavingEdit(false);
      setEditError(persisted.error);
      showStatus(persisted.error);
      return;
    }

    if (editDraft.clearCover) {
      await deleteCoverFromCache(trackId);
      setCoverMap((prev) => {
        const next = { ...prev };
        delete next[trackId];
        return next;
      });
      setBrokenCovers((prev) => ({ ...prev, [trackId]: false }));
    } else if (editDraft.coverDataUrl?.startsWith("data:")) {
      await saveCoverToCache(trackId, editDraft.coverDataUrl);
      setCoverMap((prev) => ({ ...prev, [trackId]: editDraft.coverDataUrl! }));
      setBrokenCovers((prev) => ({ ...prev, [trackId]: false }));
    }

    const mergeTrack = (t: Track): Track =>
      t.id === trackId
        ? {
            ...t,
            title: nextTitle,
            artist: nextArtist,
            album: nextAlbum,
            synced_lrc: nextLrc,
            plain_lyrics: nextPlain,
            cover_url: editDraft.clearCover ? null : t.cover_url,
          }
        : t;

    setTracks((prev) => prev.map(mergeTrack));
    setCurrentTrack((prev) => (prev ? mergeTrack(prev) : prev));

    try {
      const res = await fetch(`${API_BASE}/api/tracks/${trackId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: nextTitle,
          artist: nextArtist,
          album: nextAlbum,
          synced_lrc: nextLrc,
          plain_lyrics: nextPlain,
        }),
      });
      if (res.ok) {
        const serverTrack = (await res.json().catch(() => null)) as Partial<Track> | null;
        if (serverTrack) {
          const synced = (t: Track): Track =>
            t.id === trackId
              ? applyMetadataOverrideToTrack({ ...t, ...serverTrack }, overrideRecord)
              : t;
          setTracks((prev) => prev.map(synced));
          setCurrentTrack((prev) => (prev ? synced(prev) : prev));
        }
      }
      setEditingTrack(null);
      showStatus(`Saved tags & lyrics for "${nextTitle}"`);
    } catch {
      setEditingTrack(null);
      showStatus(`Saved "${nextTitle}" offline (will persist across reloads)`);
    } finally {
      setSavingEdit(false);
    }
  }

  const handleSeek = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const nextTime = parseFloat(e.target.value);
      if (!Number.isFinite(nextTime)) return;
      const maxDur =
        audioRef.current?.duration && Number.isFinite(audioRef.current.duration)
          ? audioRef.current.duration
          : durationRef.current;
      const clamped = maxDur > 0 ? Math.min(Math.max(0, nextTime), maxDur) : Math.max(0, nextTime);
      if (audioRef.current) {
        audioRef.current.currentTime = clamped;
        lastAudioTimeRef.current = clamped;
      }
      lastRowSecRef.current = Math.floor(clamped);
      setRowElapsedSec(Math.floor(clamped));
      setLyricsSnapToken((n) => n + 1);
      applyPlaybackVisuals(clamped, maxDur, isPlayingRef.current);
    },
    [applyPlaybackVisuals]
  );

  const handleSeekToLine = useCallback(
    (line: LyricLine, index: number) => {
      if (!Number.isFinite(line.time)) return;
      const el = audioRef.current;
      const rawDuration = el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : durationRef.current;
      const targetTime = rawDuration > 0 ? Math.min(Math.max(0, line.time), rawDuration) : Math.max(0, line.time);
      if (el) {
        el.currentTime = targetTime;
        lastAudioTimeRef.current = targetTime;
        if (el.paused) playAudioSafely(el);
      }
      activeIndexRef.current = index;
      setActiveIndex(index);
      setLyricsSnapToken((n) => n + 1);
      applyPlaybackVisuals(targetTime, rawDuration, true);
    },
    [applyPlaybackVisuals, playAudioSafely]
  );

  const handleSelectPlaylist = useCallback(
    async (playlistId: number | null) => {
      closeOverflowMenu(false);
      closePlaylistMenu(false);
      setSelectedPlaylistId((prev) => {
        const nextId = prev === playlistId ? null : playlistId;
        setActiveIndex(-1);
        activeIndexRef.current = -1;
        setLyricsSnapToken((n) => n + 1);
        void loadTracksForView(nextId);
        return nextId;
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [closeOverflowMenu, closePlaylistMenu]
  );

  const openRenamePlaylistModal = useCallback(
    (playlist: Playlist) => {
      closePlaylistMenu(false);
      setRenamingPlaylist(playlist);
      setRenameValue(playlist.name);
    },
    [closePlaylistMenu]
  );

  async function handleSaveRenamePlaylist(e: React.FormEvent) {
    e.preventDefault();
    if (!renamingPlaylist) return;
    const trimmed = renameValue.trim();
    if (!trimmed) return;
    setSavingRename(true);
    const targetId = renamingPlaylist.id;
    setPlaylists((prev) => prev.map((p) => (p.id === targetId ? { ...p, name: trimmed } : p)));
    setRenamingPlaylist(null);
    try {
      const res = await fetch(`${API_BASE}/api/playlists/${targetId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      if (res.ok) {
        const updated: Playlist = await res.json().catch(() => ({ id: targetId, name: trimmed }));
        setPlaylists((prev) => prev.map((p) => (p.id === targetId ? updated : p)));
      }
      showStatus(`Renamed playlist to "${trimmed}"`);
    } catch {
      showStatus(`Renamed playlist to "${trimmed}" locally`);
    } finally {
      setSavingRename(false);
    }
  }

  async function handleCreatePlaylist(e: React.FormEvent) {
    e.preventDefault();
    const name = newPlaylistName.trim();
    if (!name) return;
    setCreatingPlaylist(true);
    try {
      const res = await fetch(`${API_BASE}/api/playlists`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ telegram_user_id: userId, name }),
      });
      if (!res.ok) throw new Error(`Failed to create playlist (${res.status})`);
      const created: Playlist = await res.json();
      const deletedSet = readIdSet(DELETED_PLAYLISTS_KEY);
      if (deletedSet.delete(created.id)) writeIdSet(DELETED_PLAYLISTS_KEY, deletedSet);
      setPlaylists((prev) => [created, ...prev]);
      setNewPlaylistName("");
      setShowNewPlaylist(false);
      showStatus(`Created playlist "${created.name}"`);
    } catch (err) {
      showStatus(err instanceof Error ? err.message : "Playlist creation failed");
    } finally {
      setCreatingPlaylist(false);
    }
  }

  async function handleToggleTrackInPlaylist(track: Track, playlistId: number) {
    const pl = playlists.find((p) => p.id === playlistId);
    const alreadyIn = (playlistMembership[track.id] ?? []).includes(playlistId);
    if (alreadyIn) {
      markTrackInPlaylist(track.id, playlistId, false);
      if (selectedPlaylistId === playlistId) {
        const remaining = tracks.filter((t) => t.id !== track.id);
        setTracks(remaining);
        if (currentTrack?.id === track.id) setCurrentTrack(remaining[0] ?? null);
      }
      scheduleUndo({ kind: "remove-from-playlist", track, playlistId, playlistName: pl?.name ?? "Playlist" });
      showStatus(`Removed "${track.title}" from "${pl?.name ?? "playlist"}"`);
      try {
        await fetch(`${API_BASE}/api/playlists/${playlistId}/tracks/${track.id}`, { method: "DELETE" });
      } catch {
        // Keep optimistic UI state
      }
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/playlists/${playlistId}/tracks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track_id: track.id }),
      });
      if (!res.ok) throw new Error(`Failed to add track (${res.status})`);
      markTrackInPlaylist(track.id, playlistId, true);
      showStatus(`Added "${track.title}" to "${pl?.name || "playlist"}"`);
      if (selectedPlaylistId === playlistId) await loadTracksForView(playlistId);
    } catch (err) {
      showStatus(err instanceof Error ? err.message : "Could not add track to playlist");
    }
  }

  async function handleCreatePlaylistAndAddTrack(e: React.FormEvent, track: Track) {
    e.preventDefault();
    const name = inlinePlaylistName.trim();
    if (!name) return;
    setCreatingPlaylist(true);
    try {
      const res = await fetch(`${API_BASE}/api/playlists`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ telegram_user_id: userId, name }),
      });
      if (!res.ok) throw new Error(`Failed to create playlist (${res.status})`);
      const created: Playlist = await res.json();
      setPlaylists((prev) => [created, ...prev]);
      await fetch(`${API_BASE}/api/playlists/${created.id}/tracks`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ track_id: track.id }),
      });
      markTrackInPlaylist(track.id, created.id, true);
      setInlinePlaylistName("");
      setInlineCreatePlaylist(false);
      closeOverflowMenu(false);
      showStatus(`Added "${track.title}" to new playlist "${created.name}"`);
    } catch (err) {
      showStatus(err instanceof Error ? err.message : "Could not create playlist");
    } finally {
      setCreatingPlaylist(false);
    }
  }

  async function handleRemoveFromPlaylist(track: Track) {
    if (selectedPlaylistId === null) return;
    const playlistId = selectedPlaylistId;
    const playlistName = playlists.find((p) => p.id === playlistId)?.name ?? "Playlist";
    closeOverflowMenu(false);
    markTrackInPlaylist(track.id, playlistId, false);
    const remaining = tracks.filter((t) => t.id !== track.id);
    setTracks(remaining);
    if (currentTrack?.id === track.id) setCurrentTrack(remaining[0] ?? null);
    scheduleUndo({ kind: "remove-from-playlist", track, playlistId, playlistName });
    showStatus(`Removed "${track.title}" from "${playlistName}"`);
    try {
      await fetch(`${API_BASE}/api/playlists/${playlistId}/tracks/${track.id}`, { method: "DELETE" });
    } catch {
      // Keep optimistic UI state
    }
  }

  async function handleDeleteTrack(track: Track) {
    closeOverflowMenu(false);
    clearPendingPlayTimer();
    const wasPlaying = currentTrack?.id === track.id && isPlaying;
    const previousPlaylistId = selectedPlaylistId;
    const memberPlaylistIds = playlistMembership[track.id] ?? [];
    const coverDataUrl = coverMap[track.id];

    const deletedSet = readIdSet(DELETED_TRACKS_KEY);
    deletedSet.add(track.id);
    writeIdSet(DELETED_TRACKS_KEY, deletedSet);
    deleteTrackMetadataOverride(track.id);

    const remaining = tracks.filter((t) => t.id !== track.id);
    setTracks(remaining);
    if (selectedPlaylistId === null) {
      setAllTracksCount(remaining.length);
    } else {
      setAllTracksCount((prev) => (prev === null ? null : Math.max(0, prev - 1)));
    }

    if (currentTrack?.id === track.id) {
      pendingAutoPlayIdRef.current = null;
      autoPlayTriggeredForIdRef.current = null;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.removeAttribute("src");
        audioRef.current.load();
      }
      revokeObjectAudioUrl();
      setIsPlaying(false);
      setCurrentTrack(remaining[0] ?? null);
    }

    setCoverMap((prev) => {
      const next = { ...prev };
      delete next[track.id];
      return next;
    });
    await deleteCoverFromCache(track.id);

    scheduleUndo({ kind: "delete-track", track, coverDataUrl, wasPlaying, previousPlaylistId, memberPlaylistIds });
    showStatus(`Deleted "${track.title}"`);

    try {
      await fetch(`${API_BASE}/api/tracks/${track.id}`, { method: "DELETE" });
    } catch {
      // Tombstone keeps it hidden on reload
    }
  }

  const handleDeletePlaylist = useCallback(
    async (playlist: Playlist) => {
      closePlaylistMenu(false);
      const tracksSnapshot = selectedPlaylistId === playlist.id ? [...tracks] : [];
      const deletedSet = readIdSet(DELETED_PLAYLISTS_KEY);
      deletedSet.add(playlist.id);
      writeIdSet(DELETED_PLAYLISTS_KEY, deletedSet);
      setPlaylists((prev) => prev.filter((p) => p.id !== playlist.id));
      if (selectedPlaylistId === playlist.id) {
        setSelectedPlaylistId(null);
        await loadTracksForView(null);
      }
      scheduleUndo({ kind: "delete-playlist", playlist, tracksSnapshot });
      showStatus(`Deleted playlist "${playlist.name}"`);
      try {
        await fetch(`${API_BASE}/api/playlists/${playlist.id}`, { method: "DELETE" });
      } catch {
        // Tombstone keeps it hidden on reload
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selectedPlaylistId, tracks, closePlaylistMenu, showStatus]
  );

  async function handleUndo() {
    if (!undoAction) return;
    const action = undoAction;
    setUndoAction(null);
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    if (action.kind === "remove-from-playlist") {
      try {
        await fetch(`${API_BASE}/api/playlists/${action.playlistId}/tracks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ track_id: action.track.id }),
        });
      } catch {
        // Ignore network error
      }
      markTrackInPlaylist(action.track.id, action.playlistId, true);
      if (selectedPlaylistId === action.playlistId) {
        setTracks((prev) => (prev.some((t) => t.id === action.track.id) ? prev : [...prev, action.track]));
      }
      showStatus(`Restored "${action.track.title}" to "${action.playlistName}"`);
      return;
    }
    if (action.kind === "delete-track") {
      const deletedSet = readIdSet(DELETED_TRACKS_KEY);
      deletedSet.delete(action.track.id);
      writeIdSet(DELETED_TRACKS_KEY, deletedSet);
      if (action.coverDataUrl) {
        setCoverMap((prev) => ({ ...prev, [action.track.id]: action.coverDataUrl! }));
        await saveCoverToCache(action.track.id, action.coverDataUrl);
      }
      if (action.memberPlaylistIds.length > 0) {
        setPlaylistMembership((prev) => ({ ...prev, [action.track.id]: action.memberPlaylistIds }));
      }
      setTracks((prev) => (prev.some((t) => t.id === action.track.id) ? prev : [action.track, ...prev]));
      setAllTracksCount((prev) => (prev === null ? null : prev + 1));
      setCurrentTrack(action.track);
      showStatus(`Restored "${action.track.title}"`);
      return;
    }
    if (action.kind === "delete-playlist") {
      const deletedSet = readIdSet(DELETED_PLAYLISTS_KEY);
      deletedSet.delete(action.playlist.id);
      writeIdSet(DELETED_PLAYLISTS_KEY, deletedSet);
      try {
        const res = await fetch(`${API_BASE}/api/playlists`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ telegram_user_id: userId, name: action.playlist.name }),
        });
        if (res.ok) {
          const recreated: Playlist = await res.json();
          for (const t of action.tracksSnapshot) {
            await fetch(`${API_BASE}/api/playlists/${recreated.id}/tracks`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ track_id: t.id }),
            });
            markTrackInPlaylist(t.id, recreated.id, true);
          }
          setPlaylists((prev) => [recreated, ...prev]);
          setSelectedPlaylistId(recreated.id);
          await loadTracksForView(recreated.id);
          showStatus(`Restored playlist "${recreated.name}"`);
          return;
        }
      } catch {
        // Fallback to local restore
      }
      setPlaylists((prev) => [action.playlist, ...prev]);
      showStatus(`Restored playlist "${action.playlist.name}"`);
    }
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!isSupportedAudioFile(file)) {
      showStatus("Unsupported format. Please upload MP3, M4A, FLAC, or DAT.");
      e.target.value = "";
      return;
    }
    revokeObjectAudioUrl();
    clearPendingPlayTimer();
    pendingAutoPlayIdRef.current = null;
    autoPlayTriggeredForIdRef.current = null;
    setUploading(true);
    setAudioError(null);
    showStatus("Extracting tags & lyrics...");
    try {
      const id3 = await extractAudioMetadata(file);
      const form = new FormData();
      form.append("file", file);
      form.append("telegram_user_id", String(userId));
      const res = await fetch(`${API_BASE}/api/tracks/upload`, { method: "POST", body: form });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || `Upload failed (${res.status})`);
      }
      const created: Track = await res.json();
      const deletedSet = readIdSet(DELETED_TRACKS_KEY);
      if (deletedSet.delete(created.id)) writeIdSet(DELETED_TRACKS_KEY, deletedSet);
      const enriched: Track = {
        ...created,
        title: created.title || id3.title || file.name.replace(/\.(mp3|m4a|flac|dat)$/i, ""),
        artist: created.artist || id3.artist || null,
        album: created.album || id3.album || null,
      };
      if (id3.coverDataUrl) {
        setCoverMap((prev) => ({ ...prev, [enriched.id]: id3.coverDataUrl! }));
        setBrokenCovers((prev) => ({ ...prev, [enriched.id]: false }));
        await saveCoverToCache(enriched.id, id3.coverDataUrl);
      }
      if (selectedPlaylistId !== null) {
        await fetch(`${API_BASE}/api/playlists/${selectedPlaylistId}/tracks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ track_id: enriched.id }),
        });
        markTrackInPlaylist(enriched.id, selectedPlaylistId, true);
      }
      await loadTracksForView(selectedPlaylistId);
      setCurrentTrack(enriched);
      setActiveIndex(-1);
      activeIndexRef.current = -1;
      setLyricsSnapToken((n) => n + 1);
      showStatus(
        enriched.synced_lrc
          ? `Added "${enriched.title}"${id3.coverDataUrl || enriched.cover_url ? " + cover art" : ""} • LRC`
          : `Added "${enriched.title}"${id3.coverDataUrl || enriched.cover_url ? " + cover art" : ""}`
      );
    } catch (err) {
      showStatus(err instanceof Error ? err.message : "Upload error");
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  const activePlaylistName =
    selectedPlaylistId === null ? "All Tracks" : playlists.find((p) => p.id === selectedPlaylistId)?.name ?? "Playlist";
  const activeCoverSrc = currentTrack ? resolveCoverSrc(currentTrack) : null;
  const shuffleLabel = shuffleEnabled ? "Shuffle: On" : "Shuffle: Off";
  const loopLabel = loopMode === "off" ? "Loop: Off" : loopMode === "track" ? "Loop: One" : "Loop: All";

  const shellStyle = {
    "--vinyl-accent": theme.accent,
    minHeight: "100dvh",
    width: "100%",
    background: "#070a0f",
    color: "#e6ebf3",
    fontFamily: "system-ui, -apple-system, sans-serif",
    paddingBottom: "max(64px, env(safe-area-inset-bottom, 64px))",
    overflowX: "clip",
    overflowAnchor: "none",
  } as CSSProperties;

  return (
    <div className="app-shell lg:h-screen lg:overflow-hidden" style={shellStyle}>
      <style>{`
        *, *::before, *::after { box-sizing: border-box; }
        .no-scrollbar, .lyrics-viewport {
          scrollbar-width: none;
          -ms-overflow-style: none;
          scrollbar-gutter: auto;
        }
        .no-scrollbar::-webkit-scrollbar, .lyrics-viewport::-webkit-scrollbar {
          display: none;
        }
        .vinyl-spin-group { transform-box: fill-box; transform-origin: center; will-change: transform; backface-visibility: hidden; }
        .tonearm-pivot-group { transform-origin: 296px 68px; transition: transform 0.55s cubic-bezier(0.22, 1, 0.36, 1); will-change: transform; }
        @keyframes modalCdSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        .modal-cd-disc { position: relative; width: 44px; height: 44px; border-radius: 9999px; overflow: hidden; flex-shrink: 0; border: 1px solid rgba(248, 250, 252, 0.42); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65); animation: modalCdSpin 11s linear infinite; will-change: transform; backface-visibility: hidden; }
        .modal-cd-disc.is-paused { animation-play-state: paused; }
        .modal-cd-disc img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .modal-cd-sheen { position: absolute; inset: 0; border-radius: 9999px; pointer-events: none; background: linear-gradient(132deg, rgba(255, 255, 255, 0.32) 0%, rgba(255, 255, 255, 0) 42%, rgba(255, 255, 255, 0.14) 100%); mix-blend-mode: screen; opacity: 0.2; }
        .modal-cd-hub-ring { position: absolute; left: 50%; top: 50%; width: 15px; height: 15px; transform: translate(-50%, -50%); border-radius: 9999px; pointer-events: none; background: rgba(9, 12, 18, 0.78); border: 1px solid rgba(255, 255, 255, 0.65); }
        .modal-cd-hole { position: absolute; left: 50%; top: 50%; width: 6px; height: 6px; transform: translate(-50%, -50%); border-radius: 9999px; pointer-events: none; background: #05070b; border: 1px solid rgba(255, 255, 255, 0.85); }
        @media (prefers-reduced-motion: reduce) { .modal-cd-disc { animation: none; } }

        .app-header { position: sticky; top: 0; z-index: 40; width: 100%; border-bottom: 1px solid rgba(255,255,255,0.065); background: rgba(11, 15, 23, 0.86); backdrop-filter: blur(18px); padding-top: max(11px, env(safe-area-inset-top, 11px)); padding-bottom: 12px; }
        .app-header::after { content: ""; position: absolute; left: 0; right: 0; bottom: -15px; height: 14px; background: linear-gradient(180deg, rgba(7,10,15,0.52) 0%, rgba(7,10,15,0) 100%); pointer-events: none; z-index: -1; }
        .header-inner { position: relative; z-index: 2; width: 100%; max-width: 860px; margin-inline: auto; padding-inline: clamp(12px, 3vw, 24px); display: flex; flex-wrap: nowrap; justify-content: space-between; align-items: center; gap: 12px; min-width: 0; }
        .header-actions { position: relative; z-index: 2; display: flex; align-items: center; flex-shrink: 0; pointer-events: auto; }
        .brand-mark-badge { width: 30px; height: 30px; padding: 0; border: none; border-radius: 0; background: transparent; box-shadow: none; color: #f8fafc; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; transform: translateZ(0); }
        .upload-pill-btn { min-height: 38px; padding: 7px 14px; border-radius: 999px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.14); color: #f8fafc; font-weight: 550; font-size: 12.5px; display: inline-flex; align-items: center; white-space: nowrap; flex-shrink: 0; }
        @keyframes headerToastIn { from { opacity: 0; transform: translate3d(-50%, -4px, 0); } to { opacity: 1; transform: translate3d(-50%, 0, 0); } }
        .header-status-toast { position: fixed; top: calc(env(safe-area-inset-top, 0px) + 64px); left: 50%; transform: translate3d(-50%, 0, 0); z-index: 45; max-width: min(90vw, 420px); padding: 6px 14px; border-radius: 999px; background: rgba(15, 20, 30, 0.94); border: 1px solid rgba(255, 255, 255, 0.15); box-shadow: 0 10px 26px rgba(0, 0, 0, 0.52); backdrop-filter: blur(14px); font-size: 12px; font-weight: 500; color: #e2e8f0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; animation: headerToastIn 160ms cubic-bezier(0.22, 1, 0.36, 1); will-change: transform, opacity; }
        .header-pill-gap { margin-top: 14px; }
        @media (min-width: 640px) { .header-pill-gap { margin-top: 20px; } .upload-pill-btn { min-height: 40px; padding: 8px 15px; font-size: 13px; } }

        .desktop-workspace { display: block; width: 100%; }
        .desktop-sidebar { display: none; }
        .desktop-lyrics-rail { display: none; }
        .mobile-filter-section { display: block; }
        .inline-lyrics-block { display: block; }

        .main-stage { width: 100%; max-width: 860px; margin-inline: auto; padding-inline: clamp(12px, 3vw, 24px); padding-top: 0; display: grid; gap: 16px; min-width: 0; overflow-anchor: none; }
        .turntable-well { padding: clamp(8px, 1.8vw, 12px) clamp(8px, 1.8vw, 12px) 6px; }
        .hero-lyrics-footer { margin-top: 8px; }
        .deck-controller-stack { position: relative; z-index: 1; display: grid; gap: 16px; width: 100%; }
        .deck-seek-group { display: grid; gap: 8px; padding-inline: 2px; width: 100%; }

        @media (max-width: 1023.98px) {
          .main-stage { gap: 0; padding-inline: 16px; }
          .mobile-filter-section { margin-bottom: 12px; }
          .filter-bar { gap: 6px; padding-right: 44px; -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 42px), rgba(0, 0, 0, 0.18) calc(100% - 14px), transparent 100%); mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 42px), rgba(0, 0, 0, 0.18) calc(100% - 14px), transparent 100%); }
          .playlist-pill-wrap { min-height: 34px; }
          .playlist-pill-label { min-height: 32px; padding: 5px 3px 5px 12px; font-size: 12.5px; }
          .hero-deck-section { min-height: calc(100dvh - 132px); padding-bottom: 24px !important; margin-bottom: max(48px, env(safe-area-inset-bottom, 48px)); border-color: rgba(255, 255, 255, 0.13) !important; box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52), 0 -10px 28px rgba(11, 14, 20, 0.45) !important; }
          .finish-btn[data-finish="slate"]:not(.is-active) { background: rgba(148, 163, 184, 0.34); border-color: rgba(248, 250, 252, 0.52); color: #ffffff; }
          .turntable-well { padding: 6px 6px 4px; }
          .transport-vol-row { max-width: 240px; }
          .hero-lyrics-footer { margin-top: 16px; padding-top: 12px; border-top: 1px solid rgba(255, 255, 255, 0.06); }
          .your-playlist-section { margin-top: 24px; }
          .your-playlist-section .track-row-inner { gap: 6px; min-width: 0; }
          .your-playlist-section .playlist-track-main { flex: 1 1 0; min-width: 0; gap: 10px; }
          .your-playlist-section .playlist-cover-circle { width: 40px; height: 40px; min-width: 40px; min-height: 40px; aspect-ratio: 1 / 1; flex: 0 0 40px; flex-shrink: 0; }
          .your-playlist-section .playlist-track-meta { flex: 1 1 0; min-width: 0; }
          .your-playlist-section .playlist-track-title,
          .your-playlist-section .playlist-track-sub { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        }

        @media (min-width: 1024px) {
          .app-shell { height: 100dvh !important; max-height: 100dvh; overflow: hidden !important; padding-bottom: 0 !important; border: none !important; }
          .header-inner { max-width: none; padding-inline: 24px; }
          .mobile-filter-section { display: none; }
          .inline-lyrics-block.has-desktop-rail { display: none; }
          .your-playlist-section { display: none; }
          .desktop-workspace { display: grid; grid-template-columns: clamp(330px, 25vw, 390px) minmax(0, 1fr) clamp(330px, 24vw, 380px); align-items: stretch; gap: 20px; max-width: 1680px; height: calc(100dvh - 64px); max-height: calc(100dvh - 64px); overflow: hidden; margin-inline: auto; padding: 16px 20px 16px; border: none; }
          .desktop-sidebar { display: flex; flex-direction: column; gap: 10px; position: static; height: 100%; max-height: 100%; overflow: hidden; padding: 16px 14px 14px; border-radius: 20px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.07); backdrop-filter: blur(16px); min-width: 0; }
          .desktop-sidebar .sidebar-section-label:first-child { padding-top: 4px; line-height: 1.3; }
          .sidebar-playlists-list { max-height: 184px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.14) transparent; flex-shrink: 0; display: grid; gap: 2px; }
          .sidebar-tracks-section { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; gap: 6px; margin-top: 4px; padding-top: 10px; border-top: 1px solid rgba(255, 255, 255, 0.07); }
          .sidebar-tracks-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding-inline: 4px; flex-shrink: 0; }
          .sidebar-tracks-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; touch-action: pan-y; scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.14) transparent; padding: 6px 4px 14px 0; scroll-padding-top: 6px; scroll-padding-bottom: 14px; list-style: none; margin: 0; display: grid; gap: 4px; }
          .desktop-sidebar .playlist-track-row { padding: 7px 8px; min-height: 54px; margin-inline: 0; border-radius: 10px; border: none; outline: none; box-shadow: none; }
          .desktop-sidebar .playlist-track-row.is-active { background: rgba(255, 255, 255, 0.08); border: none; outline: none; box-shadow: none; }
          .desktop-sidebar .playlist-track-row.is-source-placeholder { border: 1px dashed rgba(255, 255, 255, 0.22); background: rgba(255, 255, 255, 0.025); }
          .desktop-sidebar .track-row-inner { gap: 6px; }
          .desktop-sidebar .playlist-track-main { flex: 1 1 0; min-width: 0; gap: 10px; }
          .desktop-sidebar .playlist-cover-circle { position: relative; width: 40px; height: 40px; min-width: 40px; min-height: 40px; aspect-ratio: 1 / 1; flex: 0 0 40px; flex-shrink: 0; border-radius: 9999px; overflow: hidden; }
          .desktop-sidebar .playlist-cover-circle img { width: 100%; height: 100%; object-fit: cover; object-position: center; display: block; }
          .desktop-sidebar .playlist-track-meta { flex: 1 1 0; min-width: 0; }
          .desktop-sidebar .playlist-track-title { font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .desktop-sidebar .playlist-track-sub { display: block; font-size: 11.5px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .desktop-sidebar .overflow-trigger-btn { width: 28px; height: 28px; margin-right: 0; }
          .desktop-lyrics-rail { display: flex; flex-direction: column; gap: 12px; position: static; height: 100%; max-height: 100%; overflow: hidden; padding: 16px 18px; border-radius: 20px; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.07); backdrop-filter: blur(16px); min-width: 0; }
          .desktop-lyrics-rail .lyrics-viewport { flex: 1 1 auto; min-height: 0; overflow-y: auto; height: auto !important; padding-right: 0 !important; margin-right: 0 !important; }
          .main-stage { max-width: none; width: 100%; margin-inline: 0; padding-inline: 0; gap: 20px; height: 100%; overflow: hidden; align-content: stretch; min-width: 0; }
          .hero-deck-section { max-width: none; width: 100%; height: 100%; margin-inline: 0; align-content: center; }
          .deck-seek-group { padding-inline: 0; }
          .transport-vol-row { max-width: none; margin-inline: 0; }
        }

        .mobile-playlist-list { list-style: none; padding: 0; margin: 0; display: grid; gap: 2px; touch-action: pan-y; overflow-x: hidden; }
        .sidebar-section-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.08em; color: #7c8799; padding: 4px 10px; }
        .sidebar-nav-btn { width: 100%; min-height: 38px; padding: 8px 12px; border: none; border-radius: 12px; background: transparent; color: #9aa4b6; font-size: 13px; font-weight: 500; display: flex; align-items: center; justify-content: space-between; cursor: pointer; text-align: left; transition: background-color 0.14s ease, color 0.14s ease; flex-shrink: 0; }
        .sidebar-nav-btn:hover { background: rgba(255,255,255,0.05); color: #e6ebf3; }
        .sidebar-nav-btn.is-active { background: rgba(255,255,255,0.1); color: #f8fafc; font-weight: 600; }
        .sidebar-playlist-row { display: flex; align-items: center; gap: 2px; border-radius: 12px; transition: background-color 0.14s ease; }
        .sidebar-playlist-row:hover { background: rgba(255,255,255,0.04); }
        .sidebar-playlist-row.is-active { background: rgba(255,255,255,0.09); }
        .sidebar-playlist-btn { flex: 1; min-width: 0; min-height: 36px; padding: 7px 6px 7px 12px; border: none; background: transparent; color: #9aa4b6; font-size: 13px; font-weight: 500; text-align: left; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sidebar-playlist-row.is-active .sidebar-playlist-btn { color: #f8fafc; font-weight: 600; }

        .filter-bar-wrap { position: relative; min-width: 0; }
        .filter-bar { display: flex; align-items: center; flex-wrap: nowrap; gap: 8px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; -ms-overflow-style: none; -webkit-overflow-scrolling: touch; padding-bottom: 2px; padding-right: 28px; min-width: 0; -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 28px), rgba(0, 0, 0, 0.25) calc(100% - 10px), transparent 100%); mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - 28px), rgba(0, 0, 0, 0.25) calc(100% - 10px), transparent 100%); }
        .filter-bar::-webkit-scrollbar { display: none; }
        .filter-item { flex-shrink: 0; white-space: nowrap; }
        .playlist-pill-wrap { display: inline-flex; align-items: center; min-height: 36px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.09); background: rgba(18,23,34,0.6); overflow: hidden; }
        .playlist-pill-wrap.is-active { border-color: rgba(255,255,255,0.28); background: rgba(255,255,255,0.11); }
        .playlist-pill-label { min-height: 34px; padding: 6px 4px 6px 14px; border: none; background: transparent; color: #9aa4b6; cursor: pointer; font-size: 13px; font-weight: 500; white-space: nowrap; }
        .playlist-pill-wrap.is-active .playlist-pill-label { color: #f8fafc; }
        .playlist-more-btn { width: 30px; height: 32px; margin-right: 2px; border: none; border-radius: 999px; background: transparent; color: #94a3b8; display: inline-grid; place-items: center; cursor: pointer; flex-shrink: 0; transition: background-color 0.14s ease, color 0.14s ease; }
        .playlist-more-btn:hover, .playlist-more-btn:focus-visible, .playlist-more-btn[aria-expanded="true"] { background: rgba(255,255,255,0.11); color: #f8fafc; outline: none; }
        .tactile-btn { transition: transform 0.14s cubic-bezier(0.22, 1, 0.36, 1), background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease, opacity 0.18s ease; will-change: transform; }
        .tactile-btn:hover { transform: scale(1.04); }
        .tactile-btn:active { transform: scale(0.94); }
        .transport-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; }
        .transport-center { display: flex; align-items: center; justify-content: center; gap: clamp(20px, 6vw, 44px); }
        .transport-side-btn { position: relative; width: 40px; height: 40px; padding: 0; border: none; border-radius: 999px; background: transparent; color: #6B7280; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
        .transport-side-btn:hover, .transport-side-btn:focus-visible { color: #E5E7EB; background: rgba(255, 255, 255, 0.06); outline: none; }
        .transport-side-btn.is-active { color: #FFFFFF; }
        .transport-dot { position: absolute; bottom: 4px; width: 4px; height: 4px; border-radius: 999px; background: #FFFFFF; pointer-events: none; }
        .transport-skip-btn { width: 44px; height: 44px; padding: 0; border: none; border-radius: 999px; background: transparent; color: #F9FAFB; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
        .transport-skip-btn:hover, .transport-skip-btn:focus-visible { background: rgba(255, 255, 255, 0.08); outline: none; }
        .transport-play-btn { width: 58px; height: 58px; padding: 0; border: none; border-radius: 999px; background: transparent; color: #F9FAFB; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
        .transport-play-btn:hover, .transport-play-btn:focus-visible { background: rgba(255, 255, 255, 0.1); outline: none; }
        .transport-vol-row { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; margin-inline: auto; }
        .your-playlist-section { padding: clamp(14px, 2.5vw, 20px); border-radius: 20px; background: rgba(18,23,34,0.72); border: 1px solid rgba(255,255,255,0.08); min-width: 0; overflow-anchor: none; }
        .your-playlist-header { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
        .your-playlist-title { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -0.2px; color: #F3F4F6; text-align: left; }
        .your-playlist-meta { font-size: 12px; color: #9CA3AF; white-space: nowrap; flex-shrink: 0; font-variant-numeric: tabular-nums; }
        .playlist-track-row { padding: 10px 8px; border-radius: 12px; border: none; box-shadow: none; background: transparent; min-width: 0; transition: background-color 0.16s ease, opacity 0.16s ease; }
        .playlist-track-row.is-shift-animating { transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1), background-color 0.16s ease, opacity 0.16s ease; }
        .playlist-track-row:hover { background: rgba(255, 255, 255, 0.035); }
        .playlist-track-row.is-active { background: rgba(255, 255, 255, 0.075); }
        .playlist-track-row.is-source-placeholder { border-radius: 12px; border: 1px dashed rgba(255, 255, 255, 0.22); background: rgba(255, 255, 255, 0.025); }
        .playlist-track-row.is-source-placeholder .track-row-inner { opacity: 0.24; }
        .playlist-track-row.drop-before { box-shadow: inset 0 2px 0 var(--vinyl-accent, #60a5fa); }
        .playlist-track-row.drop-after { box-shadow: inset 0 -2px 0 var(--vinyl-accent, #60a5fa); }
        .drag-ghost-card { position: fixed; top: 0; z-index: 58; pointer-events: none; border-radius: 14px; background: rgba(18, 24, 36, 0.96); border: 1px solid rgba(255, 255, 255, 0.22); box-shadow: 0 18px 40px rgba(0, 0, 0, 0.56), 0 0 0 1px rgba(255, 255, 255, 0.06); backdrop-filter: blur(14px); opacity: 0.92; will-change: transform; transform-origin: center center; }
        .drag-ghost-card .track-row-inner { height: 100%; padding: 8px 10px; gap: 10px; }
        .track-row-inner { display: flex; align-items: center; gap: 6px; width: 100%; min-width: 0; }
        .playlist-track-main { flex: 1 1 0; display: flex; align-items: center; gap: 10px; text-align: left; border: none; background: transparent; color: inherit; cursor: pointer; padding: 0; min-width: 0; }
        .playlist-cover-circle { position: relative; width: 40px; height: 40px; min-width: 40px; min-height: 40px; aspect-ratio: 1 / 1; flex: 0 0 40px; flex-shrink: 0; border-radius: 9999px; overflow: hidden; border: 1px solid rgba(255,255,255,0.14); display: grid; place-items: center; transition: transform 0.15s ease; }
        .playlist-cover-circle img { width: 100%; height: 100%; max-width: none; object-fit: cover; object-position: center; display: block; }
        .playlist-track-main:active .playlist-cover-circle { transform: scale(0.95); }
        .playlist-track-meta { min-width: 0; flex: 1 1 0; display: grid; gap: 3px; text-align: left; }
        .playlist-track-title { font-size: 14px; font-weight: 600; color: #F3F4F6; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25; }
        .playlist-track-sub { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #9CA3AF; font-variant-numeric: tabular-nums; line-height: 1.2; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .overflow-trigger-btn { width: 34px; height: 34px; border-radius: 999px; border: 1px solid transparent; background: transparent; color: #9CA3AF; display: inline-grid; place-items: center; cursor: pointer; flex-shrink: 0; transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease, transform 0.12s ease; }
        .overflow-trigger-btn:hover, .overflow-trigger-btn:focus-visible, .overflow-trigger-btn[aria-expanded="true"] { background: rgba(255,255,255,0.09); border-color: rgba(255,255,255,0.16); color: #f8fafc; outline: none; }
        .overflow-trigger-btn:active { transform: scale(0.94); }
        .drag-handle-btn { width: 32px; height: 34px; border: none; border-radius: 8px; background: transparent; color: #6b7280; display: inline-grid; place-items: center; cursor: grab; flex-shrink: 0; touch-action: none; user-select: none; }
        .drag-handle-btn:active { cursor: grabbing; color: #f8fafc; background: rgba(255, 255, 255, 0.08); }
        @media (min-width: 1024px) { .drag-handle-btn, .lg\:hidden { display: none !important; } }
        .menu-item-btn { width: 100%; min-height: 38px; padding: 7px 11px; border: none; border-radius: 10px; background: transparent; color: #e6ebf3; font-size: 12.5px; font-weight: 500; display: flex; align-items: center; justify-content: space-between; gap: 8px; cursor: pointer; text-align: left; transition: background-color 0.14s ease, color 0.14s ease; }
        .menu-item-btn:hover, .menu-item-btn:focus-visible { background: rgba(255,255,255,0.08); outline: none; }
        .menu-item-btn.danger { color: #fca5a5; }
        .menu-item-btn.danger:hover, .menu-item-btn.danger:focus-visible { background: rgba(248,113,113,0.14); }
        .edit-field-input, .edit-field-textarea { width: 100%; border-radius: 12px; border: 1px solid rgba(255,255,255,0.14); background: #0b0e14; color: #f8fafc; font-size: 13px; font-family: inherit; outline: none; }
        .edit-field-input { min-height: 40px; padding: 8px 12px; }
        .edit-field-textarea { padding: 10px 12px; line-height: 1.5; resize: vertical; }
        .edit-field-input:focus, .edit-field-textarea:focus { border-color: rgba(96,165,250,0.55); }
        .lyric-cue { margin-left: auto; padding-left: 10px; padding-top: 2px; font-size: 11px; color: #93c5fd; opacity: 0; transition: opacity 0.18s ease; font-variant-numeric: tabular-nums; pointer-events: none; white-space: nowrap; flex-shrink: 0; }
        .lyric-line:hover .lyric-cue, .lyric-line:focus-visible .lyric-cue { opacity: 0.85; }
        .seek-slider { -webkit-appearance: none; appearance: none; height: 6px; border-radius: 999px; outline: none; cursor: pointer; background: #2A2E37; }
        .seek-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 14px; height: 14px; border-radius: 999px; background: #FFFFFF; box-shadow: 0 0 0 2px rgba(11, 14, 20, 0.65); transition: transform 0.14s ease; }
        .seek-slider:hover::-webkit-slider-thumb, .seek-slider:focus-visible::-webkit-slider-thumb { transform: scale(1.15); }
        .seek-slider::-moz-range-thumb { width: 14px; height: 14px; border: none; border-radius: 999px; background: #FFFFFF; box-shadow: 0 0 0 2px rgba(11, 14, 20, 0.65); }
        .vol-slider { -webkit-appearance: none; appearance: none; height: 4px; border-radius: 999px; outline: none; cursor: pointer; }
        .vol-slider::-webkit-slider-thumb { -webkit-appearance: none; appearance: none; width: 12px; height: 12px; border-radius: 50%; background: #cbd5e1; }
        .finish-switcher { display: flex; align-items: center; gap: 3px; padding: 3px; border-radius: 999px; background: rgba(11,14,20,0.92); border: 1px solid rgba(255,255,255,0.16); max-width: 100%; overflow-x: auto; scrollbar-width: none; }
        .finish-switcher::-webkit-scrollbar { display: none; }
        .finish-btn { min-height: 30px; padding: 4px 10px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.18); background: rgba(255,255,255,0.11); color: #f8fafc; font-size: 11px; font-weight: 600; cursor: pointer; white-space: nowrap; flex-shrink: 0; transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease; }
        .finish-btn[data-finish="slate"]:not(.is-active) { background: rgba(148, 163, 184, 0.34); border-color: rgba(248, 250, 252, 0.52); color: #ffffff; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }
        .finish-btn:hover, .finish-btn:focus-visible { background: rgba(255, 255, 255, 0.2); border-color: rgba(255, 255, 255, 0.36); color: #ffffff; outline: none; }
        .finish-btn.is-active { background: rgba(255, 255, 255, 0.28); border-color: rgba(255, 255, 255, 0.48); color: #ffffff; font-weight: 700; }
      `}</style>

      <header className="app-header">
        <div className="header-inner">
          <div style={{ minWidth: 0, flex: "1 1 auto", textAlign: "left" }}>
            <div style={{ display: "inline-flex", alignItems: "center", gap: 10, maxWidth: "100%" }}>
              <span className="brand-mark-badge" aria-hidden="true">
                <svg
                  width="30"
                  height="30"
                  viewBox="0 0 32 32"
                  fill="none"
                  xmlns="http://www.w3.org/2000/svg"
                  style={{ display: "block", width: 30, height: 30 }}
                >
                  <circle cx="16" cy="16" r="13.5" fill="#0d121b" stroke="rgba(248, 250, 252, 0.28)" strokeWidth="1.35" />
                  <circle cx="16" cy="16" r="10.2" stroke="rgba(255, 255, 255, 0.14)" strokeWidth="0.9" />
                  <circle cx="16" cy="16" r="7.1" stroke="rgba(255, 255, 255, 0.12)" strokeWidth="0.85" />
                  <path
                    d="M 21.6 6.8 A 10.6 10.6 0 0 1 26.5 14.8"
                    stroke="rgba(255, 255, 255, 0.55)"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                  <circle cx="16" cy="16" r="4.3" fill="#182235" stroke="rgba(255, 255, 255, 0.35)" strokeWidth="1.1" />
                  <circle cx="16" cy="16" r="1.55" fill="#f8fafc" />
                </svg>
              </span>
              <h1 style={{ margin: 0, fontSize: "clamp(15.5px, 2.3vw, 19px)", fontWeight: 650, letterSpacing: -0.25, lineHeight: 1.2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                MonoDeck
              </h1>
            </div>
          </div>

          <div className="header-actions">
            <label className="tactile-btn upload-pill-btn" style={{ cursor: uploading ? "not-allowed" : "pointer" }}>
              {uploading ? "Uploading..." : "+ Upload Audio"}
              <input
                type="file"
                accept=".mp3,.m4a,.flac,.dat,audio/mpeg,audio/mp4,audio/x-m4a,audio/flac,audio/x-flac,application/octet-stream"
                disabled={uploading}
                onChange={handleFileUpload}
                style={{ display: "none" }}
              />
            </label>
          </div>
        </div>
      </header>

      {status && (
        <div role="status" aria-live="polite" className="header-status-toast">
          {status}
        </div>
      )}

      <div className="desktop-workspace">
        <aside className="desktop-sidebar" aria-label="Library navigation">
          <div className="sidebar-section-label">Library</div>
          <button
            type="button"
            className={`sidebar-nav-btn${selectedPlaylistId === null ? " is-active" : ""}`}
            onClick={() => void handleSelectPlaylist(null)}
          >
            <span>All Tracks</span>
            <span style={{ fontSize: 11.5, color: selectedPlaylistId === null ? "#cbd5e1" : "#94a3b8", fontVariantNumeric: "tabular-nums" }}>
              {allTracksCount ?? (selectedPlaylistId === null ? tracks.length : "")}
            </span>
          </button>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "6px 10px 2px", flexShrink: 0 }}>
            <span className="sidebar-section-label" style={{ padding: 0 }}>Playlists</span>
            {!showNewPlaylist && (
              <button
                type="button"
                onClick={() => setShowNewPlaylist(true)}
                style={{ border: "none", background: "transparent", color: "#93c5fd", fontSize: 12, fontWeight: 550, cursor: "pointer" }}
              >
                + New
              </button>
            )}
          </div>

          {showNewPlaylist && (
            <form
              onSubmit={handleCreatePlaylist}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 5,
                paddingInline: 4,
                width: "100%",
                minWidth: 0,
                flexShrink: 0,
              }}
            >
              <input
                type="text"
                autoFocus
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelCreatePlaylist();
                  }
                }}
                placeholder="Playlist name..."
                style={{
                  flex: "1 1 auto",
                  minWidth: 0,
                  minHeight: 34,
                  padding: "5px 10px",
                  borderRadius: 10,
                  border: "1px solid rgba(255,255,255,0.2)",
                  background: "#0b0e14",
                  color: "#f8fafc",
                  fontSize: 12.5,
                  outline: "none",
                }}
              />
              <button
                type="submit"
                disabled={creatingPlaylist || !newPlaylistName.trim()}
                style={{
                  minHeight: 34,
                  padding: "0 10px",
                  borderRadius: 10,
                  border: "1px solid rgba(255,255,255,0.18)",
                  background: "rgba(255,255,255,0.12)",
                  color: "#fff",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                  flexShrink: 0,
                  whiteSpace: "nowrap",
                }}
              >
                Add
              </button>
              <button
                type="button"
                aria-label="Cancel creating playlist"
                onClick={cancelCreatePlaylist}
                style={{
                  minHeight: 34,
                  minWidth: 32,
                  padding: "0 8px",
                  borderRadius: 10,
                  border: "1px solid rgba(255,255,255,0.14)",
                  background: "transparent",
                  color: "#9aa4b6",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                  flexShrink: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                ✕
              </button>
            </form>
          )}

          <div className="sidebar-playlists-list">
            {playlists.map((p) => {
              const active = selectedPlaylistId === p.id;
              return (
                <div key={p.id} className={`sidebar-playlist-row${active ? " is-active" : ""}`}>
                  <button
                    type="button"
                    aria-pressed={active}
                    className="sidebar-playlist-btn"
                    onClick={() => void handleSelectPlaylist(p.id)}
                  >
                    {p.name}
                  </button>
                  <button
                    ref={(el) => setPlaylistTriggerRef(p.id, el)}
                    type="button"
                    className="playlist-more-btn"
                    aria-label={`Options for playlist ${p.name}`}
                    aria-haspopup="menu"
                    aria-expanded={openMenuPlaylistId === p.id}
                    onClick={(e) => {
                      e.stopPropagation();
                      togglePlaylistMenu(p.id, e.currentTarget);
                    }}
                  >
                    <MoreVerticalIcon size={15} />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="sidebar-tracks-section">
            <div className="sidebar-tracks-header">
              <span className="sidebar-section-label" style={{ padding: 0 }}>Your Playlist</span>
              <span style={{ fontSize: 11, color: "#7c8799", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                {activePlaylistName} • {tracks.length}
              </span>
            </div>
            <ul ref={sidebarTracksScrollRef} className="sidebar-tracks-scroll">
              {tracks.map((t, idx) => {
                const isSelected = currentTrack?.id === t.id;
                const isDraggingThis = dragOverlay !== null && dragOverlay.sourceIndex === idx;
                return (
                  <TrackRowItem
                    key={`sidebar-${t.id}`}
                    track={t}
                    index={idx}
                    isSelected={isSelected}
                    isPlaying={isSelected && isPlaying}
                    elapsedSec={isSelected ? rowElapsedSec : 0}
                    totalDurationSec={isSelected ? duration : t.duration_sec ?? 0}
                    coverSrc={resolveCoverSrc(t)}
                    isMenuOpen={openMenuTrackId === t.id}
                    isSourcePlaceholder={isDraggingThis}
                    shiftOffsetPx={dragOverlay?.isDesktop ? getRowShiftOffset(idx) : 0}
                    isShiftAnimating={dragOverlay?.isDesktop === true}
                    dropIndicator={
                      dragOverlay?.isDesktop && dragOverlay.targetIndex === idx ? dragOverlay.position : null
                    }
                    onSelect={handleSelectTrack}
                    onCoverError={handleCoverError}
                    onToggleMenu={toggleRowMenu}
                    setTriggerRef={setTrackTriggerRef}
                    onDragStartRow={handleDragStartRow}
                    onRowPointerMove={handleRowPointerMove}
                    onRowPointerUp={handleRowPointerUp}
                    setRowRef={(i, el) => {
                      sidebarRowRefs.current[i] = el;
                    }}
                  />
                );
              })}
            </ul>
          </div>
        </aside>

        <main className="main-stage">
          <section className="mobile-filter-section header-pill-gap filter-bar-wrap" aria-label="Playlist filters">
            <div className="filter-bar">
              <button
                type="button"
                className="tactile-btn filter-item"
                onClick={() => handleSelectPlaylist(null)}
                style={{
                  minHeight: 34,
                  padding: "5px 12px",
                  borderRadius: 999,
                  border: selectedPlaylistId === null ? "1px solid rgba(255,255,255,0.28)" : "1px solid rgba(255,255,255,0.09)",
                  background: selectedPlaylistId === null ? "rgba(255,255,255,0.11)" : "rgba(18,23,34,0.6)",
                  color: selectedPlaylistId === null ? "#f8fafc" : "#9aa4b6",
                  cursor: "pointer",
                  fontSize: 12.5,
                  fontWeight: 500,
                }}
              >
                All Tracks
              </button>

              {playlists.map((p) => (
                <FilterPill
                  key={p.id}
                  playlist={p}
                  active={selectedPlaylistId === p.id}
                  isMenuOpen={openMenuPlaylistId === p.id}
                  onSelect={handleSelectPlaylist}
                  onToggleMenu={togglePlaylistMenu}
                  setTriggerRef={setPlaylistTriggerRef}
                />
              ))}

              {!showNewPlaylist ? (
                <button
                  type="button"
                  className="tactile-btn filter-item"
                  onClick={() => setShowNewPlaylist(true)}
                  style={{
                    minHeight: 34,
                    padding: "5px 12px",
                    borderRadius: 999,
                    border: "1px dashed rgba(255,255,255,0.22)",
                    background: "transparent",
                    color: "#cbd5e1",
                    cursor: "pointer",
                    fontSize: 12.5,
                  }}
                >
                  + New
                </button>
              ) : (
                <form onSubmit={handleCreatePlaylist} className="filter-item" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <input
                    type="text"
                    autoFocus
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        cancelCreatePlaylist();
                      }
                    }}
                    placeholder="Playlist name..."
                    style={{ minHeight: 34, width: 140, padding: "5px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.24)", background: "#121722", color: "#f8fafc", fontSize: 12.5, outline: "none" }}
                  />
                  <button
                    type="submit"
                    disabled={creatingPlaylist || !newPlaylistName.trim()}
                    style={{ minHeight: 34, padding: "5px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.2)", background: "rgba(255,255,255,0.12)", color: "#fff", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
                  >
                    {creatingPlaylist ? "..." : "Add"}
                  </button>
                  <button
                    type="button"
                    aria-label="Cancel creating playlist"
                    onClick={cancelCreatePlaylist}
                    style={{ minHeight: 34, minWidth: 34, borderRadius: 999, border: "1px solid rgba(255,255,255,0.12)", background: "transparent", color: "#8b95a7", fontSize: 12, cursor: "pointer" }}
                  >
                    ✕
                  </button>
                </form>
              )}
            </div>
          </section>

          {currentTrack && (
            <section
              className="hero-deck-section"
              style={{
                position: "relative",
                padding: "clamp(14px, 3vw, 24px)",
                paddingBottom: 24,
                borderRadius: 24,
                background: "linear-gradient(180deg, rgba(18,23,34,0.95), rgba(11,14,20,0.98))",
                border: "1px solid rgba(255,255,255,0.095)",
                boxShadow: "0 -10px 28px rgba(11,14,20,0.45)",
                display: "grid",
                alignContent: "center",
                gap: 12,
                overflow: "hidden",
                minWidth: 0,
                overflowAnchor: "none",
              }}
            >
              <div
                aria-hidden
                style={{
                  position: "absolute",
                  top: -40,
                  left: "50%",
                  transform: "translateX(-50%)",
                  width: "92%",
                  height: 320,
                  background: activeCoverSrc
                    ? `radial-gradient(circle at 50% 42%, rgba(255,255,255,0.06), rgba(11,14,20,0) 72%), url("${activeCoverSrc}") center/cover no-repeat`
                    : theme.glow,
                  opacity: activeCoverSrc ? 0.28 : 0.9,
                  filter: "blur(52px)",
                  pointerEvents: "none",
                  zIndex: 0,
                }}
              />

              <div style={{ position: "relative", zIndex: 1, display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: "1 1 190px", textAlign: "left" }}>
                  <div style={{ width: 46, height: 46, borderRadius: 12, overflow: "hidden", flexShrink: 0, background: theme.labelBg, border: "1px solid rgba(255,255,255,0.12)", display: "grid", placeItems: "center", fontSize: 13, fontWeight: 700, color: "#f8fafc" }}>
                    {activeCoverSrc ? (
                      <img src={activeCoverSrc} alt={currentTrack.title} decoding="async" onError={() => handleCoverError(currentTrack.id)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    ) : (
                      getTrackMonogram(currentTrack.title)
                    )}
                  </div>
                  <div style={{ minWidth: 0, flex: 1, textAlign: "left" }}>
                    <div style={{ fontSize: "clamp(16px, 2.5vw, 19px)", fontWeight: 650, color: "#f8fafc", letterSpacing: -0.3, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textAlign: "left" }}>
                      {currentTrack.title}
                    </div>
                    <div style={{ fontSize: 13, color: "#8b95a7", marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textAlign: "left" }}>
                      {currentTrack.artist || "Unknown Artist"}
                    </div>
                  </div>
                </div>

                <div role="group" aria-label="Vinyl style" className="finish-switcher">
                  {(Object.keys(VINYL_THEMES) as VinylStyle[]).map((styleKey) => {
                    const active = vinylStyle === styleKey;
                    return (
                      <button
                        key={styleKey}
                        type="button"
                        data-finish={styleKey}
                        aria-pressed={active}
                        className={`finish-btn${active ? " is-active" : ""}`}
                        onClick={() => setVinylStyle(styleKey)}
                      >
                        {VINYL_THEMES[styleKey].label.split(" ")[0]}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="turntable-well" style={{ position: "relative", zIndex: 1, borderRadius: 20, background: "radial-gradient(circle at 46% 52%, #0e131d 0%, #07090e 100%)", border: "1px solid rgba(255,255,255,0.08)", boxShadow: "inset 0 8px 28px rgba(0,0,0,0.78)", display: "grid", placeItems: "center" }}>
                <svg viewBox="0 0 360 272" style={{ width: "100%", maxWidth: 460, aspectRatio: "360 / 272", height: "auto", display: "block", userSelect: "none" }}>
                  <defs>
                    <clipPath id="vinylDiscClip">
                      <circle cx="154" cy="138" r="104" />
                    </clipPath>
                    <linearGradient id="armTubeGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#f1f5f9" />
                      <stop offset="48%" stopColor="#94a3b8" />
                      <stop offset="100%" stopColor="#334155" />
                    </linearGradient>
                    <radialGradient id="classicVinylSheen" cx="38%" cy="32%" r="68%">
                      <stop offset="0%" stopColor="#ffffff" stopOpacity="0.18" />
                      <stop offset="45%" stopColor="#090c12" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#04060a" stopOpacity="0.62" />
                    </radialGradient>
                    <radialGradient id="slateVinylSheen" cx="50%" cy="50%" r="72%">
                      <stop offset="0%" stopColor="#cbd5e1" stopOpacity="0.12" />
                      <stop offset="65%" stopColor="#1e293b" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#0f172a" stopOpacity="0.54" />
                    </radialGradient>
                    <linearGradient id="holoVinylSheen" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor="#7dd3fc" stopOpacity="0.26" />
                      <stop offset="50%" stopColor="#c4b5fd" stopOpacity="0.2" />
                      <stop offset="100%" stopColor="#6ee7b7" stopOpacity="0.24" />
                    </linearGradient>
                    <radialGradient id="coverEdgeFrame" cx="50%" cy="50%" r="50%">
                      <stop offset="62%" stopColor="#0b0e14" stopOpacity="0" />
                      <stop offset="88%" stopColor="#06080c" stopOpacity="0.28" />
                      <stop offset="100%" stopColor="#030508" stopOpacity="0.62" />
                    </radialGradient>
                  </defs>

                  <circle cx="154" cy="138" r="113" fill="#06080c" stroke="rgba(255,255,255,0.08)" strokeWidth="1.2" />
                  <circle cx="154" cy="138" r="107" fill="none" stroke="rgba(0,0,0,0.9)" strokeWidth="5" />

                  <g
                    role="button"
                    tabIndex={0}
                    className="vinyl-toggle-btn"
                    aria-label={isPlaying ? "Pause vinyl playback" : "Play vinyl playback"}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={togglePlay}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        togglePlay();
                      }
                    }}
                    style={{
                      cursor: "pointer",
                      outline: "none",
                      WebkitTapHighlightColor: "transparent",
                    }}
                  >
                    <g ref={vinylDiscGroupRef} className="vinyl-spin-group">
                      <g clipPath="url(#vinylDiscClip)">
                        <circle cx="154" cy="138" r="104" fill="#0b0e14" />
                        {activeCoverSrc ? (
                          <image href={activeCoverSrc} x="46" y="30" width="216" height="216" preserveAspectRatio="xMidYMid slice" />
                        ) : (
                          <g>
                            <rect x="46" y="30" width="216" height="216" fill="#121722" />
                            <text x="154" y="145" textAnchor="middle" fill="rgba(248,250,252,0.32)" fontSize="42" fontWeight="700" letterSpacing="2">
                              {getTrackMonogram(currentTrack.title)}
                            </text>
                          </g>
                        )}
                        <circle cx="154" cy="138" r="104" fill="url(#coverEdgeFrame)" />
                        <circle cx="154" cy="138" r="104" fill={theme.overlayFill} opacity={theme.overlayOpacity} style={{ mixBlendMode: vinylStyle === "holo" ? "screen" : "overlay" }} />
                        {[98, 91, 84, 77, 70, 63, 56, 49, 42, 35, 28].map((r, idx) => (
                          <circle key={r} cx="154" cy="138" r={r} fill="none" stroke={theme.grooveStroke} strokeWidth={idx % 2 === 0 ? "0.95" : "0.55"} opacity={idx % 2 === 0 ? 0.85 : 0.48} />
                        ))}
                        <path d="M 154 34 A 104 104 0 0 1 258 138 L 154 138 Z" fill="rgba(255,255,255,0.06)" />
                      </g>
                      <circle
                        className="vinyl-focus-rim"
                        cx="154"
                        cy="138"
                        r="104"
                        fill="none"
                        stroke="rgba(255,255,255,0.22)"
                        strokeWidth="1.2"
                      />
                      <circle cx="154" cy="138" r="101.5" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="0.8" />
                      <g>
                        <circle cx="154" cy="138" r="7.4" fill="#05070b" stroke="rgba(255,255,255,0.24)" strokeWidth="1.2" />
                        <circle cx="154" cy="138" r="4.6" fill="#080b10" stroke="rgba(255,255,255,0.88)" strokeWidth="1.5" />
                      </g>
                    </g>
                  </g>

                  <g ref={tonearmGroupRef} className="tonearm-pivot-group" style={{ transform: "rotate(-28deg)" }}>
                    <rect x="288" y="33" width="16" height="18" rx="3.5" fill="#334155" stroke="rgba(255,255,255,0.24)" strokeWidth="1" />
                    <circle cx="296" cy="68" r="20" fill="#121722" stroke="rgba(255,255,255,0.2)" strokeWidth="1.4" />
                    <circle cx="296" cy="68" r="9.5" fill="url(#armTubeGrad)" />
                    <path d="M 296 68 C 292 118, 266 154, 224 172" fill="none" stroke="url(#armTubeGrad)" strokeWidth="5.2" strokeLinecap="round" />
                    <g transform="translate(224, 172) rotate(32)">
                      <rect x="-15" y="-5.5" width="19" height="11" rx="2.5" fill="#1e293b" stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
                      <polygon points="-15,-3 -23,-1 -23,1 -15,3" fill="#e2e8f0" />
                      <circle cx="-21" cy="0" r="1.6" fill={theme.accent} />
                    </g>
                  </g>

                  <g
                    role="button"
                    tabIndex={0}
                    aria-label="Cue and play vinyl"
                    onClick={handleCueToGroove}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleCueToGroove();
                      }
                    }}
                    style={{ cursor: "pointer" }}
                  >
                    <rect x="278" y="224" width="70" height="34" rx="10" fill="#0d121b" stroke="rgba(255,255,255,0.16)" strokeWidth="1" />
                    <circle cx="296" cy="241" r="8" fill="#161d2b" stroke={isPlaying ? theme.accent : "rgba(255,255,255,0.28)"} strokeWidth="1.4" />
                    <path d="M 296 236.8 V 241.4 M 293.3 238.8 A 3.4 3.4 0 1 0 298.7 238.8" fill="none" stroke={isPlaying ? theme.accent : "#cbd5e1"} strokeWidth="1.25" strokeLinecap="round" />
                    <text x="324" y="244.5" textAnchor="middle" fill={isPlaying ? "#f8fafc" : "#94a3b8"} fontSize="8.5" fontWeight="700" letterSpacing="0.9">
                      CUE
                    </text>
                  </g>
                </svg>
              </div>

              <audio
                ref={audioRef}
                key={currentTrack.id}
                src={audioSrc || undefined}
                loop={loopMode === "track"}
                onLoadedMetadata={(e) => {
                  setAudioError(null);
                  const dur = e.currentTarget.duration || currentTrack.duration_sec || 0;
                  setDuration(dur);
                  applyPlaybackVisuals(e.currentTarget.currentTime || 0, dur, isPlayingRef.current);
                  triggerAutoPlayIfReady(e.currentTarget, currentTrack.id);
                }}
                onCanPlay={(e) => {
                  triggerAutoPlayIfReady(e.currentTarget, currentTrack.id);
                }}
                onPlay={() => {
                  setAudioError(null);
                  setIsPlaying(true);
                  const dur = audioRef.current?.duration && Number.isFinite(audioRef.current.duration) ? audioRef.current.duration : durationRef.current;
                  applyPlaybackVisuals(audioRef.current?.currentTime || 0, dur, true);
                }}
                onPause={() => {
                  setIsPlaying(false);
                  const dur = audioRef.current?.duration && Number.isFinite(audioRef.current.duration) ? audioRef.current.duration : durationRef.current;
                  applyPlaybackVisuals(audioRef.current?.currentTime || 0, dur, false);
                }}
                onEnded={handleEnded}
                onError={() => {
                  pendingAutoPlayIdRef.current = null;
                  autoPlayTriggeredForIdRef.current = null;
                  clearPendingPlayTimer();
                  setIsPlaying(false);
                  const ext = currentTrack.title ? getFileExtension(currentTrack.title) : "";
                  setAudioError(
                    ext === ".dat" || !audioSrc
                      ? "This .DAT file cannot be played directly in the browser (raw/container DAT streams often require server-side remuxing or transcoding)."
                      : "Unable to decode this audio file in the current browser or WebView."
                  );
                }}
              />

              {audioError && (
                <div role="alert" style={{ position: "relative", zIndex: 1, padding: "10px 12px", borderRadius: 12, background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(248, 113, 113, 0.35)", color: "#fecaca", fontSize: 12.5, lineHeight: 1.45 }}>
                  {audioError}
                </div>
              )}

              <div className="deck-controller-stack">
                <div className="deck-seek-group">
                  <input
                    ref={seekSliderRef}
                    type="range"
                    aria-label="Seek track position"
                    className="seek-slider"
                    min={0}
                    max={duration || 100}
                    step={0.1}
                    defaultValue={0}
                    onChange={handleSeek}
                    style={{ width: "100%", background: "linear-gradient(to right, #F3F4F6 0%, #2A2E37 0%)" }}
                  />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, fontSize: 12, color: "#9CA3AF", fontVariantNumeric: "tabular-nums" }}>
                    <span ref={currentTimeLabelRef} style={{ flexShrink: 0, width: 44 }}>0:00</span>
                    <span ref={durationLabelRef} style={{ flexShrink: 0, width: 44, textAlign: "right" }}>{formatTime(duration)}</span>
                  </div>
                </div>

                <div className="transport-bar" role="group" aria-label="Playback transport controls">
                  <button type="button" aria-label={shuffleLabel} aria-pressed={shuffleEnabled} title={shuffleLabel} className={`tactile-btn transport-side-btn${shuffleEnabled ? " is-active" : ""}`} onClick={toggleShuffle}>
                    <ShuffleIcon />
                    {shuffleEnabled && <span className="transport-dot" aria-hidden="true" />}
                  </button>

                  <div className="transport-center">
                    <button type="button" aria-label="Previous track" className="tactile-btn transport-skip-btn" onClick={() => advanceQueue("prev")}>
                      <PrevFilledIcon />
                    </button>
                    <button type="button" aria-label={isPlaying ? "Pause" : "Play"} className="tactile-btn transport-play-btn" onClick={togglePlay}>
                      {isPlaying ? <PauseFilledIcon /> : <PlayFilledIcon />}
                    </button>
                    <button type="button" aria-label="Next track" className="tactile-btn transport-skip-btn" onClick={() => advanceQueue("next")}>
                      <NextFilledIcon />
                    </button>
                  </div>

                  <button type="button" aria-label={loopLabel} aria-pressed={loopMode !== "off"} title={loopLabel} className={`tactile-btn transport-side-btn${loopMode !== "off" ? " is-active" : ""}`} onClick={cycleLoopMode}>
                    <RepeatIcon mode={loopMode} />
                    {loopMode === "queue" && <span className="transport-dot" aria-hidden="true" />}
                  </button>
                </div>

                <div className="transport-vol-row">
                  <span style={{ fontSize: 13, color: "#9CA3AF", flexShrink: 0 }}>{volume === 0 ? "🔇" : "🔊"}</span>
                  <input
                    type="range"
                    aria-label="Volume"
                    className="vol-slider"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volume}
                    onChange={(e) => setVolume(parseFloat(e.target.value))}
                    style={{ width: "100%", background: `linear-gradient(to right, rgba(248,250,252,0.75) ${volume * 100}%, #2A2E37 ${volume * 100}%)` }}
                  />
                </div>
              </div>

              <div className="inline-lyrics-block hero-lyrics-footer has-desktop-rail" style={{ position: "relative", zIndex: 1, overflowAnchor: "none" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: lyricsPreviewOpen ? 10 : 0 }}>
                  <span style={{ fontSize: 12, fontWeight: 500, color: "#8b95a7" }}>
                    Lyrics {lyrics.length > 0 ? "• Click line to seek" : ""}
                  </span>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <button
                      type="button"
                      aria-expanded={lyricsPreviewOpen}
                      onClick={() => {
                        setLyricsSnapToken((n) => n + 1);
                        setLyricsPreviewOpen((v) => !v);
                      }}
                      style={{ minHeight: 30, padding: "4px 10px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.1)", background: lyricsPreviewOpen ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.04)", color: "#cbd5e1", fontSize: 11, cursor: "pointer" }}
                    >
                      {lyricsPreviewOpen ? "Hide" : "Preview"}
                    </button>
                    <button
                      type="button"
                      aria-expanded={lyricsExpanded}
                      onClick={() => {
                        setLyricsSnapToken((n) => n + 1);
                        setLyricsExpanded(true);
                      }}
                      style={{ minHeight: 30, padding: "4px 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.1)", background: "rgba(255,255,255,0.04)", color: "#cbd5e1", fontSize: 11, cursor: "pointer" }}
                    >
                      Expand
                    </button>
                  </div>
                </div>

                {lyricsPreviewOpen && (
                  <SyncedLyricsViewport
                    trackKey={currentTrack.id}
                    lyrics={lyrics}
                    activeIndex={activeIndex}
                    plainLyrics={currentTrack.plain_lyrics}
                    snapToken={lyricsSnapToken}
                    style={{ height: 220, borderRadius: 16, background: "rgba(11,14,20,0.34)", paddingRight: 0, marginRight: 0 }}
                    formatTime={formatTime}
                    onSeekLine={handleSeekToLine}
                  />
                )}
              </div>
            </section>
          )}

          <section className="your-playlist-section" aria-label="Your Playlist">
            <div className="your-playlist-header">
              <h2 className="your-playlist-title">Your Playlist</h2>
              <span className="your-playlist-meta">
                {activePlaylistName} • {tracks.length}
              </span>
            </div>
            <ul ref={mobileListRef} className="mobile-playlist-list">
              {tracks.map((t, idx) => {
                const isSelected = currentTrack?.id === t.id;
                const isDraggingThis = dragOverlay !== null && dragOverlay.sourceIndex === idx;
                return (
                  <TrackRowItem
                    key={t.id}
                    track={t}
                    index={idx}
                    isSelected={isSelected}
                    isPlaying={isSelected && isPlaying}
                    elapsedSec={isSelected ? rowElapsedSec : 0}
                    totalDurationSec={isSelected ? duration : t.duration_sec ?? 0}
                    coverSrc={resolveCoverSrc(t)}
                    isMenuOpen={openMenuTrackId === t.id}
                    isSourcePlaceholder={isDraggingThis}
                    shiftOffsetPx={dragOverlay && !dragOverlay.isDesktop ? getRowShiftOffset(idx) : 0}
                    isShiftAnimating={dragOverlay !== null && !dragOverlay.isDesktop}
                    dropIndicator={
                      dragOverlay && !dragOverlay.isDesktop && dragOverlay.targetIndex === idx ? dragOverlay.position : null
                    }
                    onSelect={handleSelectTrack}
                    onCoverError={handleCoverError}
                    onToggleMenu={toggleRowMenu}
                    setTriggerRef={setTrackTriggerRef}
                    onDragStartRow={handleDragStartRow}
                    onRowPointerMove={handleRowPointerMove}
                    onRowPointerUp={handleRowPointerUp}
                    setRowRef={(i, el) => {
                      mobileRowRefs.current[i] = el;
                    }}
                  />
                );
              })}
            </ul>
          </section>
        </main>

        <aside className="desktop-lyrics-rail" aria-label="Synchronized lyrics">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, paddingInline: 2, flexShrink: 0 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: "#e6ebf3" }}>
              Lyrics {lyrics.length > 0 ? "• Click line to seek" : ""}
            </span>
            <button
              type="button"
              aria-expanded={lyricsExpanded}
              onClick={() => {
                setLyricsSnapToken((n) => n + 1);
                setLyricsExpanded(true);
              }}
              style={{ minHeight: 28, padding: "3px 10px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.12)", background: "rgba(255,255,255,0.05)", color: "#cbd5e1", fontSize: 11, cursor: "pointer" }}
            >
              Expand
            </button>
          </div>
          <SyncedLyricsViewport
            trackKey={currentTrack?.id ?? "empty"}
            lyrics={lyrics}
            activeIndex={activeIndex}
            plainLyrics={currentTrack?.plain_lyrics ?? null}
            snapToken={lyricsSnapToken}
            style={{ flex: "1 1 auto", minHeight: 0, height: "100%", paddingRight: 0, marginRight: 0 }}
            formatTime={formatTime}
            onSeekLine={handleSeekToLine}
          />
        </aside>
      </div>

      {dragOverlay && (
        <div
          ref={dragGhostRef}
          aria-hidden="true"
          className="drag-ghost-card"
          style={{
            left: dragOverlay.left,
            width: dragOverlay.width,
            minHeight: dragOverlay.height,
            transform: `translate3d(0, ${dragOverlay.y}px, 0) scale(1.02)`,
          }}
        >
          <div className="track-row-inner">
            <span className="playlist-cover-circle shrink-0 w-10 h-10 aspect-square rounded-full overflow-hidden grid place-items-center bg-[#121722] text-xs font-bold text-slate-100">
              {resolveCoverSrc(dragOverlay.track) ? (
                <img
                  src={resolveCoverSrc(dragOverlay.track)!}
                  alt=""
                  decoding="async"
                  className="w-full h-full object-cover object-center block"
                />
              ) : (
                <span>{getTrackMonogram(dragOverlay.track.title)}</span>
              )}
            </span>
            <span className="playlist-track-meta min-w-0 flex-1 grid gap-0.5 text-left">
              <span className="playlist-track-title truncate">{dragOverlay.track.title}</span>
              <span className="playlist-track-sub truncate">
                <span>{dragOverlay.track.artist || "Unknown Artist"}</span>
                <span>•</span>
                <span>{formatTime(dragOverlay.track.duration_sec)}</span>
              </span>
            </span>
          </div>
        </div>
      )}

      {lyricsExpanded && currentTrack && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Full-screen lyrics for ${currentTrack.title}`}
          style={{ position: "fixed", inset: 0, zIndex: 50, display: "flex", flexDirection: "column", background: "#090c12", paddingTop: "max(14px, env(safe-area-inset-top, 14px))", paddingBottom: "max(14px, env(safe-area-inset-bottom, 14px))", paddingInline: "clamp(14px, 4vw, 32px)", overflow: "hidden" }}
        >
          <div aria-hidden style={{ position: "absolute", inset: "-10%", zIndex: 0, pointerEvents: "none", background: activeCoverSrc ? `url("${activeCoverSrc}") center / cover no-repeat` : theme.glow, filter: "blur(56px)", opacity: activeCoverSrc ? 0.2 : 0.85, transform: "scale(1.12)" }} />
          <div aria-hidden style={{ position: "absolute", inset: 0, zIndex: 0, pointerEvents: "none", background: `radial-gradient(80% 52% at 50% 14%, ${theme.accent}18, rgba(9, 12, 18, 0.72) 60%, rgba(7, 9, 14, 0.94) 100%), linear-gradient(180deg, rgba(7, 9, 14, 0.78) 0%, rgba(9, 12, 18, 0.62) 50%, rgba(7, 9, 14, 0.86) 100%)` }} />

          <div style={{ position: "relative", zIndex: 1, width: "100%", maxWidth: 840, marginInline: "auto", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, paddingBottom: 12, borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
              <div aria-hidden="true" className={`modal-cd-disc${isPlaying ? "" : " is-paused"}`} style={{ background: activeCoverSrc ? "#14070a" : theme.labelBg }}>
                {activeCoverSrc ? (
                  <img src={activeCoverSrc} alt={currentTrack.title} decoding="async" onError={() => handleCoverError(currentTrack.id)} />
                ) : (
                  <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", fontSize: 12, fontWeight: 700, color: "#f8fafc" }}>{getTrackMonogram(currentTrack.title)}</div>
                )}
                <div className="modal-cd-sheen" />
                <div className="modal-cd-hub-ring" />
                <div className="modal-cd-hole" />
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: "clamp(15px, 2.4vw, 18px)", fontWeight: 650, color: "#f8fafc", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{currentTrack.title}</div>
                <div style={{ fontSize: 12.5, color: "#9aa4b6", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{currentTrack.artist || "Unknown Artist"}</div>
              </div>
            </div>
            <button type="button" aria-label="Close full-screen lyrics" onClick={() => setLyricsExpanded(false)} style={{ width: 36, height: 36, borderRadius: 999, border: "1px solid rgba(255,255,255,0.14)", background: "rgba(255,255,255,0.05)", color: "#e2e8f0", fontSize: 15, cursor: "pointer", display: "grid", placeItems: "center", flexShrink: 0 }}>
              ✕
            </button>
          </div>

          <SyncedLyricsViewport
            trackKey={currentTrack.id}
            lyrics={lyrics}
            activeIndex={activeIndex}
            plainLyrics={currentTrack.plain_lyrics}
            isModal
            snapToken={lyricsSnapToken}
            style={{ position: "relative", zIndex: 1, flex: 1, width: "100%", maxWidth: 840, marginInline: "auto", paddingRight: 0, marginRight: 0 }}
            formatTime={formatTime}
            onSeekLine={handleSeekToLine}
          />

          <div style={{ position: "relative", zIndex: 1, width: "100%", maxWidth: 840, marginInline: "auto", paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.1)", display: "grid", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span ref={modalCurrentTimeLabelRef} style={{ fontSize: 12, color: "#9CA3AF", fontVariantNumeric: "tabular-nums", width: 42, flexShrink: 0 }}>0:00</span>
              <input ref={modalSeekSliderRef} type="range" aria-label="Seek track position in lyrics view" className="seek-slider" min={0} max={duration || 100} step={0.1} defaultValue={0} onChange={handleSeek} style={{ flex: 1, background: "linear-gradient(to right, #F3F4F6 0%, #2A2E37 0%)" }} />
              <span ref={modalDurationLabelRef} style={{ fontSize: 12, color: "#9CA3AF", fontVariantNumeric: "tabular-nums", width: 42, textAlign: "right", flexShrink: 0 }}>{formatTime(duration)}</span>
            </div>

            <div className="transport-bar" role="group" aria-label="Full-screen lyrics transport controls">
              <button type="button" aria-label={shuffleLabel} aria-pressed={shuffleEnabled} title={shuffleLabel} className={`tactile-btn transport-side-btn${shuffleEnabled ? " is-active" : ""}`} onClick={toggleShuffle}>
                <ShuffleIcon />
                {shuffleEnabled && <span className="transport-dot" aria-hidden="true" />}
              </button>
              <div className="transport-center">
                <button type="button" aria-label="Previous track" className="tactile-btn transport-skip-btn" onClick={() => advanceQueue("prev")}>
                  <PrevFilledIcon />
                </button>
                <button type="button" aria-label={isPlaying ? "Pause" : "Play"} className="tactile-btn transport-play-btn" onClick={togglePlay}>
                  {isPlaying ? <PauseFilledIcon /> : <PlayFilledIcon />}
                </button>
                <button type="button" aria-label="Next track" className="tactile-btn transport-skip-btn" onClick={() => advanceQueue("next")}>
                  <NextFilledIcon />
                </button>
              </div>
              <button type="button" aria-label={loopLabel} aria-pressed={loopMode !== "off"} title={loopLabel} className={`tactile-btn transport-side-btn${loopMode !== "off" ? " is-active" : ""}`} onClick={cycleLoopMode}>
                <RepeatIcon mode={loopMode} />
                {loopMode === "queue" && <span className="transport-dot" aria-hidden="true" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {renamingPlaylist && (
        <div role="dialog" aria-modal="true" aria-label={`Rename playlist ${renamingPlaylist.name}`} onClick={() => setRenamingPlaylist(null)} style={{ position: "fixed", inset: 0, zIndex: 66, background: "rgba(5, 7, 12, 0.78)", display: "grid", placeItems: "center", padding: 16 }}>
          <form onSubmit={handleSaveRenamePlaylist} onClick={(e) => e.stopPropagation()} style={{ width: "min(100%, 380px)", borderRadius: 20, background: "#111622", border: "1px solid rgba(255,255,255,0.15)", boxShadow: "0 24px 60px rgba(0,0,0,0.75)", padding: 18, display: "grid", gap: 12 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "#f8fafc" }}>Rename Playlist</h2>
              <p style={{ margin: "2px 0 0", fontSize: 12, color: "#8b95a7" }}>{renamingPlaylist.name}</p>
            </div>
            <input type="text" autoFocus className="edit-field-input" value={renameValue} onChange={(e) => setRenameValue(e.target.value)} placeholder="Playlist name..." />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button type="button" onClick={() => setRenamingPlaylist(null)} style={{ minHeight: 36, padding: "0 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.12)", background: "transparent", color: "#cbd5e1", fontSize: 12.5, cursor: "pointer" }}>Cancel</button>
              <button type="submit" disabled={savingRename || !renameValue.trim()} style={{ minHeight: 36, padding: "0 16px", borderRadius: 999, border: "1px solid rgba(96,165,250,0.45)", background: "rgba(59,130,246,0.24)", color: "#eff6ff", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>{savingRename ? "Saving..." : "Save"}</button>
            </div>
          </form>
        </div>
      )}

      {editingTrack && (
        <div role="dialog" aria-modal="true" aria-label={`Edit tags and lyrics for ${editingTrack.title}`} onClick={() => { setEditingTrack(null); setEditError(null); }} style={{ position: "fixed", inset: 0, zIndex: 65, background: "rgba(5, 7, 12, 0.78)", display: "grid", placeItems: "center", padding: "max(16px, env(safe-area-inset-top, 16px)) 16px max(16px, env(safe-area-inset-bottom, 16px))" }}>
          <form onSubmit={handleSaveEditTrack} onClick={(e) => e.stopPropagation()} style={{ width: "min(100%, 480px)", maxHeight: "88dvh", overflowY: "auto", borderRadius: 20, background: "#111622", border: "1px solid rgba(255,255,255,0.15)", boxShadow: "0 24px 60px rgba(0,0,0,0.75)", padding: 18, display: "grid", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: 16, fontWeight: 650, color: "#f8fafc" }}>Edit Tags &amp; Lyrics</h2>
                <p style={{ margin: "2px 0 0", fontSize: 12, color: "#8b95a7" }}>{editingTrack.title}</p>
              </div>
              <button type="button" aria-label="Close tag editor" onClick={() => { setEditingTrack(null); setEditError(null); }} style={{ width: 32, height: 32, borderRadius: 999, border: "1px solid rgba(255,255,255,0.12)", background: "rgba(255,255,255,0.04)", color: "#cbd5e1", cursor: "pointer" }}>✕</button>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ width: 48, height: 48, borderRadius: 12, overflow: "hidden", background: "#0b0e14", border: "1px solid rgba(255,255,255,0.14)", display: "grid", placeItems: "center", flexShrink: 0 }}>
                {!editDraft.clearCover && editDraft.coverDataUrl ? (
                  <img src={editDraft.coverDataUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                ) : (
                  <span style={{ fontSize: 12, fontWeight: 700 }}>{getTrackMonogram(editDraft.title || editingTrack.title)}</span>
                )}
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <label style={{ minHeight: 32, padding: "0 12px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.16)", background: "rgba(255,255,255,0.06)", color: "#e2e8f0", fontSize: 12, display: "inline-flex", alignItems: "center", cursor: "pointer" }}>
                  Replace Cover
                  <input type="file" accept="image/*" onChange={handleEditCoverFileChange} style={{ display: "none" }} />
                </label>
                {(editDraft.coverDataUrl || editingTrack.cover_url) && !editDraft.clearCover && (
                  <button
                    type="button"
                    onClick={() => setEditDraft((prev) => ({ ...prev, clearCover: true, coverLabel: "Removed on save" }))}
                    style={{ minHeight: 32, padding: "0 10px", borderRadius: 999, border: "1px solid rgba(248,113,113,0.35)", background: "transparent", color: "#fca5a5", fontSize: 12, cursor: "pointer" }}
                  >
                    Remove Cover
                  </button>
                )}
                {editDraft.coverLabel && <span style={{ fontSize: 11.5, color: "#94a3b8" }}>{editDraft.coverLabel}</span>}
              </div>
            </div>

            <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#9aa4b6" }}>
              Title
              <input type="text" className="edit-field-input" value={editDraft.title} onChange={(e) => setEditDraft((prev) => ({ ...prev, title: e.target.value }))} />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#9aa4b6" }}>
                Artist
                <input type="text" className="edit-field-input" value={editDraft.artist} onChange={(e) => setEditDraft((prev) => ({ ...prev, artist: e.target.value }))} />
              </label>
              <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#9aa4b6" }}>
                Album
                <input type="text" className="edit-field-input" value={editDraft.album} onChange={(e) => setEditDraft((prev) => ({ ...prev, album: e.target.value }))} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#9aa4b6" }}>
              Synced LRC
              <textarea rows={4} className="edit-field-textarea" placeholder="[00:12.00] Line text..." value={editDraft.synced_lrc} onChange={(e) => setEditDraft((prev) => ({ ...prev, synced_lrc: e.target.value }))} />
            </label>
            <label style={{ display: "grid", gap: 5, fontSize: 12, color: "#9aa4b6" }}>
              Plain Lyrics
              <textarea rows={3} className="edit-field-textarea" value={editDraft.plain_lyrics} onChange={(e) => setEditDraft((prev) => ({ ...prev, plain_lyrics: e.target.value }))} />
            </label>

            {editError && (
              <div role="alert" style={{ padding: "8px 12px", borderRadius: 10, background: "rgba(239,68,68,0.14)", border: "1px solid rgba(248,113,113,0.4)", color: "#fecaca", fontSize: 12 }}>
                {editError}
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
              <button type="button" onClick={() => { setEditingTrack(null); setEditError(null); }} style={{ minHeight: 36, padding: "0 14px", borderRadius: 999, border: "1px solid rgba(255,255,255,0.12)", background: "transparent", color: "#cbd5e1", fontSize: 12.5, cursor: "pointer" }}>Cancel</button>
              <button type="submit" disabled={savingEdit} style={{ minHeight: 36, padding: "0 16px", borderRadius: 999, border: "1px solid rgba(96,165,250,0.45)", background: "rgba(59,130,246,0.24)", color: "#eff6ff", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>{savingEdit ? "Saving..." : "Save Changes"}</button>
            </div>
          </form>
        </div>
      )}

      {activeMenuPlaylist && playlistMenuCoords && (
        <div ref={playlistMenuPanelRef} role="menu" aria-label={`Playlist options for ${activeMenuPlaylist.name}`} style={{ position: "fixed", top: playlistMenuCoords.top, left: playlistMenuCoords.left, width: Math.min(204, window.innerWidth - 24), zIndex: 62, padding: 6, borderRadius: 14, background: "rgba(15,20,30,0.98)", border: "1px solid rgba(255,255,255,0.16)", boxShadow: "0 18px 40px rgba(0,0,0,0.68)", display: "grid", gap: 2 }}>
          <button type="button" role="menuitem" className="menu-item-btn" onClick={() => openRenamePlaylistModal(activeMenuPlaylist)}><span>Rename Playlist</span></button>
          {selectedPlaylistId === activeMenuPlaylist.id && (
            <button type="button" role="menuitem" className="menu-item-btn" onClick={() => { closePlaylistMenu(false); void handleSelectPlaylist(null); }}><span>Clear Filter</span></button>
          )}
          <div style={{ height: 1, background: "rgba(255,255,255,0.08)", margin: "2px 4px" }} />
          {confirmDeletePlaylistId === activeMenuPlaylist.id ? (
            <div style={{ padding: "6px 8px", display: "grid", gap: 6 }}>
              <span style={{ fontSize: 11.5, color: "#fecaca", lineHeight: 1.35 }}>Delete &ldquo;{activeMenuPlaylist.name}&rdquo;?</span>
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" onClick={() => setConfirmDeletePlaylistId(null)} style={{ flex: 1, minHeight: 30, borderRadius: 8, border: "1px solid rgba(255,255,255,0.14)", background: "transparent", color: "#cbd5e1", fontSize: 11.5, cursor: "pointer" }}>Cancel</button>
                <button type="button" onClick={() => void handleDeletePlaylist(activeMenuPlaylist)} style={{ flex: 1, minHeight: 30, borderRadius: 8, border: "1px solid rgba(248,113,113,0.45)", background: "rgba(239,68,68,0.22)", color: "#fecaca", fontSize: 11.5, fontWeight: 600, cursor: "pointer" }}>Delete</button>
              </div>
            </div>
          ) : (
            <button type="button" role="menuitem" className="menu-item-btn danger" onClick={() => setConfirmDeletePlaylistId(activeMenuPlaylist.id)}><span>Delete Playlist</span></button>
          )}
        </div>
      )}

      {activeMenuTrack && menuCoords && (
        <div ref={menuPanelRef} role="menu" aria-label={`Actions for ${activeMenuTrack.title}`} style={{ position: "fixed", top: menuCoords.top, left: menuCoords.left, width: Math.min(248, window.innerWidth - 24), zIndex: 60, padding: 6, borderRadius: 14, background: "rgba(15,20,30,0.98)", border: "1px solid rgba(255,255,255,0.16)", boxShadow: "0 18px 40px rgba(0,0,0,0.68)", display: "grid", gap: 2 }}>
          <button type="button" role="menuitem" className="menu-item-btn" onClick={() => handlePlayNowFromMenu(activeMenuTrack)}>
            <span>Play Now</span>
            <span style={{ fontSize: 11, color: theme.accent }}>▶</span>
          </button>
          <button type="button" role="menuitem" aria-expanded={submenuOpen} className="menu-item-btn" onClick={() => { setSubmenuOpen((v) => !v); setInlineCreatePlaylist(false); }}>
            <span>Add to / Toggle Playlist</span>
            <span style={{ fontSize: 11, color: "#9aa4b6" }}>{submenuOpen ? "▾" : "▸"}</span>
          </button>
          {submenuOpen && (
            <div style={{ margin: "2px 0 4px", padding: 4, borderRadius: 10, background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)", display: "grid", gap: 2, maxHeight: 200, overflowY: "auto" }}>
              {playlists.length > 0 ? (
                playlists.map((pl) => {
                  const isMember = (playlistMembership[activeMenuTrack.id] ?? []).includes(pl.id);
                  return (
                    <button key={pl.id} type="button" role="menuitemcheckbox" aria-checked={isMember} className="menu-item-btn" onClick={() => handleToggleTrackInPlaylist(activeMenuTrack, pl.id)}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{pl.name}</span>
                      <span style={{ fontSize: 12, color: isMember ? theme.accent : "#64748b", flexShrink: 0 }}>{isMember ? "✓" : "+"}</span>
                    </button>
                  );
                })
              ) : (
                <div style={{ padding: "6px 8px", fontSize: 11.5, color: "#8b95a7" }}>No custom playlists yet.</div>
              )}
              {!inlineCreatePlaylist ? (
                <button type="button" className="menu-item-btn" style={{ color: "#93c5fd", fontSize: 12 }} onClick={() => setInlineCreatePlaylist(true)}>
                  <span>+ Create &amp; add...</span>
                </button>
              ) : (
                <form onSubmit={(e) => handleCreatePlaylistAndAddTrack(e, activeMenuTrack)} style={{ display: "flex", gap: 4, padding: 2 }}>
                  <input type="text" autoFocus value={inlinePlaylistName} onChange={(e) => setInlinePlaylistName(e.target.value)} placeholder="New playlist..." style={{ flex: 1, minWidth: 0, height: 30, padding: "0 8px", borderRadius: 8, border: "1px solid rgba(255,255,255,0.2)", background: "#0b0e14", color: "#f8fafc", fontSize: 12, outline: "none" }} />
                  <button type="submit" disabled={creatingPlaylist || !inlinePlaylistName.trim()} style={{ height: 30, padding: "0 9px", borderRadius: 8, border: "1px solid rgba(96,165,250,0.45)", background: "rgba(59,130,246,0.22)", color: "#dbeafe", fontSize: 11.5, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}>{creatingPlaylist ? "…" : "Add"}</button>
                </form>
              )}
            </div>
          )}
          <button type="button" role="menuitem" className="menu-item-btn" onClick={() => openEditTrackModal(activeMenuTrack)}><span>Edit Tags / Lyrics</span></button>
          {selectedPlaylistId !== null && (
            <button type="button" role="menuitem" className="menu-item-btn" onClick={() => handleRemoveFromPlaylist(activeMenuTrack)}><span>Remove from playlist</span></button>
          )}
          <div style={{ height: 1, background: "rgba(255,255,255,0.08)", margin: "2px 4px" }} />
          <button type="button" role="menuitem" className="menu-item-btn danger" onClick={() => handleDeleteTrack(activeMenuTrack)}><span>Delete Track</span></button>
        </div>
      )}

      {undoAction && (
        <div role="status" style={{ position: "fixed", left: "50%", bottom: "max(16px, env(safe-area-inset-bottom, 16px))", transform: "translateX(-50%)", width: "min(92vw, 520px)", zIndex: 50, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "10px 16px", borderRadius: 999, background: "rgba(18,23,34,0.96)", border: "1px solid rgba(255,255,255,0.18)", boxShadow: "0 14px 34px rgba(0,0,0,0.6)", fontSize: 13, color: "#f8fafc" }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {undoAction.kind === "delete-track" && `Deleted "${undoAction.track.title}"`}
            {undoAction.kind === "remove-from-playlist" && `Removed "${undoAction.track.title}" from "${undoAction.playlistName}"`}
            {undoAction.kind === "delete-playlist" && `Deleted playlist "${undoAction.playlist.name}"`}
          </span>
          <button type="button" onClick={handleUndo} style={{ minHeight: 32, padding: "4px 12px", borderRadius: 999, border: "1px solid rgba(96,165,250,0.45)", background: "rgba(59,130,246,0.2)", color: "#93c5fd", fontSize: 12, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}>Undo</button>
        </div>
      )}
    </div>
  );
}

export default App;