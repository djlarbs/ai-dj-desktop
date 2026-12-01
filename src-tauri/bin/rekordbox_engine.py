#!/usr/bin/env python3
import os
import re
import sys
import json
import time
import random
import datetime
import subprocess

import harmonic_engine
import library_extras

_CACHE_DIR = os.path.expanduser("~/.smartset_studio")
_CACHE_PATH = os.path.join(_CACHE_DIR, "library_cache.json")
_CACHE_TTL_SECONDS = 300  # library rarely changes mid-set; avoid a DB/XML reparse on every live poll

# Same ~200KB front-trim cap as main.rs's crash.log, so a run of repeated
# DB failures (or a user leaving the app running for weeks) can't grow this
# forever - see _log_engine_error below.
_ENGINE_LOG_PATH = os.path.join(_CACHE_DIR, "engine.log")
_ENGINE_LOG_MAX_BYTES = 200 * 1024


def _log_engine_error(exc):
    try:
        os.makedirs(_CACHE_DIR, exist_ok=True)
        line = f"[{datetime.datetime.now().isoformat()}] {type(exc).__name__}: {exc}\n"
        existing = ""
        if os.path.exists(_ENGINE_LOG_PATH):
            with open(_ENGINE_LOG_PATH, "r") as f:
                existing = f.read()
        existing += line
        if len(existing) > _ENGINE_LOG_MAX_BYTES:
            drop_from = len(existing) - _ENGINE_LOG_MAX_BYTES
            keep_from = existing.find("\n", drop_from)
            existing = existing[keep_from + 1:] if keep_from != -1 else existing[drop_from:]
        with open(_ENGINE_LOG_PATH, "w") as f:
            f.write(existing)
    except Exception:
        pass

# --- TEMPORARY diagnostic for the maximize/deck-detection bug ---------------
# Flip this to False (or delete this whole block plus its call site and
# _log_deck_debug/_WINDOW_STATE_SCRIPT below) once the bug is captured and
# fixed - this is not meant to stay on permanently.
_DECK_DEBUG_LOG_ENABLED = False
_DECK_DEBUG_LOG_PATH = os.path.join(_CACHE_DIR, "deck_debug.log")
# -----------------------------------------------------------------------------


def _read_library_cache():
    try:
        if time.time() - os.path.getmtime(_CACHE_PATH) > _CACHE_TTL_SECONDS:
            return None
        with open(_CACHE_PATH, "r") as f:
            return json.load(f)
    except Exception:
        return None


def _write_library_cache(tracks):
    try:
        os.makedirs(_CACHE_DIR, exist_ok=True)
        with open(_CACHE_PATH, "w") as f:
            json.dump(tracks, f)
    except Exception:
        pass


def parse_library(force_refresh=False):
    if not force_refresh:
        cached = _read_library_cache()
        if cached is not None:
            return cached

    tracks = _parse_library_fresh()
    _write_library_cache(tracks)
    return tracks


def _parse_library_fresh():
    try:
        from pyrekordbox import Rekordbox6Database
        from pyrekordbox.db6.tables import DjmdContent
        from sqlalchemy.orm import joinedload
        db = Rekordbox6Database()
        tracks = []
        # get_content() returns a live SQLAlchemy Query, and Artist/Key are
        # lazy-loaded relationships by default - iterating 41k+ rows without
        # this was firing one extra SELECT per row per relationship (~2.4s on
        # Artist alone, ~0.2s on Key, measured directly). joinedload collapses
        # that into the single query below.
        query = db.get_content().options(joinedload(DjmdContent.Artist), joinedload(DjmdContent.Key))
        for content in query:
            # An untagged Title or Artist in Rekordbox used to silently drop
            # the whole track (Title) or misrepresent it (Artist) - fall back
            # to a placeholder for both, the same way, so a real, analyzed
            # track (confirmed via its file path/BPM/key - not a ghost row)
            # stays in counts, Harmonic/BPM matching, and every pool instead
            # of vanishing.
            title = content.Title or "Untitled"
            artist = (content.Artist.Name if content.Artist else "") or "Unknown Artist"
            bpm_raw = content.BPM or 0
            key = content.Key.ScaleName if content.Key else "N/A"
            tracks.append({
                "title": title,
                "artist": artist,
                "bpm": round(bpm_raw / 100.0, 1),
                "key": key,
                "full_name": f"{title} - {artist}",
            })
        return tracks
    except Exception as e:
        _log_engine_error(e)
        return _parse_xml_fallback()


