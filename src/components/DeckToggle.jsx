const DECKS = [
  { id: 1, label: 'Deck 1' },
  { id: 2, label: 'Deck 2' },
];

// Shown in place of CrowdToggle only while the +7 Energy Boost tab is
// active (see App.jsx/FloatingWidget.jsx) - reuses the same .crowd-toggle/
// .crowd-toggle-btn classes so it's visually identical (same pill shape,
// same position in the controls row), just with different buttons/values.
export default function DeckToggle({ value, onChange }) {
  return (
    <div className="crowd-toggle" title="Choose which deck's key the +7 Energy Boost relationship is computed against">
      {DECKS.map((d) => (
        <button
          key={d.id}
          className={`crowd-toggle-btn${value === d.id ? ' active' : ''}`}
          onClick={() => onChange(d.id)}
        >
          {d.label}
        </button>
      ))}
    </div>
  );
}
