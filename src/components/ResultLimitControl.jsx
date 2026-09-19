const OPTIONS = [5, 10, 15, 20, 30, 40, 50];

export default function ResultLimitControl({ value, onChange }) {
  return (
    <div className="limit-row">
      <span className="limit-label">Show</span>
      {OPTIONS.map((n) => (
        <button
          key={n}
          className={`limit-pill${value === n ? ' active' : ''}`}
          onClick={() => onChange(n)}
        >
          {n}
        </button>
      ))}
    </div>
  );
}
