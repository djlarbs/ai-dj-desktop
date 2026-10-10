import React, { useState, useEffect, useRef } from 'react';
import './theme.css';
import FilterChips, { CHIP_LABELS } from './components/FilterChips';
import TrackList from './components/TrackList';
import CratesBrowser from './components/CratesBrowser';
import ResultLimitControl from './components/ResultLimitControl';
import JustPlayedStrip from './components/JustPlayedStrip';
import EnergyTrajectory from './components/EnergyTrajectory';
import CrowdToggle from './components/CrowdToggle';
import DeckToggle from './components/DeckToggle';
import { camelotColor } from './lib/camelot';
import { sortByBpmAscending } from './lib/sortTracks';

const REFRESHABLE_MODES = ['harmonic', 'bpm', 'fresh', 'curveball', 'random', 'energy_boost'];
// Fresh/Curveball/Randomize/+7 Energy Boost are all unscored, novelty-driven
// or filter-only picks - same anti-repeat treatment (recentRef) and BPM-
// ascending display. Harmonic/BPM Match (top-level or crate-scoped) keep
// their match-score order.
const REPEAT_SENSITIVE_MODES = ['fresh', 'curveball', 'random', 'energy_boost'];
const CROWD_AWARE_MODES = ['harmonic', 'bpm', 'curveball'];
const BPM_SORT_MODES = ['fresh', 'curveball', 'random', 'energy_boost'];
const MAX_HISTORY = 100;

const invokeCommand = async (cmd, args = {}) => {
  if (window.__TAURI__?.core?.invoke) {
    return await window.__TAURI__.core.invoke(cmd, args);
  } else if (window.__TAURI__?.tauri?.invoke) {
    return await window.__TAURI__.tauri.invoke(cmd, args);
  } else if (window.__TAURI_INVOKE__) {
    return await window.__TAURI_INVOKE__(cmd, args);
  }
  throw new Error("Tauri API not detected.");
};

