import { camelotColor } from '../lib/camelot';

export default function TrackRow({ track, popularity, style, ariaAttributes }) {
  const color = camelotColor(track.key, track.rating).css;
  return (
    <div className="track-row" style={style} {...ariaAttributes}>
      <span className="drag-handle" title="Reorder (visual only for now)">⠿</span>
      <span className="key-stripe" style={{ background: color }} />
      <div className="track-info">
        <div className="track-title">{track.title}</div>
        <div className="track-artist">{track.artist}</div>
      </div>
      <div className="track-meta">
        {popularity != null && <span className="trending-badge" title="Spotify popularity (other DJs are playing this)">🔥{popularity}</span>}
        <span className="bpm">{track.bpm}</span>
        <span className="key-dot" style={{ background: color }} />
        {track.key}
      </div>
    </div>
  );
}
