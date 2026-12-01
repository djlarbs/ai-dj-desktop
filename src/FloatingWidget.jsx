import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import './theme.css';
import './widget.css';
import FilterChips, { CHIP_LABELS } from './components/FilterChips';
import TrackList from './components/TrackList';
import CratesBrowser from './components/CratesBrowser';
import ResultLimitControl from './components/ResultLimitControl';
import CrowdToggle from './components/CrowdToggle';
import DeckToggle from './components/DeckToggle';
import { camelotColor } from './lib/camelot';
import { sortByBpmAscending } from './lib/sortTracks';
import useDeckPlayedTracker from './lib/useDeckPlayedTracker';

// Standalone window/entry point (see main.tsx) - independent React state
// from App.jsx (own decks/activeChip/etc., own JS runtime), making its own
// calls to the same existing backend commands. The one exception is
// useDeckPlayedTracker: deck polling and played-track marking used to be
// duplicated here (incompletely - this file never actually called
// mark_played), which is what let a track play in widget mode without ever
// being excluded. Both windows now share that one piece of logic instead of
// each maintaining their own copy of it.
//
// Imports theme.css (in addition to widget.css) so the expanded panel can
// reuse FilterChips/TrackList/CratesBrowser/ResultLimitControl and the
// .chip styling byte-for-byte identical to the main app.

// Mirrors App.jsx exactly - which modes get refreshed when the playing
// track changes.
const REFRESHABLE_MODES = ['harmonic', 'bpm', 'fresh', 'curveball', 'random', 'energy_boost'];
// Fresh/Curveball/Randomize/+7 Energy Boost are all unscored, novelty-driven
// or filter-only picks - same anti-repeat treatment (recentRef) and BPM-
// ascending display. Harmonic/BPM Match (top-level or crate-scoped) keep
// their match-score order. Mirrors App.jsx exactly.
const REPEAT_SENSITIVE_MODES = ['fresh', 'curveball', 'random', 'energy_boost'];
const BPM_SORT_MODES = ['fresh', 'curveball', 'random', 'energy_boost'];
// Mirrors App.jsx exactly - which modes the crowd-read (Building/Peak/
// Cooling) toggle actually biases.
const CROWD_AWARE_MODES = ['harmonic', 'bpm', 'curveball'];
const WIDGET_LIMIT_OPTIONS = [10, 20, 30];

const COLLAPSED_SIZE = { width: 72, height: 72 };
const DEFAULT_EXPANDED_SIZE = { width: 340, height: 460 };
const RESIZE_MIN = { width: 280, height: 340 };
const RESIZE_MAX = { width: 680, height: 860 };

