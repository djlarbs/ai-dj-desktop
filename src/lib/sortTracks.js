// Shared by App.jsx and FloatingWidget.jsx so the two windows apply the
// exact same tie-breaking/missing-BPM handling rather than each rolling
// their own comparator.
export function sortByBpmAscending(tracks) {
  return [...tracks].sort((a, b) => {
    const bpmA = typeof a.bpm === 'number' && a.bpm > 0 ? a.bpm : Infinity;
    const bpmB = typeof b.bpm === 'number' && b.bpm > 0 ? b.bpm : Infinity;
    return bpmA - bpmB;
  });
}
