use std::process::Command;
use std::env;
use std::fs;
use std::sync::Mutex;
use std::collections::HashSet;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

// The main window and the widget are separate WebviewWindows but the same
// single Tauri process, so a plain in-memory Mutex<HashSet> here is a
// genuine cross-window shared store - unlike a React useRef/state, which is
// per-window-JS-runtime and can never be seen by the other window. Session-
// scoped by design (resets on app restart), matching how the frontend's own
// avoidedRef/recentRef were already meant to behave, just correctly shared
// across both windows instead of duplicated per-window.
struct TrackNameSet(Mutex<HashSet<String>>);

impl TrackNameSet {
    fn new() -> Self {
        Self(Mutex::new(HashSet::new()))
    }
    fn add(&self, name: String) {
        self.0.lock().unwrap().insert(name);
    }
    fn all(&self) -> Vec<String> {
        self.0.lock().unwrap().iter().cloned().collect()
    }
}

// Explicit "avoid this track" dismissals - permanent for the session,
// applies to every mode.
struct AvoidedTracks(TrackNameSet);
// Tracks already suggested/played this session by ANY mode-refresh or
// actual deck-change - anti-repeat for Fresh/Curveball/Randomize only
// (mirrors REPEAT_SENSITIVE_MODES on the frontend).
struct RecentTracks(TrackNameSet);
// Tracks that have ACTUALLY played on a deck this session (only added on a
// confirmed get_deck_state() deck-identity change, never on a track merely
// being displayed as a suggestion) - anti-repeat for all five recommendation
// modes (Harmonic/BPM/Fresh/Curveball/Randomize). Deliberately a separate
// set from RecentTracks above: RecentTracks also absorbs suggestion-shown
// entries for the repeat-sensitive three, which would wrongly exclude a
// track from Harmonic/BPM Match just for having been displayed (never
// played) if reused directly. Crates never consults this.
struct PlayedTracks(TrackNameSet);

#[tauri::command]
fn avoid_track(state: State<AvoidedTracks>, full_name: String) {
    state.0.add(full_name);
}

#[tauri::command]
fn get_avoided_tracks(state: State<AvoidedTracks>) -> Vec<String> {
    state.0.all()
}

#[tauri::command]
fn mark_recent(state: State<RecentTracks>, full_name: String) {
    state.0.add(full_name);
}

#[tauri::command]
fn get_recent_tracks(state: State<RecentTracks>) -> Vec<String> {
    state.0.all()
}

#[tauri::command]
fn mark_played(state: State<PlayedTracks>, full_name: String) {
    state.0.add(full_name);
}

#[tauri::command]
fn get_played_tracks(state: State<PlayedTracks>) -> Vec<String> {
    state.0.all()
}

// Unlike TrackNameSet above (an unordered anti-repeat set), this is a
// user-facing chronological log - JUST PLAYED needs insertion order and the
// full display fields (title/artist/bpm/key/timestamp), not just a name.
// Capped to the last HISTORY_MAX_ENTRIES, matching the frontend's own
// MAX_HISTORY. Deduped by (title, artist) on push: each window's local
// "is this already played" check (playedRef) only resyncs from the shared
// PlayedTracks set on its own independent ~2s interval, so a window
// restoring visibility could in principle run its own poll a moment before
// that resync lands - gating here instead of trusting that timing means a
// duplicate entry can never land in the log regardless of exact timing on
// either side. PlayedTracks/AvoidedTracks/RecentTracks/CrowdModeState and
// their commands are untouched by this.
const HISTORY_MAX_ENTRIES: usize = 100;

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct HistoryEntry {
    title: String,
    artist: String,
    bpm: f64,
    key: String,
    timestamp: i64,
}

struct SharedHistory(Mutex<Vec<HistoryEntry>>);

impl SharedHistory {
    fn new() -> Self {
        Self(Mutex::new(Vec::new()))
    }
}

#[tauri::command]
fn push_history_entry(state: State<SharedHistory>, entry: HistoryEntry) {
    let mut history = state.0.lock().unwrap();
    if history.iter().any(|h| h.title == entry.title && h.artist == entry.artist) {
        return;
    }
    history.push(entry);
    if history.len() > HISTORY_MAX_ENTRIES {
        let drop_count = history.len() - HISTORY_MAX_ENTRIES;
        history.drain(0..drop_count);
    }
}