export default function App() {
  const [tracks, setTracks] = useState([]);
  const [error, setError] = useState(null);
  const [liveSync, setLiveSync] = useState(false);
  const [decks, setDecks] = useState([]);
  const [deckStatus, setDeckStatus] = useState(null);

  // --- item 3: filter-chip view state (layered on top, doesn't touch fetchTracks/live poll below) ---
  const [activeChip, setActiveChip] = useState(null);
  const [viewTracks, setViewTracks] = useState([]);
  const [viewLoading, setViewLoading] = useState(false);
  const [crates, setCrates] = useState([]);
  const [currentFolderId, setCurrentFolderId] = useState(null);
  const [openCrateName, setOpenCrateName] = useState(null);
  const [openCrateId, setOpenCrateId] = useState(null);
  const [openCrateParentId, setOpenCrateParentId] = useState(null);
  const [resultLimit, setResultLimit] = useState(20);
  const [history, setHistory] = useState([]);
  const [crowdMode, setCrowdMode] = useState('peak');
  const [crateFilter, setCrateFilter] = useState(null);
  // Which deck's key the '+7 Energy Boost' tab computes its relationship
  // against - null means "not yet resolved", so resolveEnergyBoostDeck
  // below can tell the difference between "never opened this tab" (pick a
  // default) and "user is on Deck 2" (keep it, even if decks change later).
  const [energyBoostDeck, setEnergyBoostDeck] = useState(null);

  // Guards against overlapping python subprocess calls: rapid clicks (chips,
  // sync button, crates) with no guard were spawning multiple concurrent
  // full-library DB scans, pegging CPU and racing on the same cache files.
  const busyRef = useRef(false);

  // Session-level "already suggested/played" tracker for the variety modes
  // (fresh/curveball/random) so they don't keep resurfacing the same picks,
  // and the last-seen deck fingerprint used to detect a track change.
  const recentRef = useRef(new Set());
  const lastDeckKeyRef = useRef('');

  // Tracks that have ACTUALLY played on a deck this session (only added
  // below on a confirmed deck-identity change), as opposed to recentRef
  // above which also absorbs tracks merely displayed as a Fresh/Curveball/
  // Randomize suggestion. Applies to all five recommendation modes so none
  // of them ever resurface something already played - Crates is unaffected
  // since it builds its own exclude list straight from avoidedRef.
  const playedRef = useRef(new Set());

  // Explicit per-track "never show me this again this session" list (the
  // avoid/dismiss button), separate from recentRef's automatic anti-repeat:
  // avoidedRef applies to every mode including harmonic/bpm, recentRef only
  // to the variety modes above.
  const avoidedRef = useRef(new Set());
  const lastDeckIdentitiesRef = useRef([]);

  // True once this liveSync session's poll has confirmed at least one fresh
  // deck read - only then is `decks` state trusted as a stand-in for a
  // mode's own get_deck_state() call (see decks arg in fetchView/openCrate
  // below). Reset on every liveSync toggle-off so a brand new session can't
  // reuse a stale confirmation from before.
  const decksReadyRef = useRef(false);

  const buildExclude = (chipId) => {
    const set = new Set(avoidedRef.current);
    playedRef.current.forEach((n) => set.add(n));
    if (REPEAT_SENSITIVE_MODES.includes(chipId)) {
      recentRef.current.forEach((n) => set.add(n));
    }
    return Array.from(set);
  };

  // The live poll's own already-fetched deck state, only handed to a mode's
  // backend call once decksReadyRef confirms it reflects an actual read this
  // session (not the initial empty [] before the first poll resolves) - lets
  // that mode skip its own get_deck_state() AppleScript round-trip. null
  // (not an empty array) is the "not confirmed yet, do your own fresh
  // lookup" signal the Python side checks for.
  const freshDecks = () => (liveSync && decksReadyRef.current ? decks : null);

  // Resolves (and, the first time, persists) which deck the +7 Energy Boost
  // tab targets: whichever deck currently has a track loaded if only one
  // does, Deck 1 if both or neither do - then sticks with that choice via
  // energyBoostDeck state until the user explicitly switches, rather than
  // silently re-deriving (and potentially flipping) the target every time
  // `decks` changes while the tab is open. Only ever called from selectChip
  // below, and only when energyBoostDeck is still null (never opened this
  // tab yet this session) - an explicit deck switch goes straight to
  // selectChip with an override instead (see handleEnergyBoostDeckChange).
  const resolveEnergyBoostDeck = () => {
    if (energyBoostDeck !== null) return energyBoostDeck;
    const hasDeck1 = decks.some((d) => d.deck_number === 1);
    const hasDeck2 = decks.some((d) => d.deck_number === 2);
    const initial = hasDeck1 && !hasDeck2 ? 1 : !hasDeck1 && hasDeck2 ? 2 : 1;
    setEnergyBoostDeck(initial);
    return initial;
  };

  const fetchTracks = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    // Shares the same "Loading..." message as a mode-switch fetch (below) -
    // this call can take several seconds on a cold cache (launch, or a "Sync
    // Rekordbox Library" click), and without this the empty `tracks` state
    // rendered "No tracks found" for the whole wait, looking like a failure
    // instead of a load in progress.
    setViewLoading(true);
    try {
      const res = await invokeCommand('get_rekordbox_tracks');
      const data = JSON.parse(res);
      if (data.success) {
        setTracks(data.tracks);
        setError(null);
      } else {
        setError(data.error);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      busyRef.current = false;
      setViewLoading(false);
    }
  };

  useEffect(() => {
    fetchTracks();
  }, []);

  useEffect(() => {
    if (!liveSync) return;

    let cancelled = false;
    let timeoutId = null;
    let missCount = 0;
    decksReadyRef.current = false;

    const poll = async () => {
      try {
        const res = await invokeCommand('get_live_track');
        if (cancelled) return;
        const data = JSON.parse(res);
        // The Rust side returns this instead of actually polling when this
        // window is hidden (e.g. collapsed behind the widget) - nothing to
        // do here; leave decks/missCount exactly as they were so the last
        // known state is what reappears the moment the window is shown
        // again, and the very next real tick (<=2s later) refreshes it.
        if (data.skipped) return;
        setDeckStatus(data.deck_status || null);
        if (data.success && data.decks && data.decks.length > 0) {
          missCount = 0;
          decksReadyRef.current = true;
          setDecks(data.decks);
          setError(null);
        } else if (data.error) {
          // Inconclusive (e.g. a real AppleScript failure) - don't let a
          // mode silently reuse stale/wrong deck state off the back of this.
          setError(data.error);
        } else {
          // success but no deck detected (e.g. transient AppleScript miss) -
          // don't leave stale tracks on screen indefinitely
          missCount += 1;
          if (missCount >= 3) {
            // 3 consecutive misses is treated as a confirmed "nothing
            // loaded" rather than a transient blip - safe to trust as a
            // mode's own deck state too, same as an actual read above.
            decksReadyRef.current = true;
            setDecks([]);
          }
        }
      } catch (e) {
        if (!cancelled) {
          setError("Permission denied reading Rekordbox session. Grant Full Disk Access in macOS Privacy Settings.");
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
  }, [liveSync]);

  // Pull in whatever's been avoided or marked recent from the OTHER window
  // (main app or widget) into this window's local avoidedRef/recentRef
  // caches. Runs independently of liveSync - neither has anything to do
  // with live deck polling. The shared sources of truth are the Rust-side
  // AvoidedTracks/RecentTracks state (see handleAvoid/markRecent); this
  // just keeps this window's copies fresh, one shared interval for both.
  // Also polls crowd-mode the same way (CrowdModeState, a single scalar
  // instead of a growing set - see handleCrowdModeChange) so switching it
  // in one window shows up in the other within one interval, instead of
  // each window keeping its own disconnected copy.
  useEffect(() => {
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
        // Functional form so this doesn't compare against a stale
        // mount-time closure value once the user (or the other window)
        // has changed it since this effect was set up.
        if (remoteCrowdMode) {
          setCrowdMode((current) => (remoteCrowdMode !== current ? remoteCrowdMode : current));
        }
      } catch {
        // ignore - this window's own avoid/recent tracking still works locally either way
      }
    };
    sync();
    const intervalId = setInterval(sync, 2000);
    return () => {
      cancelled = true;
      clearInterval(intervalId);
    };
  }, []);

  // --- item 3 handlers (new, additive) ---
  const selectChip = async (chipId, energyBoostDeckOverride) => {
    if (busyRef.current) return;
    setActiveChip(chipId);
    setOpenCrateName(null);
    setOpenCrateId(null);
    setOpenCrateParentId(null);
    setCrateFilter(null);
    setCurrentFolderId(null);
    if (!chipId) {
      setViewTracks([]);
      return;
    }
    busyRef.current = true;
    setViewLoading(true);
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
        // Folder browsing has no track view of its own - clear whatever the
        // previously-active chip left behind so the header count (which
        // reads visibleTracks.length) doesn't show a stale, unrelated number.
        setViewTracks([]);
      } else {
        const tracks = data.tracks || [];
        setViewTracks(BPM_SORT_MODES.includes(chipId) ? sortByBpmAscending(tracks) : tracks);
        if (REPEAT_SENSITIVE_MODES.includes(chipId)) {
          tracks.forEach((t) => t.full_name && markRecent(t.full_name));
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setViewLoading(false);
      busyRef.current = false;
    }
  };

  const openCrate = async (crate, filterOverride) => {
    if (busyRef.current) return;
    const filter = filterOverride !== undefined ? filterOverride : crateFilter;
    // Refresh calls (limit/crowd-mode change, filter toggle) pass a minimal
    // {id, name} without parent_id - preserve whatever's already known in
    // that case rather than clobbering it with undefined.
    const parentId = crate.parent_id !== undefined ? crate.parent_id : openCrateParentId;
    busyRef.current = true;
    setViewLoading(true);
    try {
      const args = {
        mode: 'crates', crateId: crate.id, limit: resultLimit,
        exclude: Array.from(avoidedRef.current), crateFilter: filter,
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
      setViewTracks(isScoredCrateFilter ? tracks : sortByBpmAscending(tracks));
      setOpenCrateName(crate.name);
      setOpenCrateId(crate.id);
      setOpenCrateParentId(parentId);
      setCrateFilter(filter);
    } catch (e) {
      setError(String(e));
    } finally {
      setViewLoading(false);
      busyRef.current = false;
    }
  };

  // Back button one level up from an open playlist's track view: return to
  // the folder it was opened from (or the top-level Crates list if it was
  // opened from root), preserving the actual navigation path rather than
  // always jumping to the top.
  const backFromCrate = () => {
    setOpenCrateName(null);
    setOpenCrateId(null);
    setCrateFilter(null);
    setCurrentFolderId(openCrateParentId === 'root' ? null : openCrateParentId);
    setOpenCrateParentId(null);
    // Same staleness issue as selectChip's 'crates' branch above - leaving
    // the just-closed crate's tracks in place would misreport the count for
    // whatever folder we land back on.
    setViewTracks([]);
  };

  // Item 4: dismiss a suggestion immediately from the visible list and
  // make sure it never resurfaces in any mode for the rest of the session.
  const handleAvoid = (track) => {
    if (!track.full_name) return;
    avoidedRef.current.add(track.full_name);
    setViewTracks((prev) => prev.filter((t) => t.full_name !== track.full_name));
    // Mirrors into the shared Rust-side store (the only thing that's
    // actually visible from the widget's own separate JS runtime) so a
    // track avoided here also gets excluded there, and vice versa.
    invokeCommand('avoid_track', { fullName: track.full_name }).catch(() => {});
  };

  // Adds to the local anti-repeat cache and mirrors into the shared
  // Rust-side store, same pattern as handleAvoid above - a track marked
  // recent (suggested or actually played) in either window is excluded
  // from Fresh/Curveball/Randomize in both.
  const markRecent = (fullName) => {
    recentRef.current.add(fullName);
    invokeCommand('mark_recent', { fullName }).catch(() => {});
  };

  // Same mirror-into-shared-store pattern as markRecent above, but for the
  // "actually played" set - only ever called from the deck-change effect
  // below, never from a mode just displaying a suggestion.
  const markPlayed = (fullName) => {
    playedRef.current.add(fullName);
    invokeCommand('mark_played', { fullName }).catch(() => {});
  };

  // Same mirror-into-shared-store pattern as handleAvoid/markRecent above -
  // updates this window's own display immediately, and pushes the change to
  // the shared Rust-side CrowdModeState so the other window's next sync
  // poll (within 2s) picks it up too.
  const handleCrowdModeChange = (mode) => {
    setCrowdMode(mode);
    invokeCommand('set_crowd_mode', { mode }).catch(() => {});
  };

  // Purely local (unlike crowd mode, this doesn't sync across windows) -
  // updates the remembered choice and, if the tab is already open, refetches
  // immediately with the new deck passed explicitly. Passing it explicitly
  // rather than relying on selectChip's own resolveEnergyBoostDeck() avoids
  // a stale read: energyBoostDeck state hasn't actually updated yet at this
  // point in the same synchronous call (setState is async), so
  // resolveEnergyBoostDeck() here would still see the OLD value.
  const handleEnergyBoostDeckChange = (deckNumber) => {
    setEnergyBoostDeck(deckNumber);
    if (activeChip === 'energy_boost') {
      selectChip('energy_boost', deckNumber);
    }
  };

  // Auto-refresh whichever recommendation mode is active whenever the
  // playing track actually changes (compared against the previous poll's
  // deck state - the polling loop above is untouched, this just reacts to
  // the decks state it already produces). Also records every track that's
  // actually played into the session's "recent" set for anti-repetition.
  useEffect(() => {
    // Per-deck identity comparison (not just the combined key) so a history
    // entry is logged for whichever specific deck actually changed track.
    const newEntries = [];
    decks.forEach((d, i) => {
      const identity = `${d.title} - ${d.artist}`;
      if (lastDeckIdentitiesRef.current[i] !== identity) {
        lastDeckIdentitiesRef.current[i] = identity;
        markRecent(identity);
        markPlayed(identity);
        newEntries.push({ title: d.title, artist: d.artist, bpm: d.bpm, key: d.key, timestamp: Date.now() });
      }
    });
    if (newEntries.length > 0) {
      setHistory((prev) => [...prev, ...newEntries].slice(-MAX_HISTORY));
    }

    const key = decks.map((d) => `${d.title} - ${d.artist}`).join('|');
    const changed = key !== lastDeckKeyRef.current;
    lastDeckKeyRef.current = key;

    if (changed) {
      if (activeChip && REFRESHABLE_MODES.includes(activeChip)) {
        selectChip(activeChip);
      } else if (activeChip === 'crates' && openCrateId && REFRESHABLE_MODES.includes(crateFilter)) {
        openCrate({ id: openCrateId, name: openCrateName });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decks]);

  // Re-run the current view whenever the display-count control changes.
  useEffect(() => {
    if (!activeChip) return;
    if (activeChip === 'crates') {
      if (openCrateId) openCrate({ id: openCrateId, name: openCrateName });
    } else {
      selectChip(activeChip);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resultLimit]);

  // Re-run the current view whenever the crowd-read bias changes.
  useEffect(() => {
    if (activeChip && CROWD_AWARE_MODES.includes(activeChip)) {
      selectChip(activeChip);
    } else if (activeChip === 'crates' && openCrateId && CROWD_AWARE_MODES.includes(crateFilter)) {
      openCrate({ id: openCrateId, name: openCrateName });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crowdMode]);

  const visibleTracks = activeChip ? viewTracks : tracks;
  const showCratesBrowser = activeChip === 'crates' && !openCrateName;
  const backFromCrateLabel =
    openCrateParentId && openCrateParentId !== 'root'
      ? crates.find((c) => c.id === openCrateParentId)?.name || 'Crates'
      : 'Crates';

  // Collapses the main window into the small always-on-top floating widget
  // (a separate window - see FloatingWidget.jsx / main.rs's
  // collapse_to_widget). Purely additive: doesn't touch any existing state
  // or polling in this component.
  const handleCollapseToWidget = () => {
    invokeCommand('collapse_to_widget').catch((e) => setError(String(e)));
  };

  return (
    <div className="app">
      <div className="app-header">
        <div className="app-title-group">
          <button
            className="app-logo"
            onClick={handleCollapseToWidget}
            title="Collapse to floating widget"
          >
            <img src="/app-icon.png" alt="SmartSet DJ" className="app-logo-img" />
          </button>
          <h1 className="app-title">SmartSet DJ</h1>
        </div>
        <div className="btn-row">
          <button
            onClick={() => setLiveSync(!liveSync)}
            className={`btn btn-live${liveSync ? ' active' : ''}`}
          >
            {liveSync ? '🔴 Live Sync Active' : '⚪ Start Live Sync'}
          </button>
          <button onClick={fetchTracks} className="btn">
            Sync Rekordbox Library
          </button>
        </div>
      </div>

      {liveSync && (
        <div className="now-playing">
          <div className="now-playing-title">Now Playing Live</div>
          <div className="now-playing-decks">
            {[0, 1].map((i) => {
              // Look up by the backend's true physical deck_number rather
              // than raw array position - decks[] is a compact list (only
              // populated decks), so when only Deck 2 has a track it would
              // otherwise land at index 0 and get mislabeled as Deck 1.
              const d = decks.find((dk) => dk.deck_number === i + 1);
              const color = d ? camelotColor(d.key, d.rating).css : null;
              return (
                <div className="now-playing-col" key={i} style={d ? { borderTopColor: color } : undefined}>
                  <div className="now-playing-label">Deck {i + 1}</div>
                  {d ? (
                    <div className="now-playing-track">
                      <div className="now-playing-track-title">{d.title}</div>
                      <div className="now-playing-track-artist">{d.artist}</div>
                      <div className="now-playing-track-meta">
                        <span className="bpm">{d.bpm} BPM</span>
                        <span className="key-dot" style={{ background: color }} />
                        {d.key}
                      </div>
                    </div>
                  ) : (
                    <div className="now-playing-empty">
                      {deckStatus === 'NOT_RUNNING' ? 'Rekordbox is not running' : 'Waiting for track...'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {liveSync && (history.length > 0) && (
        <div className="session-strip">
          <JustPlayedStrip history={history} />
          <EnergyTrajectory history={history} />
        </div>
      )}

      {error && (
        <div className="error-banner">
          ⚠️ <strong>Access Notice:</strong> {error}
        </div>
      )}

      <FilterChips active={activeChip} onSelect={selectChip} />

      <div className="secondary-controls-row">
        {/* Unfiltered crate browsing shows the playlist's full, literal
            contents (matching Rekordbox exactly) - the result-count limit
            only applies to curated/ranked views, so it's hidden here. A
            crate's own Harmonic/BPM filter is still a ranked subset, so it
            keeps the control like the top-level chips do. */}
        {activeChip && !showCratesBrowser && !(openCrateName && !crateFilter) && (
          <ResultLimitControl value={resultLimit} onChange={setResultLimit} />
        )}
        {/* Deck selector replaces Crowd-Read only while +7 Energy Boost is
            active - every other mode (including when nothing is selected)
            keeps the normal Building/Peak/Cooling toggle. */}
        {activeChip === 'energy_boost' ? (
          <DeckToggle value={energyBoostDeck ?? 1} onChange={handleEnergyBoostDeckChange} />
        ) : (
          <CrowdToggle value={crowdMode} onChange={handleCrowdModeChange} />
        )}
      </div>

      <div className="track-panel">
        <div className="track-panel-header">
          <h2>
            {openCrateName
              ? openCrateName
              : activeChip
                ? `${CHIP_LABELS[activeChip] ?? activeChip} (${visibleTracks.length})`
                : `Library Tracks (${tracks.length})`}
          </h2>
        </div>

        {openCrateName && !viewLoading && (
          <div className="crate-back" onClick={backFromCrate}>
            &larr; Back to {backFromCrateLabel}
          </div>
        )}

        {openCrateName && !viewLoading && (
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

        {viewLoading && (
          <p style={{ padding: '0 16px 14px', color: '#8a8a8a', fontSize: 13 }}>
            Loading... (first click after a while can take ~10s while library metadata refreshes)
          </p>
        )}

        {!viewLoading && showCratesBrowser && (
          <CratesBrowser
            crates={crates}
            currentFolderId={currentFolderId}
            onEnterFolder={(id) => { setCurrentFolderId(id); setViewTracks([]); }}
            onOpenCrate={(crate) => openCrate(crate, null)}
          />
        )}

        {!viewLoading && !showCratesBrowser && (
          <>
            {/* This only renders once viewLoading is already false, so the
                fetch has genuinely completed with zero results - it's a
                distinct empty state, not "still loading". */}
            {visibleTracks.length === 0 && !error && (
              <p style={{ padding: '0 16px 14px', color: '#8a8a8a', fontSize: 13 }}>
                {activeChip === 'curveball' && decks.length === 0
                  ? 'Curveball needs a track playing to find a wildcard match'
                  : activeChip === 'energy_boost' && !decks.some((d) => d.deck_number === (energyBoostDeck ?? 1))
                  ? `+7 Energy Boost needs a track loaded on Deck ${energyBoostDeck ?? 1}`
                  : openCrateName ? 'This crate is empty' : 'No tracks found'}
              </p>
            )}
            <TrackList
              tracks={visibleTracks}
              onAvoid={activeChip && activeChip !== 'crates' ? handleAvoid : undefined}
            />
          </>
        )}
      </div>
    </div>
  );
}
