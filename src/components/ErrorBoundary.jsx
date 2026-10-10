import React from 'react';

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

// Shared by both windows' crash paths - the render-time ErrorBoundary below
// (via componentDidCatch) and main.tsx's window.onerror/unhandledrejection
// handlers (which catch what boundaries can't: async callbacks, event
// handlers, promise rejections). Only ever logs what's already in the error
// object itself (message/stack/componentStack) - never anything separately
// gathered from app state, so this can't leak track names, library content,
// or anything else beyond whatever happened to be in the error text.
export function logCrash(windowName, source, error, componentStack) {
  try {
    const entry = JSON.stringify({
      timestamp: new Date().toISOString(),
      window: windowName,
      source, // 'render' | 'window.onerror' | 'unhandledrejection'
      message: error?.message ?? String(error),
      stack: error?.stack ?? null,
      componentStack: componentStack ?? null,
    });
    invokeCommand('log_crash', { entry }).catch(() => {});
  } catch {
    // Logging must never itself throw and compound the original crash.
  }
}

// Render-phase errors only - React error boundaries can't catch errors from
// event handlers, async code, or effects, which is what main.tsx's
// window.onerror/unhandledrejection handlers are for instead.
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    logCrash(this.props.windowName, 'render', error, errorInfo?.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

// Small, opaque, fixed-size overlay rather than anything theme.css-
// dependent - the whole point is staying visible even if the crash means
// the rest of the app's styling never loaded correctly. Deliberately does
// not call resize_widget_window: it fills whatever the native window's
// current bounds already are (collapsed icon or expanded panel), so it
// can't fight the existing resize/hover/clamp logic.
export function WidgetCrashFallback() {
  const handleRestore = () => {
    invokeCommand('restore_main_window').catch(() => {});
  };
  return (
    <div
      onClick={handleRestore}
      title="SmartSet DJ widget hit an error - click to restore the main window"
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2,
        background: '#1a1a1a',
        border: '2px solid #e53935',
        borderRadius: 8,
        boxSizing: 'border-box',
        color: '#ffffff',
        fontFamily: 'sans-serif',
        fontSize: 10,
        lineHeight: 1.3,
        textAlign: 'center',
        padding: 4,
        cursor: 'pointer',
      }}
    >
      <span style={{ fontSize: 18, fontWeight: 700, color: '#e53935' }}>!</span>
      <span>Error: click to restore</span>
    </div>
  );
}

export function MainCrashFallback() {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100vh',
        gap: 16,
        background: '#121212',
        color: '#ffffff',
        fontFamily: 'sans-serif',
      }}
    >
      <p style={{ fontSize: 16, margin: 0 }}>Something went wrong.</p>
      <button
        onClick={() => window.location.reload()}
        style={{
          padding: '8px 20px',
          fontSize: 14,
          borderRadius: 6,
          border: 'none',
          background: '#e53935',
          color: '#ffffff',
          cursor: 'pointer',
        }}
      >
        Reload
      </button>
    </div>
  );
}

export default ErrorBoundary;