#[tauri::command]
fn get_history(state: State<SharedHistory>) -> Vec<HistoryEntry> {
    state.0.lock().unwrap().clone()
}

// ~200KB cap - a crash loop (or a user leaving the app running for weeks)
// shouldn't let this grow forever. Same ~/.smartset_studio directory the
// Python side already uses for its own caches, kept independent of it
// (plain text, not JSON) since this needs to survive even if Python itself
// is what's misbehaving.
const CRASH_LOG_MAX_BYTES: usize = 200 * 1024;

fn crash_log_path() -> std::path::PathBuf {
    let home = env::var("HOME").unwrap_or_default();
    std::path::Path::new(&home).join(".smartset_studio").join("crash.log")
}

// `entry` is a single pre-formatted JSON line built on the JS side (see
// ErrorBoundary.jsx's logCrash) - this just appends it and trims from the
// front once the file gets too big, keeping only whole lines so the file
// never contains a truncated half-entry.
#[tauri::command]
fn log_crash(entry: String) {
    let path = crash_log_path();
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let mut existing = fs::read_to_string(&path).unwrap_or_default();
    existing.push_str(&entry);
    existing.push('\n');
    if existing.len() > CRASH_LOG_MAX_BYTES {
        let drop_from = existing.len() - CRASH_LOG_MAX_BYTES;
        let keep_from = existing[drop_from..]
            .find('\n')
            .map(|i| drop_from + i + 1)
            .unwrap_or(drop_from);
        existing = existing[keep_from..].to_string();
    }
    let _ = fs::write(&path, existing);
}

// Same cross-window-shared-state rationale as TrackNameSet above, but for a
// single scalar setting (Building/Peak/Cooling) instead of a growing set -
// this one gets *replaced* on each change rather than accumulated into.
// "peak" matches the frontend's own previous hardcoded default, so a fresh
// launch behaves identically to before this existed.
struct CrowdModeState(Mutex<String>);

impl CrowdModeState {
    fn new() -> Self {
        Self(Mutex::new("peak".to_string()))
    }
}

#[tauri::command]
fn set_crowd_mode(state: State<CrowdModeState>, mode: String) {
    *state.0.lock().unwrap() = mode;
}

#[tauri::command]
fn get_crowd_mode(state: State<CrowdModeState>) -> String {
    state.0.lock().unwrap().clone()
}

fn get_python_script_path() -> std::path::PathBuf {
    if let Ok(mut exe_path) = env::current_exe() {
        exe_path.pop();
        let prod_script = exe_path.join("bin").join("rekordbox_engine.py");
        if prod_script.exists() {
            return prod_script;
        }
        let bundle_script = exe_path.join("../Resources/bin/rekordbox_engine.py");
        if bundle_script.exists() {
            return bundle_script;
        }
    }

    let current_dir = env::current_dir().unwrap_or_default();
    if current_dir.ends_with("src-tauri") {
        current_dir.join("bin/rekordbox_engine.py")
    } else {
        current_dir.join("src-tauri/bin/rekordbox_engine.py")
    }
}

// std::process::Command::output() blocks the calling OS thread until the
// child exits. Calling it directly inside an `async fn` command (as all
// five below now correctly avoid) can stall the runtime thread driving the
// webview's IPC/event loop for however long the python subprocess takes -
// on a cache-cold call that's several seconds of a fully unresponsive
// window. spawn_blocking moves the blocking wait off that thread.
async fn run_python(args: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Command::new("python3").args(&args).output().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
    .map(|output| String::from_utf8_lossy(&output.stdout).to_string())
}

#[tauri::command]
async fn get_rekordbox_tracks() -> Result<String, String> {
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string()]).await
}

