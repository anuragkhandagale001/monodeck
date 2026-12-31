import { memo, type PointerEvent } from "react";

export type DropPosition = "before" | "after" | null;

export interface PlaylistTrackRowData {
  id: number;
  title: string;
  artist: string | null;
  duration_sec: number | null;
  synced_lrc: string | null;
}

interface TrackRowItemProps {
  track: PlaylistTrackRowData;
  index: number;
  isSelected: boolean;
  isPlaying: boolean;
  elapsedSec: number;
  totalDurationSec: number;
  coverSrc: string | null;
  isMenuOpen: boolean;
  isSourcePlaceholder: boolean;
  shiftOffsetPx: number;
  isShiftAnimating: boolean;
  dropIndicator: DropPosition;
  onSelect: (track: PlaylistTrackRowData) => void;
  onCoverError: (trackId: number) => void;
  onToggleMenu: (trackId: number, btn: HTMLButtonElement) => void;
  setTriggerRef: (trackId: number, el: HTMLButtonElement | null) => void;
  onDragStartRow: (index: number, source: "handle" | "row", clientX: number, clientY: number) => void;
  onRowPointerMove: (clientX: number, clientY: number) => void;
  onRowPointerUp: () => void;
  setRowRef: (index: number, el: HTMLLIElement | null) => void;
}

function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function getTrackMonogram(title: string): string {
  const cleaned = title.trim();
  if (!cleaned) return "MD";
  const parts = cleaned.split(/\s+/);
  return parts.length > 1 ? `${parts[0][0]}${parts[1][0]}`.toUpperCase() : cleaned.slice(0, 2).toUpperCase();
}

export const TrackRowItem = memo(function TrackRowItem({
  track,
  index,
  isSelected,
  isPlaying,
  elapsedSec,
  totalDurationSec,
  coverSrc,
  isMenuOpen,
  isSourcePlaceholder,
  shiftOffsetPx,
  isShiftAnimating,
  dropIndicator,
  onSelect,
  onCoverError,
  onToggleMenu,
  setTriggerRef,
  onDragStartRow,
  onRowPointerMove,
  onRowPointerUp,
  setRowRef,
}: TrackRowItemProps) {
  const timeText = isSelected
    ? `${formatDuration(elapsedSec)} / ${formatDuration(totalDurationSec || track.duration_sec)}`
    : formatDuration(track.duration_sec);

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onDragStartRow(index, "handle", e.clientX, e.clientY);
  };

  return (
    <li
      ref={(el) => setRowRef(index, el)}
      className={[
        "playlist-track-row",
        isSelected ? "is-active" : "",
        isSourcePlaceholder ? "is-source-placeholder" : "",
        isShiftAnimating ? "is-shift-animating" : "",
        dropIndicator === "before" ? "drop-before" : "",
        dropIndicator === "after" ? "drop-after" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        transform: shiftOffsetPx !== 0 ? `translate3d(0, ${shiftOffsetPx}px, 0)` : "translate3d(0, 0, 0)",
        willChange: isSourcePlaceholder || shiftOffsetPx !== 0 ? "transform" : undefined,
      }}
    >
      <div className="track-row-inner">
        <button
          type="button"
          className="drag-handle-btn"
          aria-label={`Reorder ${track.title}`}
          onPointerDown={handlePointerDown}
          onPointerMove={(e) => onRowPointerMove(e.clientX, e.clientY)}
          onPointerUp={onRowPointerUp}
          onPointerCancel={onRowPointerUp}
        >
          ⋮⋮
        </button>

        <button
          type="button"
          className="playlist-track-main flex-1 min-w-0 flex items-center gap-2.5"
          onClick={() => onSelect(track)}
        >
          <span className="playlist-cover-circle shrink-0 w-10 h-10 aspect-square rounded-full overflow-hidden grid place-items-center bg-[#121722] text-xs font-bold text-slate-100">
            {coverSrc ? (
              <img
                src={coverSrc}
                alt={track.title}
                decoding="async"
                className="w-full h-full object-cover object-center block"
                onError={() => onCoverError(track.id)}
              />
            ) : (
              <span>{getTrackMonogram(track.title)}</span>
            )}
          </span>

          <span className="playlist-track-meta min-w-0 flex-1 grid gap-0.5 text-left">
            <span className="playlist-track-title truncate">{track.title}</span>
            <span className="playlist-track-sub truncate">
              <span>{track.artist || "Unknown Artist"}</span>
              <span>•</span>
              <span>{timeText}</span>
              {track.synced_lrc ? <span>• LRC</span> : null}
              {isPlaying ? <span>• Playing</span> : null}
            </span>
          </span>
        </button>

        <button
          ref={(el) => setTriggerRef(track.id, el)}
          type="button"
          className="overflow-trigger-btn"
          aria-label={`More actions for ${track.title}`}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          onClick={(e) => {
            e.stopPropagation();
            onToggleMenu(track.id, e.currentTarget);
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="5" r="1.25" />
            <circle cx="12" cy="12" r="1.25" />
            <circle cx="12" cy="19" r="1.25" />
          </svg>
        </button>
      </div>
    </li>
  );
});