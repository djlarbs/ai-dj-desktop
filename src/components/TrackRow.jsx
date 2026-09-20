import { camelotColor } from '../lib/camelot';

export default function TrackRow({ track, popularity, style, ariaAttributes, onAvoid }) {
  const color = camelotColor(track.key, track.rating).css;
  return (
    <div className="track-row" style={style} {...ariaAttributes}>
      <span className="drag-handle" title="Reorder (visual only for now)">⠿</span>
      <span className="key-stripe" style={{ background: color }} />
      <div className="track-info">
        <div className="track-title">{track.title}</div>
        <div className="track-artist">{track.artist}</div>
      </div>
      {track.transition_hint && (
        <span className={`transition-hint hint-${track.transition_hint.replace(/\s+/g, '-').toLowerCase()}`}>
          {track.transition_hint}
        </span>
      )}
      <div className="track-meta">
        {popularity != null && <span className="trending-badge" title="Spotify popularity (other DJs are playing this)">🔥{popularity}</span>}
        <div className="track-key-col">
          <span className="bpm">{track.bpm}</span>
          <span className="key-dot" style={{ background: color }} />
          <span className="key-label">{track.key}</span>
        </div>
      </div>
      {onAvoid && (
        <button
          className="avoid-btn"
          title="Avoid this track for the rest of the session"
          onClick={() => onAvoid(track)}
        >
          ✕
        </button>
      )}
    </div>
  );
}
