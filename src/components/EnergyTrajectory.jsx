// BPM-only: live deck detection (accessibility scrape) never carries a
// Rating/energy value, only title/artist/bpm/key, so there is no "energy"
// signal available for tracks actually played - only the library's static
// Rating field has that, and it isn't reachable from the live deck state.
const WIDTH = 130;
const HEIGHT = 26;
const PAD = 3;

export default function EnergyTrajectory({ history }) {
  const recent = history.slice(-8);
  if (recent.length < 2) return null;

  const bpms = recent.map((h) => h.bpm || 0);
  const min = Math.min(...bpms);
  const max = Math.max(...bpms);
  const range = max - min || 1;

  const points = bpms
    .map((b, i) => {
      const x = PAD + (i / (bpms.length - 1)) * (WIDTH - PAD * 2);
      const y = HEIGHT - PAD - ((b - min) / range) * (HEIGHT - PAD * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const delta = bpms[bpms.length - 1] - bpms[0];
  const trend = delta > 3 ? 'Climbing' : delta < -3 ? 'Dropping' : 'Flat';

  return (
    <div className="energy-trajectory" title="BPM trend across the last few played tracks">
      <svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
        <polyline
          points={points}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
      <span className={`energy-trajectory-label trend-${trend.toLowerCase()}`}>{trend}</span>
    </div>
  );
}
