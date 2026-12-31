import base64
from contextlib import asynccontextmanager
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .audio_lyrics import extract_mp3_metadata, fetch_lrclib_lyrics
from .config import LRCLIB_BASE_URL
from .db import get_conn, init_db

BASE_DIR = Path(__file__).resolve().parent.parent
UPLOAD_DIR = BASE_DIR / "uploads"
COVERS_DIR = BASE_DIR / "covers"
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
COVERS_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_EXTENSIONS = {".mp3", ".m4a", ".flac", ".dat"}
AUDIO_MEDIA_TYPES = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".flac": "audio/flac",
    ".dat": "application/octet-stream",
}
COVER_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")

ALLOWED_ORIGINS = [
    "https://monodeck-psi.vercel.app",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]

def get_audio_extension(filename: str | None) -> str:
    if not filename:
        return ""
    return Path(filename).suffix.lower()


def detect_image_kind(data: bytes) -> tuple[str, str] | None:
    if len(data) >= 3 and data[:3] == b"\xff\xd8\xff":
        return ".jpg", "image/jpeg"
    if len(data) >= 8 and data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png", "image/png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp", "image/webp"
    return None


def find_cover_url_on_disk(track_id: int) -> str | None:
    for ext in COVER_EXTENSIONS:
        candidate = COVERS_DIR / f"{track_id}{ext}"
        if candidate.exists() and candidate.is_file():
            normalized = ".jpg" if ext == ".jpeg" else ext
            return f"/covers/{track_id}{normalized}"
    return None


def _extract_cover_bytes_mutagen(path: Path, ext: str) -> bytes | None:
    try:
        from mutagen import File as MutagenFile  # type: ignore

        audio = MutagenFile(path)
        if audio is None:
            return None

        # FLAC: direct pictures list
        pictures = getattr(audio, "pictures", None)
        if pictures:
            for pic in pictures:
                data = getattr(pic, "data", None)
                if data:
                    return bytes(data)

        tags = getattr(audio, "tags", None)
        if not tags:
            return None

        # M4A / MP4: covr atom
        if ext == ".m4a" and "covr" in tags:
            covr_list = tags["covr"]
            if covr_list:
                return bytes(covr_list[0])

        # FLAC Vorbis comment: base64 METADATA_BLOCK_PICTURE
        if ext == ".flac" and "metadata_block_picture" in tags:
            from mutagen.flac import Picture  # type: ignore

            for b64 in tags["metadata_block_picture"]:
                raw_pic = base64.b64decode(b64)
                pic = Picture(raw_pic)
                if pic.data:
                    return bytes(pic.data)

        # MP3: ID3 APIC frames
        if ext == ".mp3":
            for key, frame in tags.items():
                if key.startswith("APIC") and getattr(frame, "data", None):
                    return bytes(frame.data)
    except Exception:
        return None

    return None


def _extract_cover_bytes_ffmpeg(path: Path) -> bytes | None:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        return None

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        out_path = Path(tmp.name)

    try:
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-y",
                "-v",
                "error",
                "-i",
                str(path),
                "-an",
                "-frames:v",
                "1",
                str(out_path),
            ],
            capture_output=True,
            timeout=15,
        )
        if proc.returncode == 0 and out_path.exists() and out_path.stat().st_size > 32:
            return out_path.read_bytes()
    except Exception:
        return None
    finally:
        out_path.unlink(missing_ok=True)

    return None


def save_track_cover(track_id: int, audio_path: Path, ext: str) -> str | None:
    for old in COVERS_DIR.glob(f"{track_id}.*"):
        old.unlink(missing_ok=True)

    cover_bytes = _extract_cover_bytes_mutagen(audio_path, ext)
    if not cover_bytes and ext != ".dat":
        cover_bytes = _extract_cover_bytes_ffmpeg(audio_path)

    if not cover_bytes:
        return None

    detected = detect_image_kind(cover_bytes)
    if not detected:
        return None

    img_ext, _ = detected
    dest = COVERS_DIR / f"{track_id}{img_ext}"
    dest.write_bytes(cover_bytes)
    return f"/covers/{track_id}{img_ext}"


def extract_metadata_with_fallback(tmp_path: Path, filename: str, ext: str) -> dict:
    fallback_title = Path(filename).stem or "Untitled"
    fallback = {
        "title": fallback_title,
        "artist": None,
        "album": None,
        "duration_sec": None,
    }

    if ext == ".dat":
        return fallback

    try:
        meta = extract_mp3_metadata(tmp_path, filename) or {}
    except Exception:
        meta = {}

    if ext in {".m4a", ".flac"}:
        try:
            from mutagen import File as MutagenFile  # type: ignore

            audio = MutagenFile(tmp_path, easy=True)
            if audio is not None:
                if getattr(audio, "info", None) and getattr(audio.info, "length", None):
                    meta.setdefault("duration_sec", round(float(audio.info.length), 2))
                tags = getattr(audio, "tags", None) or {}
                if tags.get("title"):
                    meta.setdefault("title", str(tags["title"][0]))
                if tags.get("artist"):
                    meta.setdefault("artist", str(tags["artist"][0]))
                if tags.get("album"):
                    meta.setdefault("album", str(tags["album"][0]))
        except Exception:
            pass

    return {
        "title": meta.get("title") or fallback["title"],
        "artist": meta.get("artist"),
        "album": meta.get("album"),
        "duration_sec": meta.get("duration_sec"),
    }


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


