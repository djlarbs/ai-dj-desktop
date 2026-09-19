import { List } from 'react-window';
import TrackRow from './TrackRow';

// Rendering all 41k+ library tracks as plain DOM (the pre-virtualization
// version) created ~250k DOM nodes on first paint and froze the WebKit
// main thread for many seconds - indistinguishable from a genuine hang.
// react-window only mounts the rows actually in view.
const ROW_HEIGHT = 46;
const MAX_LIST_HEIGHT = 460;

function Row({ index, style, ariaAttributes, tracks, trending }) {
  const t = tracks[index];
  return (
    <TrackRow
      style={style}
      ariaAttributes={ariaAttributes}
      track={t}
      popularity={trending?.[t.full_name]?.popularity}
    />
  );
}

export default function TrackList({ tracks, trending }) {
  const genres = Array.from(
    new Set(tracks.map((t) => t.genre).filter(Boolean))
  ).slice(0, 8);

  if (tracks.length === 0) return null;

  const listHeight = Math.min(MAX_LIST_HEIGHT, tracks.length * ROW_HEIGHT);

  return (
    <>
      <List
        className="track-list"
        style={{ height: listHeight }}
        rowCount={tracks.length}
        rowHeight={ROW_HEIGHT}
        rowComponent={Row}
        rowProps={{ tracks, trending }}
        rowKey={(index) => tracks[index]?.id ?? index}
      />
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
