import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface SyncedLyricLine {
  time: number;
  text: string;
}

type LyricLineState = "past" | "active" | "upcoming";

interface SyncedLyricsViewportProps {
  trackKey: string | number;
  lyrics: SyncedLyricLine[];
  activeIndex: number;
  plainLyrics: string | null;
  isModal?: boolean;
  snapToken: number;
  className?: string;
  style?: React.CSSProperties;
  formatTime: (sec: number | null | undefined) => string;
  onSeekLine: (line: SyncedLyricLine, index: number) => void;
}

function getLineState(index: number, activeIndex: number): LyricLineState {
  if (activeIndex < 0) return "upcoming";
  if (index === activeIndex) return "active";
  return index < activeIndex ? "past" : "upcoming";
}

export function SyncedLyricsViewport({
  trackKey,
  lyrics,
  activeIndex,
  plainLyrics,
  isModal = false,
  snapToken,
  className = "",
  style,
  formatTime,
  onSeekLine,
}: SyncedLyricsViewportProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const [offsetY, setOffsetY] = useState(0);
  const [instantTrack, setInstantTrack] = useState(true);
  const [manualPaused, setManualPaused] = useState(false);

  const manualOffsetRef = useRef(0);
  const manualPauseTimerRef = useRef<number | null>(null);
  const snapRafRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const lastSnapTokenRef = useRef(snapToken);
  const lastTrackKeyRef = useRef(trackKey);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  const computeCenteredOffset = useCallback((targetIdx: number): number | null => {
    const viewport = viewportRef.current;
    const lineEl = lineRefs.current[targetIdx];
    if (!viewport || !lineEl || targetIdx < 0) return null;

    const viewportCenter = viewport.clientHeight * 0.5;
    const lineCenter = lineEl.offsetTop + lineEl.offsetHeight * 0.5;
    return viewportCenter - lineCenter;
  }, []);

  const applyOffset = useCallback((nextOffset: number, instant: boolean) => {
    if (snapRafRef.current !== null) {
      cancelAnimationFrame(snapRafRef.current);
      snapRafRef.current = null;
    }

    if (instant) {
      setInstantTrack(true);
      setOffsetY(nextOffset);
      snapRafRef.current = requestAnimationFrame(() => {
        snapRafRef.current = requestAnimationFrame(() => {
          snapRafRef.current = null;
          setInstantTrack(false);
        });
      });
    } else {
      setInstantTrack(false);
      setOffsetY(nextOffset);
    }
  }, []);

  const pauseAutoCenter = useCallback(() => {
    setManualPaused(true);
    if (manualPauseTimerRef.current !== null) {
      window.clearTimeout(manualPauseTimerRef.current);
    }
    manualPauseTimerRef.current = window.setTimeout(() => {
      manualOffsetRef.current = 0;
      setManualPaused(false);
      const centered = computeCenteredOffset(activeIndexRef.current);
      if (centered !== null) {
        applyOffset(centered, false);
      }
    }, 3000);
  }, [applyOffset, computeCenteredOffset]);

  const resumeAutoCenter = useCallback(() => {
    if (manualPauseTimerRef.current !== null) {
      window.clearTimeout(manualPauseTimerRef.current);
      manualPauseTimerRef.current = null;
    }
    manualOffsetRef.current = 0;
    setManualPaused(false);
    const centered = computeCenteredOffset(activeIndexRef.current);
    if (centered !== null) {
      applyOffset(centered, false);
    }
  }, [applyOffset, computeCenteredOffset]);

  useLayoutEffect(() => {
    const trackChanged = lastTrackKeyRef.current !== trackKey;
    const seekSnapped = lastSnapTokenRef.current !== snapToken;
    lastTrackKeyRef.current = trackKey;
    lastSnapTokenRef.current = snapToken;

    if (trackChanged || seekSnapped) {
      manualOffsetRef.current = 0;
      setManualPaused(false);
      const targetIdx = activeIndex >= 0 ? activeIndex : 0;
      const centered = computeCenteredOffset(targetIdx);
      if (centered !== null) {
        applyOffset(centered, true);
      }
      return;
    }

    if (manualPaused || activeIndex < 0) return;
    const centered = computeCenteredOffset(activeIndex);
    if (centered !== null) {
      applyOffset(centered, false);
    }
  }, [activeIndex, applyOffset, computeCenteredOffset, manualPaused, snapToken, trackKey]);

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const idx = activeIndexRef.current;
      if (idx < 0) return;
      const centered = computeCenteredOffset(idx);
      if (centered === null) return;
      if (manualPaused) {
        setInstantTrack(true);
        setOffsetY(centered + manualOffsetRef.current);
      } else {
        applyOffset(centered, true);
      }
    });

    if (viewportRef.current) observer.observe(viewportRef.current);
    lineRefs.current.forEach((el) => {
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [applyOffset, computeCenteredOffset, lyrics.length, manualPaused]);

  useEffect(() => {
    return () => {
      if (manualPauseTimerRef.current !== null) {
        window.clearTimeout(manualPauseTimerRef.current);
      }
      if (snapRafRef.current !== null) {
        cancelAnimationFrame(snapRafRef.current);
      }
    };
  }, []);

  const handleWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (lyrics.length === 0) return;
      pauseAutoCenter();
      manualOffsetRef.current -= e.deltaY;
      setInstantTrack(true);
      setOffsetY((prev) => prev - e.deltaY);
    },
    [lyrics.length, pauseAutoCenter]
  );

  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (lyrics.length === 0 || e.touches.length === 0) return;
      touchStartYRef.current = e.touches[0].clientY;
      pauseAutoCenter();
    },
    [lyrics.length, pauseAutoCenter]
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartYRef.current === null || e.touches.length === 0) return;
    const currentY = e.touches[0].clientY;
    const deltaY = currentY - touchStartYRef.current;
    touchStartYRef.current = currentY;
    manualOffsetRef.current += deltaY;
    setInstantTrack(true);
    setOffsetY((prev) => prev + deltaY);
  }, []);

  if (lyrics.length === 0) {
    return (
      <div ref={viewportRef} className={`lyrics-viewport ${className}`} style={style}>
        <p
          style={{
            whiteSpace: "pre-wrap",
            color: "#8b95a7",
            lineHeight: 1.65,
            padding: isModal ? "24px 12px" : "16px 8px",
            fontSize: isModal ? "clamp(16px, 2.5vw, 20px)" : 13,
          }}
        >
          {plainLyrics || "No lyrics available for this track."}
        </p>
      </div>
    );
  }

  const effectiveActive = activeIndex >= 0 ? activeIndex : 0;

  return (
    <div
      ref={viewportRef}
      className={`lyrics-viewport${isModal ? " is-modal" : ""} ${className}`}
      style={style}
      onWheel={handleWheel}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
    >
      {manualPaused && (
        <button type="button" className="lyrics-manual-badge" onClick={resumeAutoCenter}>
          Re-center
        </button>
      )}

      <div
        ref={trackRef}
        className={`lyrics-track${instantTrack ? " is-instant" : ""}`}
        style={{ transform: `translate3d(0, ${offsetY.toFixed(2)}px, 0)` }}
      >
        {lyrics.map((line, i) => {
          const state = getLineState(i, effectiveActive);

          return (
            <button
              key={`${trackKey}-${line.time}-${i}`}
              type="button"
              ref={(el) => {
                lineRefs.current[i] = el;
              }}
              className={`lyric-line is-${state}${isModal ? " is-modal" : ""}`}
              aria-label={`Seek to ${formatTime(line.time)}: ${line.text || "Instrumental"}`}
              onClick={() => onSeekLine(line, i)}
            >
              <span className="lyric-line-text">{line.text || "♪"}</span>
              <span className="lyric-cue">{formatTime(line.time)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}