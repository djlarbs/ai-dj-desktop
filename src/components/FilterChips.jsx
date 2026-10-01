const CHIPS = [
  { id: 'harmonic', label: 'Harmonic Match' },
  { id: 'bpm', label: 'BPM Match' },
  { id: 'fresh', label: 'Fresh' },
  { id: 'curveball', label: 'Curveball' },
  { id: 'crates', label: 'Crates' },
  { id: 'random', label: 'Randomize' },
  { id: 'energy_boost', label: '+7 Energy Boost' },
];

// Single source of truth for chip id -> display label, so any UI that needs
// to show a mode's name (e.g. the results-panel header) doesn't fall back to
// rendering the raw id.
export const CHIP_LABELS = Object.fromEntries(CHIPS.map((c) => [c.id, c.label]));

export default function FilterChips({ active, onSelect, children }) {
  return (
    <div className="chip-row">
      {CHIPS.map((c) => (
        <button
          key={c.id}
          className={`chip${active === c.id ? ' active' : ''}`}
          onClick={() => onSelect(active === c.id ? null : c.id)}
        >
          {c.label}
        </button>
      ))}
      {children}
    </div>
  );
}
