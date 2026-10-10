import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import FloatingWidget from "./FloatingWidget";
import ErrorBoundary, { logCrash, WidgetCrashFallback, MainCrashFallback } from "./components/ErrorBoundary";

// The floating widget (see main.rs's collapse_to_widget) opens this same
// index.html with ?window=widget - everything else (no query param) keeps
// rendering the existing main app exactly as before.
const isWidget = new URLSearchParams(window.location.search).get("window") === "widget";
const windowName = isWidget ? "widget" : "main";

// React error boundaries only catch render-phase errors - an exception from
// an event handler, an effect, or a rejected promise bypasses them entirely
// and would otherwise vanish silently (especially in the widget's
// transparent window, which is what made the last render crash invisible).
// These two are log-only, no UI change - the ErrorBoundary below is what
// the user actually sees when something fails.
window.onerror = (message, _source, _lineno, _colno, error) => {
  logCrash(windowName, "window.onerror", error || new Error(String(message)));
};
window.addEventListener("unhandledrejection", (event) => {
  logCrash(windowName, "unhandledrejection", event.reason);
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary windowName={windowName} fallback={isWidget ? <WidgetCrashFallback /> : <MainCrashFallback />}>
      {isWidget ? <FloatingWidget /> : <App />}
    </ErrorBoundary>
  </React.StrictMode>,
);
