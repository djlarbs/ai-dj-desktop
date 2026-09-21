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
