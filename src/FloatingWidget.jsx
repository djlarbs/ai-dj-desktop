import { useEffect, useRef, useState } from 'react';
import './widget.css';

// Standalone window/entry point (see main.tsx) - deliberately does not
// import or share any state with App.jsx. It makes its own independent
// calls to the same existing backend commands (get_live_track,
// get_track_view) rather than touching the main window's polling/state at
// all, so nothing here can affect the main app's already-working behavior.

const MODES = [
  { id: 'harmonic', label: 'Harmonic' },
  { id: 'bpm', label: 'BPM' },
  { id: 'fresh', label: 'Fresh' },
];

const COLLAPSED_SIZE = { width: 72, height: 72 };
const EXPANDED_SIZE = { width: 320, height: 440 };
const WIDGET_LIMIT = 8;

const invokeCommand = async (cmd, args = {}) => {
  if (window.__TAURI__?.core?.invoke) {
    return await window.__TAURI__.core.invoke(cmd, args);
  }
  throw new Error('Tauri API not detected.');
};

export default function FloatingWidget() {
  const [expanded, setExpanded] = useState(false);
  const [decks, setDecks] = useState([]);
  const [mode, setMode] = useState('harmonic');
  const [tracks, setTracks] = useState([]);
  const busyRef = useRef(false);

  const resize = (w, h) => {
    invokeCommand('resize_widget_window', { width: w, height: h }).catch(() => {});
  };

  const handleEnter = () => {
    setExpanded(true);
    resize(EXPANDED_SIZE.width, EXPANDED_SIZE.height);
  };

  const handleLeave = () => {
    setExpanded(false);
    resize(COLLAPSED_SIZE.width, COLLAPSED_SIZE.height);
  };

  // Own lightweight polling, only while actually expanded/visible.
  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const res = await invokeCommand('get_live_track');
        if (cancelled) return;
        const data = JSON.parse(res);
        if (data.success && data.decks) setDecks(data.decks);
      } catch {
        // stay quiet in the widget - the main window already surfaces errors
      }
    };

    const fetchTracks = async () => {
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        const res = await invokeCommand('get_track_view', { mode, crateId: null, limit: WIDGET_LIMIT });
        if (cancelled) return;
        const data = JSON.parse(res);
        if (data.success) setTracks(data.tracks || []);
      } catch {
        // ignore
      } finally {
        busyRef.current = false;
      }
    };

    poll();
    fetchTracks();
    const interval = setInterval(poll, 2000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [expanded, mode]);

  const handleRestore = () => {
    invokeCommand('restore_main_window').catch(() => {});
  };

  return (
    <div
      className={`widget-root${expanded ? ' expanded' : ''}`}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      <div className="widget-icon" data-tauri-drag-region="deep">
        <img src="/app-icon.png" alt="SmartSet Studio" className="widget-icon-img" draggable={false} />
      </div>

      {expanded && (
        <div className="widget-panel">
          <div className="widget-panel-header">
            <span>SmartSet Studio</span>
            <button className="widget-restore-btn" onClick={handleRestore} title="Open full window">
              ⤢
            </button>
          </div>

          <div className="widget-now-playing">
            {decks.length === 0 && <div className="widget-empty">No track detected</div>}
            {decks.map((d, i) => (
              <div className="widget-deck" key={i}>
                <strong>{d.title}</strong>
                <span> - {d.artist}</span>
                <span className="widget-deck-meta"> {d.bpm} BPM | {d.key}</span>
              </div>
            ))}
          </div>

          <div className="widget-modes">
            {MODES.map((m) => (
              <button
                key={m.id}
                className={`widget-mode-btn${mode === m.id ? ' active' : ''}`}
                onClick={() => setMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="widget-track-list">
            {tracks.map((t, i) => (
              <div className="widget-track-row" key={t.full_name || i}>
                <div className="widget-track-title">{t.title}</div>
                <div className="widget-track-meta">{t.bpm} | {t.key}</div>
              </div>
            ))}
            {tracks.length === 0 && <div className="widget-empty">No suggestions yet</div>}
          </div>
        </div>
      )}
    </div>
  );
}
