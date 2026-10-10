import { useEffect, useRef } from 'react';

const invokeCommand = async (cmd, args = {}) => {
  if (window.__TAURI__?.core?.invoke) {
    return await window.__TAURI__.core.invoke(cmd, args);
  } else if (window.__TAURI__?.tauri?.invoke) {
    return await window.__TAURI__.tauri.invoke(cmd, args);
  } else if (window.__TAURI_INVOKE__) {
    return await window.__TAURI_INVOKE__(cmd, args);
  }
  throw new Error('Tauri API not detected.');
};

// Shared by App.jsx and FloatingWidget.jsx: polls get_live_track on a ~2s
// cadence, maintains deck state, and detects per-deck track changes to mark
// each newly-played track - this used to be App.jsx-only logic (duplicated,
// incompletely, in the widget), which meant nothing ever got marked played
// while the main window was hidden behind the widget (its poll - the only
// place that called mark_played - returns early on the Rust-side
// {skipped:true} response and never touches `decks`, so the effect that
// detected changes never ran). Extracting this means both windows use the
// identical mechanism, so marking works regardless of which window happens
// to be visible.
//
// Identity comparison is keyed by `deck_number` (not array index/position) -
// the previous array-index keying got confused whenever the set of
// currently-loaded decks changed (one ejects while the other keeps playing),
// since `decks` only contains entries for populated decks and a deck
// dropping out shifts everyone after it down an array slot.
//
// Params:
//   enabled: whether the poll loop should run at all - the main window ties
//     this to its own liveSync toggle (unchanged behavior); the widget has
//     no such toggle and should just always run, since Rust's own
//     get_live_track visibility check already skips the AppleScript round
//     trip whenever this window isn't the visible one (same mechanism the
//     main window's poll already relies on while hidden behind the widget).
//   setDecks, setDeckStatus, setError: the caller's own state setters.
//   decksReadyRef: the caller's ref, set once a poll has confirmed a real
//     read (or 3 consecutive misses confirm "nothing loaded") - unchanged
//     contract, still what freshDecks()-style helpers key off of.
//   playedRef: the caller's local Set, kept in sync with the shared Rust
//     PlayedTracks store by the caller's own existing sync interval
//     (untouched by this hook). Consulted before marking a detected change
//     as a genuinely new play: if it's already here, the OTHER window must
//     have marked it while this one wasn't polling (hidden/collapsed), so
//     this just resyncs local identity tracking without a duplicate Rust
//     write or a duplicate JUST PLAYED entry.
//   markPlayed, markRecent: the caller's existing mirror-into-Rust helpers.
//   onDecksChanged(decks): called whenever the combined deck state differs
//     from the previous poll (whether or not any individual track counted
//     as "new" above) - callers use this to refresh whatever recommendation
//     view is currently active, exactly as before.
//   onNewPlay(entry): optional - called only for a genuinely new play (not
//     suppressed by the playedRef check above). App.jsx uses this to log
//     history; the widget has no history display and omits it.
//
// The poll loop's own effect only depends on `enabled` (so it isn't torn
// down and rebuilt every ~2s the way a `[decks]`-keyed effect would be) -
// everything else passed in is read through a ref that's refreshed on every
// render (below), so a poll tick always sees the latest activeChip/
// selectChip/openCrate/etc. a caller's onDecksChanged/onNewPlay closes over,
// never a stale snapshot from whenever the poll effect last (re)started.
export default function useDeckPlayedTracker({
  enabled,
  setDecks,
  setDeckStatus,
  setError,
  decksReadyRef,
  playedRef,
  markPlayed,
  markRecent,
  onDecksChanged,
  onNewPlay,
}) {
  const lastDeckIdentitiesRef = useRef({});
  const lastDeckKeyRef = useRef('');

  const latestRef = useRef(null);
  latestRef.current = { setDecks, setDeckStatus, setError, playedRef, markPlayed, markRecent, onDecksChanged, onNewPlay };

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    let timeoutId = null;
    let missCount = 0;
    decksReadyRef.current = false;

    const handleDecks = (decks) => {
      const latest = latestRef.current;
      decks.forEach((d) => {
        const deckNum = d.deck_number;
        const identity = `${d.title} - ${d.artist}`;
        if (lastDeckIdentitiesRef.current[deckNum] !== identity) {
          lastDeckIdentitiesRef.current[deckNum] = identity;
          if (!latest.playedRef.current.has(identity)) {
            latest.markRecent(identity);
            latest.markPlayed(identity);
            if (latest.onNewPlay) {
              latest.onNewPlay({ title: d.title, artist: d.artist, bpm: d.bpm, key: d.key, timestamp: Date.now() });
            }
          }
        }
      });

      const key = decks.map((d) => `${d.title} - ${d.artist}`).join('|');
      const changed = key !== lastDeckKeyRef.current;
      lastDeckKeyRef.current = key;

      latest.setDecks(decks);
      if (changed && latest.onDecksChanged) latest.onDecksChanged(decks);
    };

    const poll = async () => {
      const latest = latestRef.current;
      try {
        const res = await invokeCommand('get_live_track');
        if (cancelled) return;
        const data = JSON.parse(res);
        // Rust returns this instead of actually polling when this window
        // isn't visible - nothing to do, same as before this existed. The
        // loop keeps ticking regardless, so the moment this window becomes
        // the visible one, the very next tick (<=2s later) catches up.
        if (data.skipped) return;
        latest.setDeckStatus(data.deck_status || null);
        if (data.success && data.decks && data.decks.length > 0) {
          missCount = 0;
          decksReadyRef.current = true;
          handleDecks(data.decks);
          latest.setError(null);
        } else if (data.error) {
          latest.setError(data.error);
        } else {
          missCount += 1;
          if (missCount >= 3) {
            decksReadyRef.current = true;
            handleDecks([]);
          }
        }
      } catch (e) {
        if (!cancelled) {
          latestRef.current.setError('Permission denied reading Rekordbox session. Grant Full Disk Access in macOS Privacy Settings.');
        }
      } finally {
        if (!cancelled) timeoutId = setTimeout(poll, 2000);
      }
    };

    timeoutId = setTimeout(poll, 0);
    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
}
