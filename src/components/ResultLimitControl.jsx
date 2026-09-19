const DEFAULT_OPTIONS = [5, 10, 15, 20, 30, 40, 50];

export default function ResultLimitControl({ value, onChange, options = DEFAULT_OPTIONS }) {
  return (
    <div className="limit-row">
      <span className="limit-label">Show</span>
      {options.map((n) => (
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