def _parse_xml_fallback():
    import xml.etree.ElementTree as ET
    candidate_paths = [
        os.path.expanduser("~/Desktop/rekordbox.xml"),
        os.path.expanduser("~/Documents/rekordbox.xml"),
        os.path.expanduser("~/Library/Pioneer/rekordbox/rekordbox.xml"),
    ]
    xml_path = next((p for p in candidate_paths if os.path.exists(p)), None)
    if not xml_path:
        return []
    try:
        tree = ET.parse(xml_path)
        collection = tree.getroot().find("COLLECTION")
        if collection is None:
            return []
        tracks = []
        for track in collection.findall("TRACK"):
            title = track.attrib.get("Name", "") or "Untitled"
            artist = track.attrib.get("Artist", "") or "Unknown Artist"
            bpm = float(track.attrib.get("AverageBpm", 0.0))
            key = track.attrib.get("Tonality", "N/A")
            tracks.append({
                "title": title,
                "artist": artist,
                "bpm": round(bpm, 1),
                "key": key,
                "full_name": f"{title} - {artist}",
            })
        return tracks
    except Exception:
        return []


_DISCOVER_SCRIPT = r'''
tell application "System Events"
    if not (exists process "rekordbox") then return "NOT_RUNNING"
    tell process "rekordbox"
        try
            set win to window 1
            set allTexts to entire contents of win whose class is static text
        on error
            return "NO_ELEMENTS"
        end try
        set out to ""
        repeat with t in allTexts
            try
                set tVal to (value of t) as string
                set tPos to position of t
                set tSize to size of t
                set out to out & tVal & "\t" & (item 1 of tPos) & "," & (item 2 of tPos) & "\t" & (item 1 of tSize) & "," & (item 2 of tSize) & "\n"
            end try
        end repeat
        return out
    end tell
end tell
'''

_GROUP2_SCRIPT = r'''
tell application "System Events"
    if not (exists process "rekordbox") then return "NOT_RUNNING"
    tell process "rekordbox"
        try
            set g to group 2 of window 1
            set allVals to value of every static text of g
        on error
            return "NO_ELEMENTS"
        end try
        set outVals to {}
        repeat with v in allVals
            try
                set end of outVals to (v as string)
            on error
                set end of outVals to ""
            end try
        end repeat
        set AppleScript's text item delimiters to (ASCII character 31)
        set valsStr to outVals as string
        set AppleScript's text item delimiters to ""

        -- Positions are only used to tell Deck 1 apart from Deck 2 when
        -- assigning a track to its physical slot - best-effort, in its own
        -- try block, so a failure here (e.g. Rekordbox's window briefly
        -- unreadable during a resize/Space change) still lets the value
        -- read above go through instead of discarding it entirely, which
        -- is what happened when both queries shared one try/on-error.
        try
            set allPos to position of every static text of g
            set gPos to position of g
            set gSize to size of g
            set outXs to {}
            repeat with p in allPos
                set end of outXs to (item 1 of p as string)
            end repeat
            set AppleScript's text item delimiters to (ASCII character 31)
            set xsStr to outXs as string
            set AppleScript's text item delimiters to ""
            set boundsStr to (item 1 of gPos as string) & "," & (item 1 of gSize as string)
        on error
            set xsStr to ""
            set boundsStr to ""
        end try

        return valsStr & (ASCII character 30) & xsStr & (ASCII character 30) & boundsStr
    end tell
end tell
'''

_BPM_RE = re.compile(r"^\d{2,3}\.\d{2}$")

# Rekordbox's own mixer channel strip exposes a second, unrelated BPM-shaped
# readout near each deck's MUTE button and pitch-bend display (e.g. "91.45"
# next to "MUTE"/"MUTE", or "93.01" next to "±10") that matches _BPM_RE
# just like the real per-track BPM next to the title/artist. The backward
# scan in get_deck_state() treats every BPM-shaped match in the flat values
# list as a possible deck anchor with no check on what it lands on, so those
# channel-strip readouts get walked backward into and misread as
# ("title", "artist") = ("MUTE", "MUTE") or ("91.45", "±10") - and since
# slot assignment there keeps whichever match lands last in scan order, the
# bogus channel-strip anchor (which is later in the traversal) clobbers the
# real title. A real title/artist is never itself BPM- or pitch/percent-
# shaped and never exactly one of Rekordbox's own short control-button
# labels, so anchors whose backward-scanned fields match those shapes are
# rejected outright rather than accepted as a (mis-titled) deck.
_NON_TITLE_LABELS = {
    "mute", "cue", "sync", "on", "off", "loop", "master", "link", "quantize",
    "%", "±",
}
_PITCH_OR_PERCENT_RE = re.compile(r"^(?=.*[%±+\-])[±+\-]?\d+(\.\d+)?%?$")