#[tauri::command]
async fn get_live_track(window: tauri::WebviewWindow) -> Result<String, String> {
    // The main window's poll keeps running via its own setTimeout loop even
    // while hidden behind the widget (hide() doesn't stop the webview's JS).
    // Skip the expensive subprocess call in that case - it's wasted work the
    // user can't see, and it was measured to double the latency of any
    // concurrent call (AppleScript/System Events contention) such as a chip
    // click's own get_deck_state(), or the widget's own live poll once
    // expanded. The frontend's poll loop keeps ticking regardless, so this
    // self-corrects within one interval (<=2s) once the window is shown again.
    if !window.is_visible().unwrap_or(true) {
        return Ok(r#"{"success":true,"skipped":true}"#.to_string());
    }
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string(), "--live".into()]).await
}

#[tauri::command]
async fn export_playlist(tracks_json: String, file_path: String) -> Result<String, String> {
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string(), "--export".into(), tracks_json, file_path]).await
}

#[tauri::command]
async fn get_track_view(mode: String, crate_id: Option<String>, limit: Option<u32>, exclude: Option<Vec<String>>, crowd_mode: Option<String>, crate_filter: Option<String>, decks: Option<Vec<serde_json::Value>>, target_deck: Option<u32>) -> Result<String, String> {
    let engine_path = get_python_script_path();
    // decks: the frontend's own already-polled deck state (only sent once its
    // live poll has confirmed at least one fresh read - see decksReadyRef in
    // App.jsx/FloatingWidget.jsx), so this mode's own get_deck_state() call
    // (an AppleScript round-trip, measured at ~250ms, roughly half of a cold
    // click's total time) can be skipped. `None` (vs. an explicit empty
    // array) means "not confirmed fresh yet" - the empty string sentinel
    // below tells the Python side to fall back to its own fresh query, same
    // as before this existed.
    let decks_arg = match decks {
        Some(d) => serde_json::to_string(&d).unwrap_or_else(|_| "[]".into()),
        None => String::new(),
    };
    let args = vec![
        engine_path.to_string_lossy().to_string(),
        "--view".into(),
        mode,
        crate_id.unwrap_or_default(),
        limit.unwrap_or(20).to_string(),
        serde_json::to_string(&exclude.unwrap_or_default()).unwrap_or_else(|_| "[]".into()),
        crowd_mode.unwrap_or_default(),
        crate_filter.unwrap_or_default(),
        decks_arg,
        target_deck.map(|d| d.to_string()).unwrap_or_default(),
    ];
    run_python(args).await
}

// --- Floating widget window management (purely additive; does not touch
// the "main" window's existing behavior beyond hide()/show()/setFocus(),
// which don't affect anything already running inside it). ---

const WIDGET_COLLAPSED_SIZE: (f64, f64) = (72.0, 72.0);
// Absolute floor so a resize can never clamp the widget down to nothing
// even in a pathological corner case (position already invalid, tiny
// display, etc.) - well below the JS-side RESIZE_MIN, which is the normal,
// expected clamp; this is just the last-resort backstop.
const WIDGET_MIN_DIMENSION: f64 = 72.0;

// The widget's current monitor's work area (excludes the Dock and menu
// bar), converted to the same logical-pixel, top-left-origin coordinate
// space as outer_position()/set_position()/set_size() - so it can be
// compared directly against them with no unit conversion at each call
// site.
fn widget_work_area_logical(window: &tauri::WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    // current_monitor() finds a monitor by testing overlap with the window's
    // CURRENT position - once a fast drag has already relocated the window
    // far enough that it no longer overlaps any monitor at all, this returns
    // None, which used to make the whole clamp silently give up right when
    // it's needed most (confirmed via direct testing: a window dragged well
    // outside the work area reports current_monitor() as None, and that
    // None was propagated straight out of this function via `?`, defeating
    // not just the live drag-time clamp but also the periodic safety-net
    // check in main() that calls this same function - a stranded widget
    // could never be recovered by either mechanism). Falling back to the
    // primary monitor whenever current_monitor() can't place the window
    // guarantees there's always a valid work area to clamp back into,
    // regardless of how far off any screen the window has drifted.
    let monitor = match window.current_monitor() {
        Ok(Some(m)) => m,
        _ => window.primary_monitor().ok().flatten()?,
    };
    let scale = monitor.scale_factor();
    let wa = monitor.work_area();
    Some((
        wa.position.x as f64 / scale,
        wa.position.y as f64 / scale,
        wa.size.width as f64 / scale,
        wa.size.height as f64 / scale,
    ))
}

