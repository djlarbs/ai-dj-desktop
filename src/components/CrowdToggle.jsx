const STATES = [
  { id: 'building', label: 'Building' },
  { id: 'peak', label: 'Peak' },
  { id: 'cooling', label: 'Cooling' },
];

export default function CrowdToggle({ value, onChange }) {
  return (
    <div className="crowd-toggle" title="Biases Harmonic/BPM/Curveball suggestions toward the crowd's energy trajectory">
      {STATES.map((s) => (
        <button
          key={s.id}
          className={`crowd-toggle-btn${value === s.id ? ' active' : ''}`}
          onClick={() => onChange(s.id)}
        >
          {s.label}
        </button>
      ))}
    </div>
  );
}
