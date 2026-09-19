export default function JustPlayedStrip({ history }) {
  const recent = history.slice(-8);
  if (recent.length === 0) return null;

  return (
    <div className="just-played">
      <span className="just-played-label">Just Played</span>
      <div className="just-played-scroll">
        {recent.map((h, i) => (
          <div className="just-played-item" key={`${h.timestamp}-${i}`}>
            <span className="just-played-title">{h.title}</span>
            <span className="just-played-artist"> — {h.artist}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