// Shrinks (never grows) a requested size so the window's resize handle -
// anchored at the bottom-right corner, which grows down-right from the
// fixed top-left position during a drag-resize - can never end up past the
// current monitor's usable work area (off the screen edge, or under the
// Dock). Falls back to the untouched requested size if the monitor/work
// area can't be determined, matching the command's prior behavior.
fn clamp_size_to_work_area(window: &tauri::WebviewWindow, width: f64, height: f64) -> (f64, f64) {
    let Ok(pos) = window.outer_position() else { return (width, height) };
    let Some((wa_x, wa_y, wa_w, wa_h)) = widget_work_area_logical(window) else { return (width, height) };
    let scale = window.scale_factor().unwrap_or(1.0);
    let x = pos.x as f64 / scale;
    let y = pos.y as f64 / scale;
    let max_w = (wa_x + wa_w - x).max(WIDGET_MIN_DIMENSION);
    let max_h = (wa_y + wa_h - y).max(WIDGET_MIN_DIMENSION);
    (width.min(max_w), height.min(max_h))
}

// After a native drag-to-move (the icon's data-tauri-drag-region), repositions
// the window if needed so its *current* size stays fully within the work
// area - the counterpart to clamp_size_to_work_area above, which handles
// the resize-handle direction of the same "keep it fully reachable/onscreen"
// requirement.
//
// This alone is NOT sufficient to guarantee the widget can't end up
// stranded off-screen - see the periodic safety-net spawned in main() below,
// which exists specifically because this function's caller (the Moved event)
// is not guaranteed to fire for a drag's terminal position. Confirmed by
// direct testing: a fast enough native drag can relocate the window with
// ZERO WindowEvent::Moved notifications firing at all (verified via debug
// logging - the window visibly ends up somewhere new, sometimes hundreds of
// points outside the work area on EITHER axis, while this function is never
// even called). That is not a bug in the clamp math here (it's symmetric and
// correct for both axes when it runs), it's macOS/the windowing layer
// coalescing or dropping intermediate move notifications under a fast
// gesture, and this callback simply never got a chance to run for the
// position the window actually settled at. The periodic check is the real
// fix for "stranded unreachable widget" - this function stays as the
// responsive, immediate clamp for the (common) case where Moved does fire.
fn clamp_position_to_work_area(window: &tauri::WebviewWindow) {
    let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) else { return };
    let Some((wa_x, wa_y, wa_w, wa_h)) = widget_work_area_logical(window) else { return };
    let scale = window.scale_factor().unwrap_or(1.0);
    let x = pos.x as f64 / scale;
    let y = pos.y as f64 / scale;
    let w = size.width as f64 / scale;
    let h = size.height as f64 / scale;
    let clamped_x = x.clamp(wa_x, (wa_x + wa_w - w).max(wa_x));
    let clamped_y = y.clamp(wa_y, (wa_y + wa_h - h).max(wa_y));
    if (clamped_x - x).abs() > 0.5 || (clamped_y - y).abs() > 0.5 {
        let _ = window.set_position(tauri::LogicalPosition::new(clamped_x, clamped_y));
    }
}

