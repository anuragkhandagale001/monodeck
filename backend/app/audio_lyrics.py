from pathlib import Path
import httpx
from mutagen.easyid3 import EasyID3
from mutagen.mp3 import MP3

MIME_TO_EXT = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}

def extract_mp3_metadata(file_path: Path, fallback_name: str) -> dict:
    audio = MP3(file_path)
    duration_sec = int(round(audio.info.length)) if audio.info and audio.info.length else None

    title = Path(fallback_name).stem
    artist = ""
    album = ""

    try:
        tags = EasyID3(file_path)
        title = (tags.get("title") or [title])[0].strip() or title
        artist = (tags.get("artist") or [""])[0].strip()
        album = (tags.get("album") or [""])[0].strip()
    except Exception:
        pass

    return {
        "title": title,
        "artist": artist,
        "album": album,
        "duration_sec": duration_sec,
    }

def extract_mp3_cover(file_path: Path, covers_dir: Path, stem_id: str) -> str | None:
    audio = MP3(file_path)
    tags = audio.tags
    if not tags:
        return None

    for key, frame in tags.items():
        if key.startswith("APIC") and getattr(frame, "data", None):
            mime = (getattr(frame, "mime", "") or "image/jpeg").lower()
            ext = MIME_TO_EXT.get(mime, ".jpg")
            filename = f"{stem_id}{ext}"
            covers_dir.mkdir(parents=True, exist_ok=True)
            (covers_dir / filename).write_bytes(frame.data)
            return filename
    return None

async def fetch_lrclib_lyrics(
    base_url: str,
    title: str,
    artist: str = "",
    album: str = "",
    duration_sec: int | None = None,
) -> tuple[str | None, str | None]:
    params: dict[str, str | int] = {"track_name": title}
    if artist:
        params["artist_name"] = artist
    if album:
        params["album_name"] = album
    if duration_sec is not None:
        params["duration"] = duration_sec

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(f"{base_url}/api/get", params=params)
        if resp.status_code == 404:
            search_resp = await client.get(
                f"{base_url}/api/search",
                params={"q": f"{artist} {title}".strip()},
            )
            if search_resp.status_code != 200:
                return None, None
            results = search_resp.json()
            if not results:
                return None, None
            best = results[0]
            return best.get("syncedLyrics"), best.get("plainLyrics")

        resp.raise_for_status()
        data = resp.json()
        return data.get("syncedLyrics"), data.get("plainLyrics")