def _looks_like_title_text(s):
    if not s:
        return True
    if s.lower() in _NON_TITLE_LABELS:
        return False
    if _BPM_RE.match(s) or _PITCH_OR_PERCENT_RE.match(s):
        return False
    # Rekordbox's hot-cue grid exposes 16 single-letter pad labels (A-P) per
    # deck as their own static-text elements, same as MUTE/CUE above - and a
    # channel-strip live BPM readout (see this module's docstring on that
    # anchor) can land next to one of these instead of MUTE, backward-scanned
    # into e.g. ("title", "artist") = ("L", "P") the same way "MUTE"/"MUTE"
    # was before the fix above (confirmed via direct reproduction: Deck 1
    # stuck showing exactly that pair regardless of the real track loaded,
    # because this false anchor's x-position landed in the same half as the
    # real one and won the last-in-scan-order slot assignment). Checking
    # alphabetic specifically (not any single character) keeps this targeted
    # at that shape - a track whose title happens to be a single digit isn't
    # the failure mode here, so it isn't rejected.
    if len(s) == 1 and s.isalpha():
        return False
    return True


def _run_osascript(script, timeout=1.2):
    try:
        res = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True, text=True, timeout=timeout,
        )
        return res.stdout.strip()
    except subprocess.TimeoutExpired:
        return "TIMEOUT"
    except Exception:
        return ""


def discover_ui():
    print(_run_osascript(_DISCOVER_SCRIPT, timeout=3))


# TEMPORARY diagnostic - see _DECK_DEBUG_LOG_ENABLED above.
_WINDOW_STATE_SCRIPT = r'''
tell application "System Events"
    set frontApp to "?"
    try
        set frontApp to name of first application process whose frontmost is true
    end try
    set winInfo to "NO_WINDOW"
    try
        set win to window 1 of process "SmartSetStudio"
        set winSize to size of win
        set winInfo to (item 1 of winSize as string) & "," & (item 2 of winSize as string)
    end try
    return frontApp & "|" & winInfo
end tell
'''


def _log_deck_debug(vals_part, xs_part, bounds_part, fallback_used, result):
    """TEMPORARY diagnostic for the maximize/deck-detection bug. Writes one
    JSON line per poll to _DECK_DEBUG_LOG_PATH: timestamp, the values and
    position/bounds AppleScript output kept separate (they're two
    independent try blocks now), whether encounter-order fallback was used,
    the parsed result, and SmartSet Studio's own frontmost/window-size state
    at that moment - to see if any of this correlates with the bug even
    though nothing currently reacts to window state. Wrapped so a logging
    failure can never break real detection, and does one extra lightweight
    osascript call (~tens of ms) - negligible against the 2s poll interval.
    """
    if not _DECK_DEBUG_LOG_ENABLED:
        return
    try:
        window_state = _run_osascript(_WINDOW_STATE_SCRIPT, timeout=1)
        with open(_DECK_DEBUG_LOG_PATH, "a") as f:
            f.write(json.dumps({
                "ts": datetime.datetime.now().isoformat(),
                "window_state": window_state,
                "raw_values": vals_part,
                "raw_positions": xs_part,
                "raw_bounds": bounds_part,
                "fallback_used": fallback_used,
                "result": result,
            }) + "\n")
    except Exception:
        pass


