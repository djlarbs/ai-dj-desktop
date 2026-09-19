import React, { useState, useEffect } from 'react';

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

  const fetchTracks = async () => {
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

  return (
    <div style={{ padding: '24px', fontFamily: 'system-ui, sans-serif', background: '#121212', color: '#fff', minHeight: '100vh' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <h1 style={{ margin: 0, fontSize: '24px', fontWeight: '800' }}>SmartSet Studio</h1>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button 
            onClick={() => setLiveSync(!liveSync)} 
            style={{ 
              padding: '10px 16px', 
              borderRadius: '6px', 
              border: 'none', 
              background: liveSync ? '#ff4d4d' : '#333', 
              color: '#fff', 
              fontWeight: 'bold', 
              cursor: 'pointer' 
            }}
          >
            {liveSync ? '🔴 Live Sync Active' : '⚪ Start Live Sync'}
          </button>
          <button 
            onClick={fetchTracks} 
            style={{ padding: '10px 16px', borderRadius: '6px', border: 'none', background: '#007acc', color: '#fff', fontWeight: 'bold', cursor: 'pointer' }}
          >
            Sync Rekordbox Library
          </button>
        </div>
      </div>

      {liveSync && (
        <div style={{ padding: '12px', background: '#1e1e1e', borderRadius: '6px', marginBottom: '20px', borderLeft: '4px solid #ff4d4d' }}>
          <strong>Now Playing (Live Log):</strong>
          {decks.length === 0 && ' Waiting for track playback in Rekordbox...'}
          {decks.map((d, i) => (
            <div key={i}>Deck {i + 1}: {d.artist} - {d.title} ({d.bpm} BPM | {d.key})</div>
          ))}
        </div>
      )}

      {error && (
        <div style={{ color: '#ff6b6b', background: '#2a1212', padding: '12px', borderRadius: '6px', marginBottom: '20px' }}>
          ⚠️ <strong>Access Notice:</strong> {error}
        </div>
      )}

      <div style={{ background: '#1e1e1e', borderRadius: '8px', padding: '16px' }}>
        <h2>Library Tracks ({tracks.length})</h2>
        {tracks.length === 0 && !error && <p>Loading tracks...</p>}
        <ul style={{ maxHeight: '400px', overflowY: 'auto', paddingLeft: '20px' }}>
          {tracks.map((t, i) => (
            <li key={t.id ?? `row-${i}`} style={{ marginBottom: '8px' }}>
              <strong>{t.artist}</strong> - {t.title} <span style={{ opacity: 0.6 }}>({t.bpm} BPM | Key: {t.key})</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
