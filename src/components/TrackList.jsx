import { useEffect, useRef, useState } from 'react';
import { List } from 'react-window';
import TrackRow from './TrackRow';

// Rendering all 41k+ library tracks as plain DOM (the pre-virtualization
// version) created ~250k DOM nodes on first paint and froze the WebKit
// main thread for many seconds - indistinguishable from a genuine hang.
// react-window only mounts the rows actually in view.
const ROW_HEIGHT = 46;

function Row({ index, style, ariaAttributes, tracks, onAvoid }) {
  const t = tracks[index];
  return (
    <TrackRow
      style={style}
      ariaAttributes={ariaAttributes}
      track={t}
      onAvoid={onAvoid}
    />
  );
}

export default function TrackList({ tracks, onAvoid }) {
  const wrapRef = useRef(null);
  const [listHeight, setListHeight] = useState(ROW_HEIGHT * 6);

  // The list's flex-filled container height is almost never an exact
  // multiple of ROW_HEIGHT, and react-window's max-scroll/last-visible-row
  // math assumes whole rows - with a fractional remainder it was
  // consistently landing 2-3 rows short of the true final item even at
  // max scroll. Snapping the height fed to <List> down to a clean row
  // multiple fixes that boundary case.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const h = entries[0].contentRect.height;
      setListHeight(Math.max(ROW_HEIGHT, Math.floor(h / ROW_HEIGHT) * ROW_HEIGHT));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const genres = Array.from(
    new Set(tracks.map((t) => t.genre).filter(Boolean))
  ).slice(0, 8);

  if (tracks.length === 0) return null;

  return (
    <>
      <div ref={wrapRef} className="track-list-wrap">
        <List
          className="track-list"
          style={{ height: listHeight }}
          // Raised from 2: a fast scrollbar-thumb drag can jump scrollTop by
          // far more than a couple of rows per native scroll tick, and
          // react-window only has rows in the DOM for the current range +
          // overscan - with too little overscan, the browser's compositor
          // can paint the jumped-to scroll position before React has
          // committed real row content for it, showing a blank gap until it
          // catches up. 10 keeps the always-rendered row count small (~15
          // visible + 20 overscan, nowhere near a full list) while giving
          // fast drags more buffer to land inside.
          overscanCount={10}
          rowCount={tracks.length}
          rowHeight={ROW_HEIGHT}
          rowComponent={Row}
          rowProps={{ tracks, onAvoid }}
          rowKey={(index) => tracks[index]?.id ?? index}
        />
      </div>
      {genres.length > 0 && (
        <div className="hashtag-row">
          {genres.map((g) => (
            <span key={g}>#{g.replace(/\s+/g, '')}</span>
          ))}
        </div>
      )}
    </>
  );
}
