import React, { useState, useEffect, useRef } from 'react';
import './theme.css';
import FilterChips from './components/FilterChips';
import TrackList from './components/TrackList';
import CratesBrowser from './components/CratesBrowser';
import ResultLimitControl from './components/ResultLimitControl';
import { camelotColor } from './lib/camelot';

const REFRESHABLE_MODES = ['harmonic', 'bpm', 'fresh', 'curveball', 'random'];
const REPEAT_SENSITIVE_MODES = ['fresh', 'curveball', 'random'];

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

  // --- item 3: filter-chip view state (layered on top, doesn't touch fetchTracks/live poll below) ---
  const [activeChip, setActiveChip] = useState(null);
  const [viewTracks, setViewTracks] = useState([]);
  const [viewLoading, setViewLoading] = useState(false);
  const [crates, setCrates] = useState([]);
  const [currentFolderId, setCurrentFolderId] = useState(null);
  const [openCrateName, setOpenCrateName] = useState(null);
  const [openCrateId, setOpenCrateId] = useState(null);
  const [resultLimit, setResultLimit] = useState(20);
  const [trending, setTrending] = useState({});
  const [trendingOn, setTrendingOn] = useState(false);
  const [trendingAvailable, setTrendingAvailable] = useState(true);

  // Guards against overlapping python subprocess calls: rapid clicks (chips,
  // sync button, crates) with no guard were spawning multiple concurrent
  // full-library DB scans, pegging CPU and racing on the same cache files.
  const busyRef = useRef(false);

  // Session-level "already suggested/played" tracker for the variety modes
  // (fresh/curveball/random) so they don't keep resurfacing the same picks,
  // and the last-seen deck fingerprint used to detect a track change.
  const recentRef = useRef(new Set());
  const lastDeckKeyRef = useRef('');

  const fetchTracks = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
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

    const poll = async () => {
      try {
        const res = await invokeCommand('get_live_track');
        if (cancelled) return;
        const data = JSON.parse(res);
        if (data.success && data.decks && data.decks.length > 0) {
          missCount = 0;
          setDecks(data.decks);
          setError(null);
        } else if (data.error) {
          setError(data.error);
        } else {
          // success but no deck detected (e.g. transient AppleScript miss) -
          // don't leave stale tracks on screen indefinitely
          missCount += 1;
          if (missCount >= 3) setDecks([]);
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

  // --- item 3 handlers (new, additive) ---
  const selectChip = async (chipId) => {
    if (busyRef.current) return;
    setActiveChip(chipId);
    setOpenCrateName(null);
    setOpenCrateId(null);
    setCurrentFolderId(null);
    if (!chipId) {
      setViewTracks([]);
      return;
    }
    busyRef.current = true;
    setViewLoading(true);
    try {
      const args = { mode: chipId, crateId: null, limit: resultLimit };
      if (REPEAT_SENSITIVE_MODES.includes(chipId)) {
        args.exclude = Array.from(recentRef.current);
      }
      const res = await invokeCommand('get_track_view', args);
      const data = JSON.parse(res);
      if (chipId === 'crates') {
        setCrates(data.crates || []);
      } else {
        setViewTracks(data.tracks || []);
        if (REPEAT_SENSITIVE_MODES.includes(chipId)) {
          (data.tracks || []).forEach((t) => t.full_name && recentRef.current.add(t.full_name));
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setViewLoading(false);
      busyRef.current = false;
    }
  };

  const openCrate = async (crate) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setViewLoading(true);
    try {
      const res = await invokeCommand('get_track_view', { mode: 'crates', crateId: crate.id, limit: resultLimit });
      const data = JSON.parse(res);
      setViewTracks(data.tracks || []);
      setOpenCrateName(crate.name);
      setOpenCrateId(crate.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setViewLoading(false);
      busyRef.current = false;
    }
  };

  // Auto-refresh whichever recommendation mode is active whenever the
  // playing track actually changes (compared against the previous poll's
  // deck state - the polling loop above is untouched, this just reacts to
  // the decks state it already produces). Also records every track that's
  // actually played into the session's "recent" set for anti-repetition.
  useEffect(() => {
    const key = decks.map((d) => `${d.title} - ${d.artist}`).join('|');
    const changed = key !== lastDeckKeyRef.current;
    lastDeckKeyRef.current = key;

    decks.forEach((d) => recentRef.current.add(`${d.title} - ${d.artist}`));

    if (changed && activeChip && REFRESHABLE_MODES.includes(activeChip)) {
      selectChip(activeChip);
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

  const visibleTracks = activeChip ? viewTracks : tracks;
  const showCratesBrowser = activeChip === 'crates' && !openCrateName;

  // --- item 4: opt-in Spotify trending overlay for whatever's currently visible ---
  const visibleNamesKey = visibleTracks.map((t) => t.full_name).join('|');

  useEffect(() => {
    if (!trendingOn || showCratesBrowser || visibleTracks.length === 0 || busyRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await invokeCommand('get_trending', { tracksJson: JSON.stringify(visibleTracks) });
        if (cancelled) return;
        const data = JSON.parse(res);
        setTrendingAvailable(data.available !== false);
        setTrending(data.trending || {});
      } catch (e) {
        if (!cancelled) setTrendingAvailable(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trendingOn, visibleNamesKey, showCratesBrowser]);

  return (
    <div className="app">
      <div className="app-header">
        <h1 className="app-title">SmartSet Studio</h1>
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
              const d = decks[i];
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
                    <div className="now-playing-empty">Waiting for track...</div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {error && (
        <div className="error-banner">
          ⚠️ <strong>Access Notice:</strong> {error}
        </div>
      )}

      <FilterChips active={activeChip} onSelect={selectChip}>
        <button
          className={`chip${trendingOn ? ' active' : ''}`}
          onClick={() => setTrendingOn(!trendingOn)}
          title={trendingAvailable ? 'Spotify popularity overlay' : 'No Spotify credentials configured'}
        >
          <span className="chip-icon">🔥</span> Trending
        </button>
      </FilterChips>
      {trendingOn && !trendingAvailable && (
        <p style={{ color: '#8a8a8a', fontSize: 12, marginTop: -6, marginBottom: 10 }}>
          No Spotify credentials found in ~/.smartset_studio/credentials.env
        </p>
      )}

      {activeChip && <ResultLimitControl value={resultLimit} onChange={setResultLimit} />}

      <div className="track-panel">
        <div className="track-panel-header">
          <h2>
            {openCrateName
              ? openCrateName
              : activeChip
                ? `${activeChip} (${visibleTracks.length})`
                : `Library Tracks (${tracks.length})`}
          </h2>
        </div>

        {viewLoading && (
          <p style={{ padding: '0 16px 14px', color: '#8a8a8a', fontSize: 13 }}>
            Loading... (first click after a while can take ~10s while library metadata refreshes)
          </p>
        )}

        {!viewLoading && showCratesBrowser && (
          <CratesBrowser
            crates={crates}
            currentFolderId={currentFolderId}
            onEnterFolder={setCurrentFolderId}
            onOpenCrate={openCrate}
          />
        )}

        {!viewLoading && !showCratesBrowser && (
          <>
            {visibleTracks.length === 0 && !error && <p style={{ padding: '0 16px 14px', color: '#8a8a8a', fontSize: 13 }}>Loading tracks...</p>}
            <TrackList tracks={visibleTracks} trending={trendingOn ? trending : {}} />
          </>
        )}
      </div>
    </div>
  );
}
