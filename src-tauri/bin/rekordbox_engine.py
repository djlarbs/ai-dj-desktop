#!/usr/bin/env python3
import os
import re
import sys
import json
import time
import random
import subprocess

import harmonic_engine
import library_extras
import trending

_CACHE_DIR = os.path.expanduser("~/.smartset_studio")
_CACHE_PATH = os.path.join(_CACHE_DIR, "library_cache.json")
_CACHE_TTL_SECONDS = 300  # library rarely changes mid-set; avoid a DB/XML reparse on every live poll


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
        db = Rekordbox6Database()
        tracks = []
        for content in db.get_content():
            title = content.Title or ""
            artist = content.Artist.Name if content.Artist else ""
            bpm_raw = content.BPM or 0
            key = content.Key.ScaleName if content.Key else "N/A"
            if title and artist:
                tracks.append({
                    "title": title,
                    "artist": artist,
                    "bpm": round(bpm_raw / 100.0, 1),
                    "key": key,
                    "full_name": f"{title} - {artist}",
                })
        return tracks
    except Exception:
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
            title = track.attrib.get("Name", "")
            artist = track.attrib.get("Artist", "")
            bpm = float(track.attrib.get("AverageBpm", 0.0))
            key = track.attrib.get("Tonality", "N/A")
            if title and artist:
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
        set outList to {}
        repeat with v in allVals
            try
                set end of outList to (v as string)
            on error
                set end of outList to ""
            end try
        end repeat
        set AppleScript's text item delimiters to (ASCII character 31)
        set outStr to outList as string
        set AppleScript's text item delimiters to ""
        return outStr
    end tell
end tell
'''

_BPM_RE = re.compile(r"^\d{2,3}\.\d{2}$")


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


def get_deck_state():
    raw = _run_osascript(_GROUP2_SCRIPT, timeout=2)
    if raw in ("NOT_RUNNING", "NO_ELEMENTS", "TIMEOUT", ""):
        return {"decks": [], "status": raw or "ERROR"}

    values = raw.split("\x1f")
    decks = []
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
            if title and title != "Not Loaded.":
                decks.append({"title": title, "artist": artist, "bpm": bpm, "key": key})
    return {"decks": decks, "status": "OK"}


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


def get_track_view(mode, crate_id=None, limit=20, exclude=None):
    """
    Powers the filter-chip row (item 3): Harmonic Match / BPM Match / Fresh /
    Curveball / Crates / Randomize. Purely additive - built on top of the
    existing parse_library()/get_deck_state(), doesn't change either.

    limit: how many ranked results to return (just a truncation point - the
    scoring/ranking in harmonic_engine is unchanged).
    exclude: full_names to skip, used only by the "variety" modes (fresh/
    curveball/random) for session-level anti-repetition; harmonic/bpm
    intentionally ignore it so they keep surfacing the true best match.
    """
    exclude_set = set(exclude or [])

    if mode == "crates":
        if crate_id:
            return {"success": True, "mode": mode, "tracks": library_extras.get_crate_tracks(crate_id)[:limit]}
        return {"success": True, "mode": mode, "crates": library_extras.list_crates()}

    library = library_extras.enrich_tracks(parse_library())

    if mode == "fresh":
        pool = [t for t in library if t.get("full_name") not in exclude_set]
        tracks = sorted(pool, key=lambda t: t.get("date_created") or "", reverse=True)
        tracks.sort(key=lambda t: t.get("play_count", 0) or 0)
        return {"success": True, "mode": mode, "tracks": tracks[:limit]}

    if mode == "random":
        pool = [t for t in library if t.get("full_name") not in exclude_set]
        random.shuffle(pool)
        return {"success": True, "mode": mode, "tracks": pool[:limit]}

    state = get_deck_state()
    decks = state.get("decks", [])
    loaded_names = {f"{d['title']} - {d['artist']}" for d in decks}

    if mode == "harmonic":
        tracks = harmonic_engine.recommend_for_decks(decks, library, exclude_names=loaded_names, limit=limit)
        return {"success": True, "mode": mode, "tracks": tracks, "deck_status": state.get("status")}

    if mode == "bpm":
        tracks = harmonic_engine.recommend_bpm_only(decks, library, exclude_names=loaded_names, limit=limit)
        return {"success": True, "mode": mode, "tracks": tracks, "deck_status": state.get("status")}

    if mode == "curveball":
        tracks = harmonic_engine.curveball_pick(decks, library, exclude_names=loaded_names | exclude_set, count=limit)
        return {"success": True, "mode": mode, "tracks": tracks, "deck_status": state.get("status")}

    return {"success": False, "error": f"unknown mode: {mode}"}


def get_trending_for(tracks_json):
    """
    Opt-in, supplementary Spotify popularity lookup for a small track list
    (whatever's currently on screen) - separate from get_track_view so a
    slow/absent network call never blocks the harmonic/BPM engine.
    """
    try:
        tracks = json.loads(tracks_json)
    except Exception:
        return {"success": False, "error": "invalid tracks payload"}
    if not trending.has_spotify_credentials():
        return {"success": True, "available": False, "trending": {}}
    return {"success": True, "available": True, "trending": trending.get_trending(tracks)}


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
            print(json.dumps(get_track_view(view_mode, view_crate_id, view_limit, view_exclude)))
        elif len(sys.argv) > 1 and sys.argv[1] == "--trending":
            print(json.dumps(get_trending_for(sys.argv[2] if len(sys.argv) > 2 else "[]")))
        else:
            print(json.dumps({"success": True, "tracks": parse_library(force_refresh=True)}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