#[tauri::command]
async fn collapse_to_widget(app: AppHandle) -> Result<(), String> {
    if app.get_webview_window("widget").is_none() {
        let widget = WebviewWindowBuilder::new(&app, "widget", WebviewUrl::App("index.html?window=widget".into()))
            .title("SmartSet DJ Widget")
            .inner_size(WIDGET_COLLAPSED_SIZE.0, WIDGET_COLLAPSED_SIZE.1)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .build()
            .map_err(|e| e.to_string())?;

        let widget_for_move = widget.clone();
        widget.on_window_event(move |event| {
            if let tauri::WindowEvent::Moved(_) = event {
                clamp_position_to_work_area(&widget_for_move);
            }
        });
    } else if let Some(widget) = app.get_webview_window("widget") {
        widget.show().map_err(|e| e.to_string())?;
    }

    if let Some(main) = app.get_webview_window("main") {
        main.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn restore_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        main.show().map_err(|e| e.to_string())?;
        main.set_focus().map_err(|e| e.to_string())?;
    }
    if let Some(widget) = app.get_webview_window("widget") {
        widget.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// Returns the size actually applied (post-clamp), not just Ok(()) - the
// caller requested (width, height) can be reduced by clamp_size_to_work_area
// below (e.g. the widget was parked near a screen edge with a remembered
// panel size that no longer fits), and the frontend has no other way to
// learn that happened. Without reporting it back, the frontend's own
// `expandedSize` state kept believing the pre-clamp size was actually
// applied - which is how the resize handle (positioned in CSS from that
// same state) ended up rendered outside the real, smaller native window,
// unreachable to any click.
#[tauri::command]
async fn resize_widget_window(app: AppHandle, width: f64, height: f64) -> Result<(f64, f64), String> {
    if let Some(widget) = app.get_webview_window("widget") {
        let (width, height) = clamp_size_to_work_area(&widget, width, height);
        widget
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
        Ok((width, height))
    } else {
        Ok((width, height))
    }
}

// The main window's native green "zoom" button doubles as macOS's fullscreen
// toggle by default, which moves the window into its own Space. Rekordbox's
// deck info lives in a different Space at that point, and System Events
// can't reliably read it from there - every "waiting for track" report
// while maximized traced back to exactly this. Removing the window's
// full-screen collection behavior makes the zoom button fall back to a
// plain maximize-to-screen-bounds resize instead, keeping both apps in the
// same Space.
#[cfg(target_os = "macos")]
fn disable_native_fullscreen(window: &tauri::WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

    if let Ok(ns_window_ptr) = window.ns_window() {
        let ns_window = ns_window_ptr as *const NSWindow;
        if ns_window.is_null() {
            return;
        }
        unsafe {
            let ns_window: &NSWindow = &*ns_window;
            let mut behavior = ns_window.collectionBehavior();
            behavior.remove(NSWindowCollectionBehavior::FullScreenPrimary);
            behavior.remove(NSWindowCollectionBehavior::FullScreenAuxiliary);
            behavior.insert(NSWindowCollectionBehavior::FullScreenNone);
            ns_window.setCollectionBehavior(behavior);
        }
    }
}

fn main() {
    tauri::Builder::default()
        .manage(AvoidedTracks(TrackNameSet::new()))
        .manage(RecentTracks(TrackNameSet::new()))
        .manage(PlayedTracks(TrackNameSet::new()))
        .manage(CrowdModeState::new())
        .manage(SharedHistory::new())
        .invoke_handler(tauri::generate_handler![
            get_rekordbox_tracks, get_live_track, export_playlist, get_track_view,
            collapse_to_widget, restore_main_window, resize_widget_window,
            avoid_track, get_avoided_tracks, mark_recent, get_recent_tracks,
            mark_played, get_played_tracks,
            set_crowd_mode, get_crowd_mode,
            push_history_entry, get_history,
            log_crash
        ])
        .setup(|_app| {
            #[cfg(target_os = "macos")]
            if let Some(main_window) = _app.get_webview_window("main") {
                disable_native_fullscreen(&main_window);
            }

            // Safety net, independent of clamp_position_to_work_area's own
            // Moved-event hook above: periodically re-checks the widget's
            // position regardless of whether any move notification fired for
            // it, and snaps it back into the work area if it's ever found
            // outside - so a drag whose terminal position never generated a
            // Moved event (confirmed via direct testing to be a real
            // possibility with a fast enough drag - see the comment on
            // clamp_position_to_work_area) can never leave the widget
            // permanently stranded somewhere a user can't reach it. Runs
            // even after the widget is currently hidden/not yet created
            // (get_webview_window returns None then - simply skips that
            // tick), so this one thread covers the widget's entire lifetime
            // without needing to be restarted on every collapse/expand.
            let app_handle = _app.handle().clone();
            tauri::async_runtime::spawn_blocking(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(1));
                if let Some(widget) = app_handle.get_webview_window("widget") {
                    clamp_position_to_work_area(&widget);
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