def get_deck_state():
    raw = _run_osascript(_GROUP2_SCRIPT, timeout=2)
    if raw in ("NOT_RUNNING", "NO_ELEMENTS", "TIMEOUT", ""):
        result = {"decks": [], "status": raw or "ERROR"}
        _log_deck_debug(raw, "", "", None, result)
        return result

    # Deck 1's fields always render in the left half of group 2, Deck 2's in
    # the right half (confirmed directly against a live session: Deck 1's
    # title/BPM sit around x=64-228, Deck 2's around x=876-1040, against a
    # group width of ~1512). Previously a deck was assigned by the ORDER its
    # BPM text happened to be encountered in the scan, which is only correct
    # when both decks have a track - with only Deck 2 loaded, its lone BPM
    # match was always the first one found and so always mislabeled as
    # Deck 1. Using each match's actual x-position against the group's own
    # midpoint fixes that while leaving the two-decks-loaded case identical
    # (left still naturally sorts before right).
    #
    # The values section is always present and reliable (its own try block
    # in the AppleScript above); the position/bounds sections are
    # best-effort and can come back empty on their own if that query failed
    # independently - parsed as a separate step below so a broken position
    # read degrades to encounter-order assignment instead of discarding the
    # value data entirely, which is what happened when both queries shared
    # one AppleScript try/on-error block.
    try:
        vals_part, xs_part, bounds_part = raw.split("\x1e")
    except ValueError:
        vals_part, xs_part, bounds_part = raw, "", ""
    values = vals_part.split("\x1f")

    x_positions, midpoint = None, None
    try:
        if xs_part and bounds_part:
            x_positions = [float(x) for x in xs_part.split("\x1f")]
            gx, gwidth = (float(b) for b in bounds_part.split(","))
            midpoint = gx + gwidth / 2
    except Exception:
        x_positions, midpoint = None, None

    found = []  # (x_position_or_None, deck_dict), in scan order
    for i, v in enumerate(values):
        if _BPM_RE.match(v.strip()):
            bpm = float(v.strip())
            # walk backward past any blanks to find artist, then title
            j = i - 1
            while j >= 0 and values[j].strip() == "":
                j -= 1
            artist = values[j].strip() if j >= 0 else ""
            j -= 1
            while j >= 0 and values[j].strip() == "":
                j -= 1
            title = values[j].strip() if j >= 0 else ""
            key = values[i + 1].strip() if i + 1 < len(values) else ""
            if (
                title
                and title != "Not Loaded."
                and _looks_like_title_text(title)
                and _looks_like_title_text(artist)
            ):
                x = x_positions[i] if x_positions is not None and i < len(x_positions) else None
                found.append((x, {"title": title, "artist": artist, "bpm": bpm, "key": key}))

    position_based = midpoint is not None and all(x is not None for x, _ in found)
    if position_based:
        slots = [None, None]
        for x, deck in found:
            slots[0 if x < midpoint else 1] = deck
        # deck_number is the TRUE physical deck (1 or 2), independent of how
        # many decks are populated - the frontend uses this for the Deck
        # 1/Deck 2 display instead of raw array position, since the array
        # itself stays a compact list (unchanged shape) for every other
        # consumer - recommendations, transition hints, session history -
        # that only ever wanted "whichever deck(s) are playing", not which
        # physical slot they're in.
        decks = []
        for idx, d in enumerate(slots):
            if d is not None:
                d["deck_number"] = idx + 1
                decks.append(d)
    else:
        decks = [deck for _, deck in found]
        for idx, d in enumerate(decks):
            d["deck_number"] = idx + 1

    result = {"decks": decks, "status": "OK"}
    _log_deck_debug(vals_part, xs_part, bounds_part, not position_based, result)
    return result


def get_live_payload():
    library = parse_library()
    state = get_deck_state()
    decks = state.get("decks", [])

    loaded_names = {f"{d['title']} - {d['artist']}" for d in decks}
    recommendations = harmonic_engine.recommend_for_decks(
        decks, library, exclude_names=loaded_names, limit=8
    )

    return {
        "success": True,
        "decks": decks,
        "deck_status": state.get("status"),
        "recommendations": recommendations or library[:5],
    }


def _transition_hint(reference, candidate):
    """
    Small descriptive tag derived purely from data the scoring already
    computes (camelot_score, BPM delta, genre) - no new data sources, no
    change to the scoring formulas themselves.
    """
    if not reference:
        return None
    key_score = harmonic_engine.camelot_score(reference.get("key"), candidate.get("key"))
    if key_score <= 0:
        return None
    bpm_diff = abs((reference.get("bpm") or 0) - (candidate.get("bpm") or 0))
    if key_score >= 0.8 and bpm_diff <= 3:
        return "Smooth blend"
    ref_genre = reference.get("genre")
    cand_genre = candidate.get("genre")
    if ref_genre and cand_genre and ref_genre != cand_genre:
        return "Genre switch"
    return "Energy jump"