app = FastAPI(title="MP3 Lyrics Mini App API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_origin_regex=r"https://.*\.trycloudflare\.com",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.mount("/covers", StaticFiles(directory=str(COVERS_DIR)), name="covers")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/api/tracks/upload")
async def upload_track(
    file: UploadFile = File(...),
    telegram_user_id: int = Form(...),
):
    ext = get_audio_extension(file.filename)
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Only .mp3, .m4a, .flac, and .dat files are supported",
        )
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Empty file")

    stored_name = f"{uuid.uuid4().hex}{ext}"
    stored_path = UPLOAD_DIR / stored_name
    stored_path.write_bytes(raw)

    with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
        tmp.write(raw)
        tmp_path = Path(tmp.name)

    try:
        meta = extract_metadata_with_fallback(tmp_path, file.filename or stored_name, ext)
    finally:
        tmp_path.unlink(missing_ok=True)

    synced_lrc, plain_lyrics = await fetch_lrclib_lyrics(
        base_url=LRCLIB_BASE_URL,
        title=meta["title"],
        artist=meta["artist"],
        album=meta["album"],
        duration_sec=meta["duration_sec"],
    )

    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO tracks (
                telegram_user_id, telegram_file_id, title, artist, album,
                duration_sec, synced_lrc, plain_lyrics
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                telegram_user_id,
                f"local:{stored_name}",
                meta["title"],
                meta["artist"],
                meta["album"],
                meta["duration_sec"],
                synced_lrc,
                plain_lyrics,
            ),
        )
        track_id = cur.lastrowid

    cover_url = save_track_cover(track_id, stored_path, ext)

    return {
        "id": track_id,
        **meta,
        "cover_url": cover_url,
        "has_synced_lyrics": bool(synced_lrc),
        "synced_lrc": synced_lrc,
        "plain_lyrics": plain_lyrics,
    }


@app.get("/api/tracks")
def list_tracks(telegram_user_id: int):
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT id, title, artist, album, duration_sec, synced_lrc, plain_lyrics, created_at
            FROM tracks
            WHERE telegram_user_id = ?
            ORDER BY id DESC
            """,
            (telegram_user_id,),
        ).fetchall()
    result = []
    for r in rows:
        item = dict(r)
        item["cover_url"] = find_cover_url_on_disk(item["id"])
        result.append(item)
    return result


@app.get("/api/tracks/{track_id}/audio")
def stream_track_audio(track_id: int, request: Request):
    with get_conn() as conn:
        row = conn.execute(
            "SELECT telegram_file_id FROM tracks WHERE id = ?",
            (track_id,),
        ).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Track not found")

    ref = row["telegram_file_id"]
    if not ref.startswith("local:"):
        raise HTTPException(status_code=400, detail="Audio file is not stored locally")

    stored_name = ref.removeprefix("local:")
    file_path = UPLOAD_DIR / stored_name
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="Audio file missing on disk")

    ext = Path(stored_name).suffix.lower()
    media_type = AUDIO_MEDIA_TYPES.get(ext, "application/octet-stream")

    file_size = file_path.stat().st_size
    range_header = request.headers.get("range")

    if range_header:
        units, _, rng = range_header.partition("=")
        start_s, _, end_s = rng.partition("-")
        start = int(start_s) if start_s else 0
        end = int(end_s) if end_s else file_size - 1
        end = min(end, file_size - 1)
        length = end - start + 1

        def iter_range():
            with open(file_path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    remaining -= len(chunk)
                    yield chunk

        return StreamingResponse(
            iter_range(),
            status_code=206,
            media_type=media_type,
            headers={
                "Content-Range": f"bytes {start}-{end}/{file_size}",
                "Accept-Ranges": "bytes",
                "Content-Length": str(length),
            },
        )

    return Response(
        content=file_path.read_bytes(),
        media_type=media_type,
        headers={"Accept-Ranges": "bytes", "Content-Length": str(file_size)},
    )


class PlaylistCreate(BaseModel):
    telegram_user_id: int
    name: str


class PlaylistTrackAdd(BaseModel):
    track_id: int
    position: int | None = None


@app.get("/api/playlists")
def list_playlists(telegram_user_id: int):
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, name FROM playlists WHERE telegram_user_id = ? ORDER BY id DESC",
            (telegram_user_id,),
        ).fetchall()
    return [dict(r) for r in rows]


@app.post("/api/playlists")
def create_playlist(payload: PlaylistCreate):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Playlist name is required")
    with get_conn() as conn:
        cur = conn.execute(
            "INSERT INTO playlists (telegram_user_id, name) VALUES (?, ?)",
            (payload.telegram_user_id, name),
        )
        pid = cur.lastrowid
    return {"id": pid, "name": name}


@app.get("/api/playlists/{playlist_id}/tracks")
def get_playlist_tracks(playlist_id: int):
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT t.id, t.title, t.artist, t.album, t.duration_sec,
                   t.synced_lrc, t.plain_lyrics, pt.position
            FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC, t.id ASC
            """,
            (playlist_id,),
        ).fetchall()
    result = []
    for r in rows:
        item = dict(r)
        item["cover_url"] = find_cover_url_on_disk(item["id"])
        result.append(item)
    return result


@app.post("/api/playlists/{playlist_id}/tracks")
def add_track_to_playlist(playlist_id: int, payload: PlaylistTrackAdd):
    with get_conn() as conn:
        exists = conn.execute("SELECT id FROM playlists WHERE id = ?", (playlist_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Playlist not found")

        pos = payload.position
        if pos is None:
            row = conn.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM playlist_tracks WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchone()
            pos = row["next_pos"]

        conn.execute(
            """
            INSERT OR REPLACE INTO playlist_tracks (playlist_id, track_id, position)
            VALUES (?, ?, ?)
            """,
            (playlist_id, payload.track_id, pos),
        )
    return {"ok": True, "playlist_id": playlist_id, "track_id": payload.track_id, "position": pos}