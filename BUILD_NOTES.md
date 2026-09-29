# Build Notes

## Ad-hoc code signing invalidates Accessibility permission on rebuild

This app is ad-hoc signed (`tauri.conf.json`'s bundle identifier is set, but
there is no paid Apple Developer certificate / Team ID behind it). Ad-hoc
signatures are derived from the compiled binary's own content, so any
rebuild that actually changes the binary (a real code change, not a no-op
rebuild) produces a **new code signature** for `SmartSet DJ.app`.

macOS's Accessibility permission (used for live Rekordbox deck detection,
under System Settings → Privacy & Security → Accessibility) is tracked
against that signature. When the signature changes, the old grant can go
stale:

- System Settings will still show "SmartSet DJ" listed with the toggle
  **enabled** — nothing looks wrong.
- But the app is silently running as a different, ungranted identity as far
  as TCC (macOS's permission database) is concerned.
- Live deck detection then fails **silently**: no crash, no error message,
  no permission prompt — both decks just show "Waiting for track..."
  indefinitely, even with tracks loaded and playing in Rekordbox.

Removing and re-adding the entry from the System Settings UI is not
sufficient to fix this — it does not reliably clear the underlying stale
record.

### Fix

After any rebuild, if live deck detection stops working despite
Accessibility showing as enabled:

```bash
tccutil reset Accessibility com.smartsetstudio.app
```

Then relaunch the app fresh from Finder and grant Accessibility access
again when prompted. This fully clears the stale record and forces a
genuine new permission request tied to the current binary.

This will keep happening on future rebuilds until the app is signed with a
real Apple Developer ID (a paid developer account), which gives it a
stable signing identity that doesn't change between builds.

## Known-good environment

Last verified against:

- macOS 26.7 (25G229)
- Rekordbox 7.2.19.0342

Last full health check: 2026-09-28, passed on commit `9eb2dcd`.

If macOS or Rekordbox updates, the first thing to check is Accessibility
permission — it can go stale even without an app rebuild (see above; the
same silent "Waiting for track..." symptom applies):

```bash
tccutil reset Accessibility com.smartsetstudio.app
```

Then relaunch and re-grant when prompted. Once that's confirmed, check that
the deck scrape still returns correct data:

```bash
cd src-tauri/bin && python3 -c "import rekordbox_engine as rb; print(rb.get_deck_state())"
```

(run with a track loaded on at least one deck in Rekordbox - this uses
Terminal's own Accessibility grant, independent of the packaged app's). A
Rekordbox update in particular can change the accessibility tree the scrape
depends on (group 2, static text elements, the BPM-shaped anchor), so this
is the next thing to verify even if permission itself is fine.

## Known issue (unconfirmed, rare): widget can end up a mismatched size after rapid drag-to-move

During stress-testing of the resize-handle reconciliation fix (see git log),
very rapid, repeated drag-to-move attempts on the collapsed widget icon
(many synthetic drags back-to-back with minimal settle time between them)
twice left the widget window at a mismatched size - e.g. the width from one
resize request paired with the height from a different one, rather than a
single consistent (width, height) pair.

This was **not reproduced reliably** even with debug logging added back to
`resize_widget_window` and under slower, smoother drag conditions - it only
showed up twice, both times after a long, fast sequence of resize-handle
drags immediately followed by a drag-to-move. Root cause is unconfirmed.

Suspected mechanism: `handleResizeMouseDown` (in `FloatingWidget.jsx`) adds
`window`-level `mousemove`/`mouseup` listeners for the resize drag, removed
by `handleResizeMouseUp` when a real mouseup arrives. If a mouseup is ever
missed or not delivered (plausible under rapid synthetic-event bursts, and
maybe under real fast trackpad gestures too), that listener pair would leak
and keep firing on a later, unrelated mouse drag - injecting a stray
`resize_widget_window` call computed from stale `startX/startY/startWidth/
startHeight` at the same time the drag-to-move's own hover-triggered resize
call is in flight, which could explain a mismatched result if the two
calls' responses land out of order.

Not chased further since it didn't reproduce under controlled conditions.
If it resurfaces, start by checking whether `resizingRef.current` is ever
non-null immediately before an unrelated drag-to-move, and whether
`handleResizeMouseUp` reliably fires for every `handleResizeMouseDown`
(a `mouseup` that lands outside the window, or a corresponding native drag
session, seem like the likeliest ways to miss it).