def _with_transition_hints(tracks, decks):
    reference = decks[0] if decks else None
    for t in tracks:
        t["transition_hint"] = _transition_hint(reference, t)
    return tracks


def _resolve_deck_state(decks_override):
    """decks_override: a JSON-array string of the frontend's own already-
    polled deck state, sent only once its live poll has confirmed at least
    one fresh read (see decksReadyRef in App.jsx/FloatingWidget.jsx) - so an
    explicit empty list ("[]", genuinely no track loaded) is trusted same as
    a non-empty one. None/absent means "not confirmed fresh yet", which
    falls back to the same fresh get_deck_state() AppleScript call this
    always made before decks_override existed - never silently assumes no
    decks are loaded when we simply don't know yet.

    Cuts get_deck_state()'s ~250ms AppleScript round-trip (measured as the
    single largest cost in a chip click, and one that gets ~2x slower under
    concurrent polling from the other window - see BUILD_NOTES-adjacent perf
    investigation) whenever the caller already has a good answer.
    """
    if decks_override:
        try:
            decks = json.loads(decks_override)
            if isinstance(decks, list):
                return decks, "OK"
        except Exception:
            pass
    state = get_deck_state()
    return state.get("decks", []), state.get("status")


def get_track_view(mode, crate_id=None, limit=20, exclude=None, crowd_mode=None, crate_filter=None, decks_override=None, target_deck=None):
    """
    Powers the filter-chip row (item 3): Harmonic Match / BPM Match / Fresh /
    Curveball / Crates / Randomize / +7 Energy Boost. Purely additive - built
    on top of the existing parse_library()/get_deck_state(), doesn't change
    either.

    limit: how many ranked results to return (just a truncation point - the
    scoring/ranking in harmonic_engine is unchanged).
    exclude: full_names to skip. The frontend sends different sets per mode:
    for fresh/curveball/random/energy_boost it's session "recently suggested/
    played" tracks (anti-repetition); for every mode it also always includes
    the user's explicitly "avoided" tracks, since dismissing a suggestion
    means never resurface it regardless of mode.
    crowd_mode: 'building' | 'peak' | 'cooling' | None - biases the BPM
    target/window already used by harmonic_engine's existing formulas. Not
    used by energy_boost - it has its own Deck 1/Deck 2 toggle instead.
    decks_override: see _resolve_deck_state above.
    target_deck: 1 or 2 - which loaded deck's key to compute the '+7 Energy
    Boost' relationship against (energy_boost mode only; ignored elsewhere).
    """
    exclude_set = set(exclude or [])

    if mode == "crates":
        if crate_id:
            crate_tracks = library_extras.get_crate_tracks(crate_id)
            decks, _ = _resolve_deck_state(decks_override)
            # crate_filter scopes the SAME harmonic_engine scoring used by the
            # main Harmonic/BPM chips to just this crate's tracks, instead of
            # the whole library - no scoring logic duplicated or changed.
            if crate_filter == "harmonic":
                tracks = harmonic_engine.recommend_for_decks(decks, crate_tracks, exclude_names=exclude_set, limit=limit, crowd_mode=crowd_mode)
            elif crate_filter == "bpm":
                tracks = harmonic_engine.recommend_bpm_only(decks, crate_tracks, exclude_names=exclude_set, limit=limit, crowd_mode=crowd_mode)
            else:
                # Unfiltered crate browsing shows the playlist's literal,
                # complete contents (matching Rekordbox's own count) rather
                # than the user-facing result-count limit, which only makes
                # sense for a curated/ranked subset like Harmonic/BPM Match.
                tracks = [t for t in crate_tracks if t.get("full_name") not in exclude_set]
            # The crate's true total size, independent of any crate_filter's
            # own limit/scoring - this is what the header count should show
            # ("LATIN POP (250)"), matching Rekordbox's own playlist size
            # rather than however many of the (possibly filtered/limited)
            # results happen to be in `tracks` above.
            return {"success": True, "mode": mode, "tracks": _with_transition_hints(tracks, decks), "crate_total": len(crate_tracks)}
        return {"success": True, "mode": mode, "crates": library_extras.list_crates()}

    library = library_extras.enrich_tracks(parse_library())

    if mode == "fresh":
        decks, _ = _resolve_deck_state(decks_override)
        pool = [t for t in library if t.get("full_name") not in exclude_set]
        tracks = sorted(pool, key=lambda t: t.get("date_created") or "", reverse=True)
        tracks.sort(key=lambda t: t.get("play_count", 0) or 0)
        return {"success": True, "mode": mode, "tracks": _with_transition_hints(tracks[:limit], decks)}

    if mode == "random":
        decks, _ = _resolve_deck_state(decks_override)
        pool = [t for t in library if t.get("full_name") not in exclude_set]
        random.shuffle(pool)
        return {"success": True, "mode": mode, "tracks": _with_transition_hints(pool[:limit], decks)}

    decks, deck_status = _resolve_deck_state(decks_override)
    loaded_names = {f"{d['title']} - {d['artist']}" for d in decks}

    if mode == "harmonic":
        tracks = harmonic_engine.recommend_for_decks(decks, library, exclude_names=loaded_names | exclude_set, limit=limit, crowd_mode=crowd_mode)
        return {"success": True, "mode": mode, "tracks": _with_transition_hints(tracks, decks), "deck_status": deck_status}

    if mode == "bpm":
        tracks = harmonic_engine.recommend_bpm_only(decks, library, exclude_names=loaded_names | exclude_set, limit=limit, crowd_mode=crowd_mode)
        return {"success": True, "mode": mode, "tracks": _with_transition_hints(tracks, decks), "deck_status": deck_status}

    if mode == "curveball":
        tracks = harmonic_engine.curveball_pick(decks, library, exclude_names=loaded_names | exclude_set, count=limit, crowd_mode=crowd_mode)
        return {"success": True, "mode": mode, "tracks": _with_transition_hints(tracks, decks), "deck_status": deck_status}

    if mode == "energy_boost":
        try:
            deck_num = int(target_deck) if target_deck not in (None, "") else 1
        except (TypeError, ValueError):
            deck_num = 1
        reference = next((d for d in decks if d.get("deck_number") == deck_num), None)
        tracks = harmonic_engine.energy_boost_matches(reference, library, exclude_names=loaded_names | exclude_set, limit=limit) if reference else []
        # Deliberately not routed through _with_transition_hints (which uses
        # the existing camelot_score-based "Smooth blend"/"Energy jump"/
        # "Genre switch" tags) - camelot_score doesn't recognize the +7
        # relationship (see harmonic_engine.energy_boost_target's docstring),
        # so every one of these results would score 0 there and get no tag
        # at all. A fixed, distinct label instead of reusing "Energy jump"
        # (a different, BPM/genre-driven tag used elsewhere) makes it clear
        # why each track is actually here.
        for t in tracks:
            t["transition_hint"] = "Energy Boost"
        return {"success": True, "mode": mode, "tracks": tracks, "deck_status": deck_status, "target_deck": deck_num}

    return {"success": False, "error": f"unknown mode: {mode}"}


