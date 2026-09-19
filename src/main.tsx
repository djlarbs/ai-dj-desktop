import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import FloatingWidget from "./FloatingWidget";

// The floating widget (see main.rs's collapse_to_widget) opens this same
// index.html with ?window=widget - everything else (no query param) keeps
// rendering the existing main app exactly as before.
const isWidget = new URLSearchParams(window.location.search).get("window") === "widget";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isWidget ? <FloatingWidget /> : <App />}
  </React.StrictMode>,
);
