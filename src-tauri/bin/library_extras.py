#!/usr/bin/env python3
"""
Additive library metadata: genre/freshness enrichment and crate (playlist)
browsing for the filter-chip UI.

Standalone module, separately cached from rekordbox_engine.py's
parse_library() — does not import or modify it, and runs its own
independent DB reads.
"""
import os
import json
import time

_CACHE_DIR = os.path.expanduser("~/.smartset_studio")
_METADATA_CACHE_PATH = os.path.join(_CACHE_DIR, "metadata_cache.json")
_CRATES_CACHE_PATH = os.path.join(_CACHE_DIR, "crates_cache.json")
_CACHE_TTL_SECONDS = 1800  # this metadata (genre/rating/play count) doesn't shift minute to minute


def _read_cache(path):
    try:
        if time.time() - os.path.getmtime(path) > _CACHE_TTL_SECONDS:
            return None
        with open(path, "r") as f:
            return json.load(f)
    except Exception:
        return None


def _write_cache(path, data):
    try:
        os.makedirs(_CACHE_DIR, exist_ok=True)
        with open(path, "w") as f:
            json.dump(data, f)
    except Exception:
        pass


def _build_metadata_map_fresh():
    """Title/Artist -> {genre, play_count, date_created, rating}. Genre and
    DJPlayCount/DateCreated are well-populated in this library (see prior
    investigation); ColorName and MyTagNames are not, so they're skipped.
    Rating is included here (rather than harmonic_engine.py doing its own
    separate DB scan) so a single fresh scan serves both freshness/genre
    enrichment and harmonic-engine energy scoring - two independent full
    41k-track scans on the same cache-expiry tick was what made a cold
    chip click take ~12s."""
    try:
        from pyrekordbox import Rekordbox6Database
        db = Rekordbox6Database()
        meta = {}
        for c in db.get_content():
            title = c.Title or ""
            artist = c.Artist.Name if c.Artist else ""
            if not title or not artist:
                continue
            genre = getattr(c, "GenreName", None)
            meta[f"{title} - {artist}"] = {
                "genre": genre if genre else None,
                "play_count": getattr(c, "DJPlayCount", None) or 0,
                "date_created": str(getattr(c, "DateCreated", "") or ""),
                "rating": getattr(c, "Rating", None) or None,
            }
        return meta
    except Exception:
        return {}


def load_metadata_map():
    cached = _read_cache(_METADATA_CACHE_PATH)
    if cached is not None:
        return cached
    meta = _build_metadata_map_fresh()
    _write_cache(_METADATA_CACHE_PATH, meta)
    return meta


def enrich_tracks(tracks):
    """Returns a NEW list of track dicts with genre/play_count/date_created
    merged in where available. Does not mutate the input or touch how
    `tracks` was loaded."""
    meta = load_metadata_map()
    enriched = []
    for t in tracks:
        extra = meta.get(t.get("full_name"), {})
        merged = dict(t)
        merged["genre"] = extra.get("genre")
        merged["play_count"] = extra.get("play_count", 0)
        merged["date_created"] = extra.get("date_created", "")
        merged["rating"] = extra.get("rating")
        enriched.append(merged)
    return enriched


def _build_crates_fresh():
    try:
        from pyrekordbox import Rekordbox6Database
        db = Rekordbox6Database()
        crates = []
        for p in db.get_playlist():
            crates.append({
                "id": str(p.ID),
                "name": p.Name,
                "is_folder": bool(getattr(p, "is_folder", False)),
                "parent_id": str(getattr(p, "ParentID", "root")),
                # Rekordbox's own manual/native ordering of a playlist among
                # its siblings under the same parent - not global, and not
                # alphabetical unless the user sorted that folder that way.
                "seq": p.Seq if p.Seq is not None else 0,
            })
        return crates
    except Exception:
        return []


def list_crates(force_refresh=False):
    """Playlist/folder tree, no per-track queries (cheap: one table read).

    force_refresh mirrors parse_library()'s convention: "Sync Rekordbox
    Library" passes True so a new/renamed/reorganized playlist shows up
    immediately instead of waiting out the cache TTL.
    """
    if not force_refresh:
        cached = _read_cache(_CRATES_CACHE_PATH)
        if cached is not None:
            return cached
    crates = _build_crates_fresh()
    _write_cache(_CRATES_CACHE_PATH, crates)
    return crates


def get_crate_tracks(crate_id):
    """Tracks in a single playlist, in the same shape as parse_library(),
    enriched with genre/freshness. Not cached (opened on demand)."""
    try:
        from pyrekordbox import Rekordbox6Database
        db = Rekordbox6Database()
        playlist = next((p for p in db.get_playlist() if str(p.ID) == str(crate_id)), None)
        if playlist is None:
            return []
        tracks = []
        for c in db.get_playlist_contents(playlist):
            title = c.Title or ""
            # An untagged Artist in Rekordbox used to silently drop the whole
            # track from the crate - fall back to a placeholder instead so
            # it stays in counts, Harmonic/BPM matching, and every pool.
            artist = (c.Artist.Name if c.Artist else "") or "Unknown Artist"
            bpm_raw = c.BPM or 0
            key = c.Key.ScaleName if c.Key else "N/A"
            if title:
                tracks.append({
                    "title": title,
                    "artist": artist,
                    "bpm": round(bpm_raw / 100.0, 1),
                    "key": key,
                    "full_name": f"{title} - {artist}",
                })
        return enrich_tracks(tracks)
    except Exception:
        return []
