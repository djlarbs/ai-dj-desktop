export default function CratesBrowser({ crates, currentFolderId, onEnterFolder, onOpenCrate }) {
  const items = crates.filter((c) => c.parent_id === (currentFolderId || 'root'));
  const atRoot = !currentFolderId;

  return (
    <ul className="crates-list">
      {!atRoot && (
        <li className="crate-back" onClick={() => onEnterFolder(null)}>
          &larr; Back to Crates
        </li>
      )}
      {items.map((c) => (
        <li
          key={c.id}
          className={`crate-row${c.is_folder ? ' is-folder' : ''}`}
          onClick={() => (c.is_folder ? onEnterFolder(c.id) : onOpenCrate(c))}
        >
          {c.is_folder ? '📁' : '🎵'} {c.name}
        </li>
      ))}
      {items.length === 0 && (
        <li className="crate-row is-folder">Empty</li>
      )}
    </ul>
  );
}