if __name__ == "__main__":
    try:
        if len(sys.argv) > 1 and sys.argv[1] == "--discover":
            discover_ui()
        elif len(sys.argv) > 1 and sys.argv[1] == "--live":
            print(json.dumps(get_live_payload()))
        elif len(sys.argv) > 1 and sys.argv[1] == "--view":
            view_mode = sys.argv[2] if len(sys.argv) > 2 else "harmonic"
            view_crate_id = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else None
            view_limit = int(sys.argv[4]) if len(sys.argv) > 4 and sys.argv[4] else 20
            view_exclude = json.loads(sys.argv[5]) if len(sys.argv) > 5 and sys.argv[5] else []
            view_crowd_mode = sys.argv[6] if len(sys.argv) > 6 and sys.argv[6] else None
            view_crate_filter = sys.argv[7] if len(sys.argv) > 7 and sys.argv[7] else None
            view_decks = sys.argv[8] if len(sys.argv) > 8 and sys.argv[8] else None
            view_target_deck = sys.argv[9] if len(sys.argv) > 9 and sys.argv[9] else None
            print(json.dumps(get_track_view(view_mode, view_crate_id, view_limit, view_exclude, view_crowd_mode, view_crate_filter, view_decks, view_target_deck)))
        else:
            fresh_tracks = parse_library(force_refresh=True)
            # "Sync Rekordbox Library" is the one user-facing action meant to
            # mean "re-read everything live" - refresh the Crates folder/
            # playlist structure's cache the same click, not just tracks.
            library_extras.list_crates(force_refresh=True)
            print(json.dumps({"success": True, "tracks": fresh_tracks}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
