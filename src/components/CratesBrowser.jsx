export default function CratesBrowser({ crates, currentFolderId, onEnterFolder, onOpenCrate }) {
  // Mirror Rekordbox's own manual/native order for this folder's contents
  // (its per-parent Seq value) rather than imposing any computed order.
  const items = crates
    .filter((c) => c.parent_id === (currentFolderId || 'root'))
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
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