const invokeCommand = async (cmd, args = {}) => {
  if (window.__TAURI__?.core?.invoke) {
    return await window.__TAURI__.core.invoke(cmd, args);
  }
  throw new Error('Tauri API not detected.');
};

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export default function FloatingWidget() {
  const [expanded, setExpanded] = useState(false);
  const [panelHovered, setPanelHovered] = useState(false);
  const [decks, setDecks] = useState([]);
  const [deckStatus, setDeckStatus] = useState(null);
  const [activeChip, setActiveChip] = useState('harmonic');
  const [tracks, setTracks] = useState([]);
  const [crates, setCrates] = useState([]);
  const [currentFolderId, setCurrentFolderId] = useState(null);
  const [openCrateId, setOpenCrateId] = useState(null);
  const [openCrateName, setOpenCrateName] = useState(null);
  const [openCrateParentId, setOpenCrateParentId] = useState(null);
  // Mirrors App.jsx's openCrateTotal - the crate's true total size from
  // get_track_view's crate_total, independent of crateFilter's own limit.
  const [openCrateTotal, setOpenCrateTotal] = useState(null);
  const [crateFilter, setCrateFilter] = useState(null);
  // Synced with the main app via the shared Rust-side CrowdModeState (see
  // handleCrowdModeChange and the avoid/recent sync effect below) - matches
  // the avoid-list/recent-tracks sharing pattern instead of being its own
  // disconnected copy. Local default here only matters for the brief window
  // before the first sync poll resolves.
  const [crowdMode, setCrowdMode] = useState('peak');
  // Which deck's key the '+7 Energy Boost' tab computes its relationship
  // against - null means "not yet resolved" (see resolveEnergyBoostDeck).
  // Purely local to this window, unlike crowdMode - the deck choice doesn't
  // sync across windows.
  const [energyBoostDeck, setEnergyBoostDeck] = useState(null);
  const [resultLimit, setResultLimit] = useState(10);
  const [expandedSize, setExpandedSize] = useState(DEFAULT_EXPANDED_SIZE);
  const [trackAreaHeight, setTrackAreaHeight] = useState(160);

  const busyRef = useRef(false);
  // Remembers the most recent selectChip/openCrate call that arrived while
  // one was already in flight, so it can run automatically the moment the
  // current one finishes, instead of being silently dropped. Without this,
  // the widget's own auto-refetch-on-expand (below) can still be in flight
  // when the user immediately clicks a chip - busyRef blocks that click
  // outright, leaving the previous (possibly unsorted, match-scored) mode's
  // results on screen with no indication the click did nothing. Confirmed
  // via direct reproduction: expanding then immediately clicking "Fresh"
  // left "Harmonic Match" active with unsorted results displayed.
  const pendingRequestRef = useRef(null);
  const recentRef = useRef(new Set());
  // Tracks that have ACTUALLY played on a deck this session (added by this
  // window's own useDeckPlayedTracker call below on a confirmed deck-
  // identity change, same as App.jsx), as opposed to recentRef above which
  // also absorbs suggestion-shown entries for the repeat-sensitive modes.
  // Applies to all six recommendation modes.
  const playedRef = useRef(new Set());
  // "Avoid this track" (dismiss) list - was main-app-only. Backed by the
  // same Rust-side shared store as the main app's avoidedRef (see the sync
  // effect below and handleAvoid), so a track dismissed in either window
  // is excluded in both, for the rest of the session.
  const avoidedRef = useRef(new Set());
  // Mirrors App.jsx's decksReadyRef - only trust `decks` state as a stand-in
  // for a mode's own get_deck_state() call once this widget's own poll has
  // actually confirmed a fresh read (reset whenever collapsed/re-expanded).
  const decksReadyRef = useRef(false);
  const resizingRef = useRef(null);
  const headerRef = useRef(null);
  const nowPlayingRef = useRef(null);
  const controlsRef = useRef(null);

  const resize = (w, h) => {
    return invokeCommand('resize_widget_window', { width: w, height: h }).catch(() => null);
  };

  // Reconciles expandedSize to whatever the backend actually applied (see
  // resize_widget_window's own comment) - only relevant to the EXPANDED
  // state, so handleLeave's collapse-to-icon resize call below deliberately
  // does not go through this, or the icon's 72x72 would overwrite the
  // panel size the user actually asked for. Adopts the returned value as-is
  // even if it's smaller than RESIZE_MIN (a genuinely tiny screen) rather
  // than re-requesting a "corrected" size - fighting the clamp that way
  // would just trigger another resize call, and likely another reduction,
  // instead of settling. The functional setState form skips the update (and
  // the re-render) entirely when the applied size matches what was already
  // recorded, which is the common case for any resize that didn't need
  // clamping - so this never causes a second resize call on its own.
  const reconcileExpandedSize = (applied) => {
    if (!applied) return;
    const [width, height] = applied;
    setExpandedSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
  };

  const handleEnter = () => {
    setExpanded(true);
    resize(expandedSize.width, expandedSize.height).then(reconcileExpandedSize);
  };

  const handleLeave = () => {
    // A fast drag on the resize handle can make the browser fire a genuine
    // mouseleave on widget-root (the pointer legitimately crosses near its
    // edge mid-drag) - without this guard that collapses the whole widget
    // to the 72x72 icon size while the user is still actively resizing it,
    // which is what the reported "disappears mid-drag" bug actually was
    // (confirmed via direct reproduction: the window snapping to exactly
    // 72x72 mid-drag before recovering to the dragged-to size).
    if (resizingRef.current) return;
    setExpanded(false);
    setPanelHovered(false);
    resize(COLLAPSED_SIZE.width, COLLAPSED_SIZE.height);
  };

  // Custom resize handle for the EXPANDED panel only - unchanged from the
  // previous fix, not touched by this UI pass.
  const handleResizeMouseDown = (e) => {
    e.preventDefault();
    e.stopPropagation();
    resizingRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startWidth: expandedSize.width,
      startHeight: expandedSize.height,
    };
    window.addEventListener('mousemove', handleResizeMouseMove);
    window.addEventListener('mouseup', handleResizeMouseUp);
  };

  const handleResizeMouseMove = (e) => {
    const r = resizingRef.current;
    if (!r) return;
    const width = clamp(r.startWidth + (e.clientX - r.startX), RESIZE_MIN.width, RESIZE_MAX.width);
    const height = clamp(r.startHeight + (e.clientY - r.startY), RESIZE_MIN.height, RESIZE_MAX.height);
    setExpandedSize({ width, height });
    resize(width, height).then(reconcileExpandedSize);
  };

  const handleResizeMouseUp = () => {
    resizingRef.current = null;
    window.removeEventListener('mousemove', handleResizeMouseMove);
    window.removeEventListener('mouseup', handleResizeMouseUp);
  };

  useEffect(() => () => {
    window.removeEventListener('mousemove', handleResizeMouseMove);
    window.removeEventListener('mouseup', handleResizeMouseUp);
  }, []);

  // Explicit, React-state-driven height for the track list area instead of
  // relying solely on flex-fill of the actual native window's current
  // size - the native resize_widget_window call is async, so during a
  // resize/hover-expand the real viewport can briefly lag behind what the
  // CSS assumes, starving TrackList's own ResizeObserver of real space to
  // measure. Computing it from expandedSize (always instantly correct)
  // and the other sections' actual rendered heights keeps it reliable.
  useLayoutEffect(() => {
    if (!expanded) return;
    const used =
      (headerRef.current?.offsetHeight || 0) +
      (nowPlayingRef.current?.offsetHeight || 0) +
      (controlsRef.current?.offsetHeight || 0) +
      32; // panel vertical padding + gaps
    setTrackAreaHeight(Math.max(100, expandedSize.height - used));
  }, [expanded, expandedSize, decks, activeChip, openCrateName]);

  const buildExclude = (chipId) => {
    const set = new Set(avoidedRef.current);
    playedRef.current.forEach((n) => set.add(n));
    if (REPEAT_SENSITIVE_MODES.includes(chipId)) {
      recentRef.current.forEach((n) => set.add(n));
    }
    return Array.from(set);
  };

  // See App.jsx's freshDecks - same "only once confirmed fresh" contract.
  const freshDecks = () => (decksReadyRef.current ? decks : null);

  // See App.jsx's resolveEnergyBoostDeck - identical logic, kept local to
  // this window (the deck choice doesn't sync across windows).
  const resolveEnergyBoostDeck = () => {
    if (energyBoostDeck !== null) return energyBoostDeck;
    const hasDeck1 = decks.some((d) => d.deck_number === 1);
    const hasDeck2 = decks.some((d) => d.deck_number === 2);
    const initial = hasDeck1 && !hasDeck2 ? 1 : !hasDeck1 && hasDeck2 ? 2 : 1;
    setEnergyBoostDeck(initial);
    return initial;
  };

  // Runs whichever selectChip/openCrate call arrived most recently while
  // the previous one was still in flight, once that one finishes - see
  // pendingRequestRef above for why this exists.
  const runPendingRequest = () => {
    const pending = pendingRequestRef.current;
    if (!pending) return;
    pendingRequestRef.current = null;
    if (pending.type === 'chip') selectChip(pending.chipId, pending.energyBoostDeckOverride);
    else if (pending.type === 'crate') openCrate(pending.crate, pending.filterOverride);
  };

  const selectChip = async (chipId, energyBoostDeckOverride) => {
    if (!chipId) return;
    if (busyRef.current) {
      pendingRequestRef.current = { type: 'chip', chipId, energyBoostDeckOverride };
      return;
    }
    setActiveChip(chipId);
    setOpenCrateId(null);
    setOpenCrateName(null);
    setOpenCrateParentId(null);
    setOpenCrateTotal(null);
    setCrateFilter(null);
    setCurrentFolderId(null);
    busyRef.current = true;
    try {
      const args = { mode: chipId, crateId: null, limit: resultLimit, exclude: buildExclude(chipId), decks: freshDecks() };
      if (CROWD_AWARE_MODES.includes(chipId)) {
        args.crowdMode = crowdMode;
      }
      if (chipId === 'energy_boost') {
        args.targetDeck = energyBoostDeckOverride ?? resolveEnergyBoostDeck();
      }
      const res = await invokeCommand('get_track_view', args);
      const data = JSON.parse(res);
      if (chipId === 'crates') {
        setCrates(data.crates || []);
      } else {
        const tracks = data.tracks || [];
        setTracks(BPM_SORT_MODES.includes(chipId) ? sortByBpmAscending(tracks) : tracks);
        if (REPEAT_SENSITIVE_MODES.includes(chipId)) {
          tracks.forEach((t) => t.full_name && markRecent(t.full_name));
        }
      }
    } catch {
      // widget stays quiet on errors - main window already surfaces them
    } finally {
      busyRef.current = false;
      runPendingRequest();
    }
  };

  const openCrate = async (crate, filterOverride) => {
    if (busyRef.current) {
      pendingRequestRef.current = { type: 'crate', crate, filterOverride };
      return;
    }
    const filter = filterOverride !== undefined ? filterOverride : crateFilter;
    const parentId = crate.parent_id !== undefined ? crate.parent_id : openCrateParentId;
    busyRef.current = true;
    try {
      const args = {
        mode: 'crates', crateId: crate.id, limit: resultLimit, exclude: Array.from(avoidedRef.current), crateFilter: filter,
        decks: freshDecks(),
      };
      if (CROWD_AWARE_MODES.includes(filter)) {
        args.crowdMode = crowdMode;
      }
      const res = await invokeCommand('get_track_view', args);
      const data = JSON.parse(res);
      const tracks = data.tracks || [];
      // Plain crate browsing (no filter, or 'all') is unscored, same as
      // Fresh/Curveball/Randomize - sort it BPM-ascending too. A crate's
      // Harmonic/BPM filter is scored just like the top-level chips, so it
      // keeps match-score order.
      const isScoredCrateFilter = filter === 'harmonic' || filter === 'bpm';
      setTracks(isScoredCrateFilter ? tracks : sortByBpmAscending(tracks));
      setOpenCrateId(crate.id);
      setOpenCrateName(crate.name);
      setOpenCrateParentId(parentId);
      setOpenCrateTotal(typeof data.crate_total === 'number' ? data.crate_total : null);
      setCrateFilter(filter);
    } catch {
      // ignore
    } finally {
      busyRef.current = false;
      runPendingRequest();
    }
  };

  // Mirrors App.jsx's backFromCrate: path-aware - returns to the crate's
  // parent folder rather than always jumping to the Crates root.
  const backFromCrate = () => {
    setOpenCrateName(null);
    setOpenCrateId(null);
    setOpenCrateTotal(null);
    setCrateFilter(null);
    setCurrentFolderId(openCrateParentId === 'root' ? null : openCrateParentId);
    setOpenCrateParentId(null);
  };

  // Live deck polling and per-deck played-track marking now live in
  // useDeckPlayedTracker (see handleDecksChanged below and the hook call
  // further down, after markRecent/markPlayed are defined - it references
  // them by name) - unlike before, this runs whenever the widget window is
  // visible, collapsed or expanded,
  // not just while the panel is hover-expanded. Rust's own get_live_track
  // visibility check already skips the AppleScript round trip whenever this
  // window isn't the visible one, so there's no extra per-cycle cost while
  // hidden behind the main window - same mechanism the main window's own
  // poll already relies on in reverse.
  //
  // Refetching the active mode's results on expand is a separate, narrower
  // concern (results can be stale from sitting collapsed) - kept as its own
  // effect so it isn't tangled up with the always-on poll above.
  useEffect(() => {
    if (!expanded) return;
    if (activeChip && !openCrateName) selectChip(activeChip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded]);

  // Mirrors App.jsx's handleDecksChanged: refresh whichever recommendation
  // mode is active whenever the playing track actually changes. Satisfies
  // "refresh the active mode when a track is newly marked while expanded" -
  // while collapsed there's no visible list to refresh, so this is a no-op
  // beyond keeping `decks`/playedRef correct for whenever the panel is next
  // expanded.
  const handleDecksChanged = () => {
    // Gated on `expanded` - nothing is visible while collapsed, so there's
    // no list to refresh yet; the effect above already refetches once on
    // the next expand, using decks/playedRef this hook kept current the
    // whole time it was collapsed.
    if (!expanded) return;
    if (activeChip && REFRESHABLE_MODES.includes(activeChip)) {
      selectChip(activeChip);
    } else if (activeChip === 'crates' && openCrateId && REFRESHABLE_MODES.includes(crateFilter)) {
      openCrate({ id: openCrateId, name: openCrateName });
    }
  };

  // Pull in whatever's been avoided or marked recent from the OTHER window
  // (main app) into this window's local avoidedRef/recentRef caches. Only
  // needs to run while expanded (unlike the deck poll above, which now runs
  // regardless) - nothing is shown (or avoid-able) while collapsed, and
  // useDeckPlayedTracker's own "already in playedRef" check only matters at
  // the moment this window resumes being the visible one, by which point
  // this sync has long since caught up from whatever ran right before.
  // The shared sources of truth are
  // the Rust-side AvoidedTracks/RecentTracks state (see handleAvoid/
  // markRecent below); this just keeps this window's copies fresh. Also
  // polls crowd-mode the same way (CrowdModeState, a single scalar instead
  // of a growing set - see handleCrowdModeChange) so switching it in either
  // window shows up in the other, instead of two disconnected copies.
  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    const sync = async () => {
      try {
        const [avoided, recent, played, remoteCrowdMode] = await Promise.all([
          invokeCommand('get_avoided_tracks'),
          invokeCommand('get_recent_tracks'),
          invokeCommand('get_played_tracks'),
          invokeCommand('get_crowd_mode'),
        ]);
        if (cancelled) return;
        (avoided || []).forEach((name) => avoidedRef.current.add(name));
        (recent || []).forEach((name) => recentRef.current.add(name));
        (played || []).forEach((name) => playedRef.current.add(name));
        if (remoteCrowdMode) {
          setCrowdMode((current) => (remoteCrowdMode !== current ? remoteCrowdMode : current));
        }
      } catch {
        // ignore - this window's own avoid/recent tracking still works locally either way
      }
    };
    sync();
    const interval = setInterval(sync, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [expanded]);

  const handleAvoid = (track) => {
    if (!track.full_name) return;
    avoidedRef.current.add(track.full_name);
    setTracks((prev) => prev.filter((t) => t.full_name !== track.full_name));
    invokeCommand('avoid_track', { fullName: track.full_name }).catch(() => {});
  };

  // Mirrors handleAvoid's pattern for the anti-repeat list.
  const markRecent = (fullName) => {
    recentRef.current.add(fullName);
    invokeCommand('mark_recent', { fullName }).catch(() => {});
  };

  // Same mirror-into-shared-store pattern as markRecent above, but for the
  // "actually played" set - only ever called from useDeckPlayedTracker
  // below, never from a mode just displaying a suggestion. Mirrors
  // App.jsx's identical helper.
  const markPlayed = (fullName) => {
    playedRef.current.add(fullName);
    invokeCommand('mark_played', { fullName }).catch(() => {});
  };

  // markRecent/markPlayed must be declared above this call - they're
  // referenced by name in the object below, and as const declarations
  // they're only accessible after their own declaration runs (temporal
  // dead zone). Calling this earlier in the file crashed the widget's
  // render on every mount with "Cannot access 'markPlayed' before
  // initialization" - confirmed via direct reproduction of the same
  // reference shape in isolation - which is why the widget window existed
  // (Rust-side collapse_to_widget worked fine) but painted nothing at all
  // (transparent window, uncaught render error, nothing ever committed).
  useDeckPlayedTracker({
    enabled: true,
    setDecks,
    setDeckStatus,
    setError: () => {}, // widget stays quiet on errors - main window already surfaces them
    decksReadyRef,
    playedRef,
    markPlayed,
    markRecent,
    onDecksChanged: handleDecksChanged,
    // The widget still has no JUST PLAYED display of its own, but a play
    // detected while it's the visible window must still reach the shared
    // history store (same mirror-push App.jsx's handleNewPlay does) so the
    // main window picks it up - on its next 2s sync pull if still hidden,
    // or immediately on restore.
    onNewPlay: (entry) => {
      invokeCommand('push_history_entry', { entry }).catch(() => {});
    },
  });

  // Same mirror-into-shared-store pattern as handleAvoid/markRecent above.
  const handleCrowdModeChange = (mode) => {
    setCrowdMode(mode);
    invokeCommand('set_crowd_mode', { mode }).catch(() => {});
  };

  // See App.jsx's identical handler - purely local (doesn't sync across
  // windows), and passes the new deck explicitly rather than relying on
  // selectChip's own resolveEnergyBoostDeck(), which would still read the
  // stale pre-update state within this same synchronous call.
  const handleEnergyBoostDeckChange = (deckNumber) => {
    setEnergyBoostDeck(deckNumber);
    if (activeChip === 'energy_boost') {
      selectChip('energy_boost', deckNumber);
    }
  };

  // Re-fetch when the display-count control changes.
  useEffect(() => {
    if (!expanded) return;
    if (openCrateId) {
      openCrate({ id: openCrateId, name: openCrateName });
    } else if (activeChip && activeChip !== 'crates') {
      selectChip(activeChip);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultLimit]);

  // Re-run the current view whenever the crowd-read bias changes - mirrors
  // App.jsx's identical effect.
  useEffect(() => {
    if (!expanded) return;
    if (activeChip && CROWD_AWARE_MODES.includes(activeChip)) {
      selectChip(activeChip);
    } else if (activeChip === 'crates' && openCrateId && CROWD_AWARE_MODES.includes(crateFilter)) {
      openCrate({ id: openCrateId, name: openCrateName });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crowdMode]);

  const handleRestore = () => {
    invokeCommand('restore_main_window').catch(() => {});
  };

  const showCratesBrowser = activeChip === 'crates' && !openCrateName;
  const backFromCrateLabel =
    openCrateParentId && openCrateParentId !== 'root'
      ? crates.find((c) => c.id === openCrateParentId)?.name || 'Crates'
      : 'Crates';
  const sizeScale = clamp(
    Math.min(expandedSize.width / DEFAULT_EXPANDED_SIZE.width, expandedSize.height / DEFAULT_EXPANDED_SIZE.height),
    1,
    1.8
  );
  const panelGap = Math.round(10 * sizeScale);
  const panelPadV = Math.round(16 * sizeScale);
  const panelPadH = Math.round(14 * sizeScale);
  // The floating icon (72px, fixed size) overlaps the panel's top-left
  // corner. Only the header and now-playing rows sit within that height
  // and need extra left clearance to avoid rendering under it; controls
  // and the track area are well below the icon and use panelPadH on both
  // sides so left/right spacing stays symmetric there.
  const headerIconClearance = Math.max(0, 90 - panelPadH);

  return (
    <div
      className={`widget-root${expanded ? ' expanded' : ''}`}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      <div className="widget-icon" data-tauri-drag-region="deep">
        <img src="/app-icon.png" alt="SmartSet DJ" className="widget-icon-img" draggable={false} />
      </div>

      {expanded && (
        <div
          className="widget-panel"
          style={{
            width: expandedSize.width,
            height: expandedSize.height,
            backgroundColor: panelHovered ? 'rgba(10, 10, 10, 0.5)' : 'rgba(10, 10, 10, 0.72)',
            gap: panelGap,
            padding: `${panelPadV}px ${panelPadH}px ${Math.round(10 * sizeScale)}px ${panelPadH}px`,
          }}
          onMouseEnter={() => setPanelHovered(true)}
          onMouseLeave={() => setPanelHovered(false)}
        >
          <div className="widget-panel-header" ref={headerRef} style={{ paddingLeft: headerIconClearance }}>
            <span className="widget-panel-header-spacer" />
            <div className="widget-panel-title-group">
              <img src="/app-icon.png" alt="SmartSet DJ" className="widget-panel-logo-img" />
              <span className="widget-panel-title">SmartSet DJ</span>
            </div>
            <div className="widget-panel-header-right">
              <button className="widget-restore-btn" onClick={handleRestore} title="Open full window">
                ⤢
              </button>
            </div>
          </div>

          <div className="widget-now-playing" ref={nowPlayingRef} style={{ paddingLeft: headerIconClearance }}>
            {decks.length === 0 && (
              <div className="now-playing-empty">
                {deckStatus === 'NOT_RUNNING' ? 'Rekordbox is not running' : 'No track detected'}
              </div>
            )}
            {decks.map((d, i) => {
              const color = camelotColor(d.key, d.rating).css;
              return (
                <div className="widget-deck-row" key={i}>
                  <span className="key-dot" style={{ background: color }} />
                  <div className="widget-deck-info">
                    <div className="now-playing-track-title">{d.title}</div>
                    <div className="now-playing-track-artist">{d.artist}</div>
                  </div>
                  <div className="now-playing-track-meta">
                    <span className="bpm">{d.bpm} BPM</span> {d.key}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="widget-controls" ref={controlsRef}>
            <FilterChips active={activeChip} onSelect={selectChip} />
            {/* Unfiltered crate browsing shows the playlist's full, literal
                contents (matching Rekordbox exactly) - the result-count
                limit only applies to curated/ranked views, so it's hidden
                here. A crate's own Harmonic/BPM filter is still a ranked
                subset, so it keeps the control like the top-level chips do. */}
            {!showCratesBrowser && !(openCrateName && !crateFilter) && (
              <ResultLimitControl value={resultLimit} onChange={setResultLimit} options={WIDGET_LIMIT_OPTIONS} />
            )}
            {/* Mirrors App.jsx: deck selector replaces Crowd-Read only while
                +7 Energy Boost is active. */}
            {activeChip === 'energy_boost' ? (
              <DeckToggle value={energyBoostDeck ?? 1} onChange={handleEnergyBoostDeckChange} />
            ) : (
              <CrowdToggle value={crowdMode} onChange={handleCrowdModeChange} />
            )}
          </div>

          <div className="widget-track-area" style={{ height: trackAreaHeight }}>
            {/* Mirrors App.jsx's track-panel-header: same label (crate name
                + true total, or the active mode's label + result count) -
                the widget never had this at all before, just the bare
                Back-link/filter-row/list. flex:0 0 auto below means it
                takes its own height and TrackList's flex:1 1 auto wrapper
                (already measured via ResizeObserver) simply gets whatever's
                left, no extra layout math needed. */}
            <div className="widget-track-area-header">
              {openCrateName
                ? openCrateTotal !== null ? `${openCrateName} (${openCrateTotal})` : openCrateName
                : activeChip
                  ? `${CHIP_LABELS[activeChip] ?? activeChip} (${tracks.length})`
                  : ''}
            </div>
            {showCratesBrowser && (
              <CratesBrowser
                crates={crates}
                currentFolderId={currentFolderId}
                onEnterFolder={setCurrentFolderId}
                onOpenCrate={(crate) => openCrate(crate, null)}
              />
            )}
            {!showCratesBrowser && (
              <>
                {openCrateName && (
                  <div className="crate-back" onClick={backFromCrate}>
                    &larr; Back to {backFromCrateLabel}
                  </div>
                )}
                {openCrateName && (
                  <div className="crate-filter-row">
                    {[
                      { id: null, label: 'All' },
                      { id: 'harmonic', label: 'Harmonic Match' },
                      { id: 'bpm', label: 'BPM Match' },
                    ].map((f) => (
                      <button
                        key={f.label}
                        className={`chip${crateFilter === f.id ? ' active' : ''}`}
                        onClick={() => openCrate({ id: openCrateId, name: openCrateName }, f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                )}
                <TrackList
                  tracks={tracks}
                  onAvoid={activeChip && activeChip !== 'crates' ? handleAvoid : undefined}
                />
                {tracks.length === 0 && (
                  <div className="now-playing-empty widget-track-empty">
                    {activeChip === 'curveball' && decks.length === 0
                      ? 'Curveball needs a track playing to find a wildcard match'
                      : activeChip === 'energy_boost' && !decks.some((d) => d.deck_number === (energyBoostDeck ?? 1))
                      ? `+7 Energy Boost needs a track loaded on Deck ${energyBoostDeck ?? 1}`
                      : openCrateName ? 'This crate is empty' : 'No suggestions yet'}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="widget-resize-handle" onMouseDown={handleResizeMouseDown} title="Drag to resize" />
        </div>
      )}
    </div>
  );
}
