#!/usr/bin/env python3
"""
Supplementary "trending" signal via Spotify's catalog search.

Standalone/additive: no other module imports this, and it doesn't touch
deck-detection or parse_library. Popularity is a secondary "other DJs are
playing this" signal layered next to the key/BPM harmonic engine, not a
replacement for it - Spotify's /recommendations and /audio-features
endpoints are permanently deprecated for apps created after 2024-11-27
(403 for new apps), so only /v1/search is used here, for track lookup and
popularity alone. No key/BPM/energy audio-analysis data exists on Spotify
for new apps anymore.

Credentials are read from ~/.smartset_studio/credentials.env (outside the
git repo entirely, never committed), not from any file in this project.
Expected content:
    SPOTIFY_CLIENT_ID=...
    SPOTIFY_CLIENT_SECRET=...
"""
import os
import json
import time
import base64
import urllib.request
import urllib.parse

_CRED_PATH = os.path.expanduser("~/.smartset_studio/credentials.env")
_TOKEN_CACHE_PATH = os.path.expanduser("~/.smartset_studio/spotify_token_cache.json")
_TRENDING_CACHE_PATH = os.path.expanduser("~/.smartset_studio/trending_cache.json")
_TRENDING_CACHE_TTL_SECONDS = 60 * 60 * 24  # popularity doesn't shift minute to minute


def _read_json(path):
    try:
        with open(path, "r") as f:
            return json.load(f)
    except Exception:
        return None


def _write_json(path, data):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w") as f:
            json.dump(data, f)
    except Exception:
        pass


def _load_credentials():
    creds = {}
    try:
        with open(_CRED_PATH, "r") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                creds[k.strip()] = v.strip()
    except Exception:
        pass
    return creds


def has_spotify_credentials():
    creds = _load_credentials()
    return bool(creds.get("SPOTIFY_CLIENT_ID") and creds.get("SPOTIFY_CLIENT_SECRET"))


def _get_spotify_token():
    cached = _read_json(_TOKEN_CACHE_PATH)
    if cached and cached.get("expires_at", 0) > time.time():
        return cached["access_token"]

    creds = _load_credentials()
    client_id = creds.get("SPOTIFY_CLIENT_ID")
    client_secret = creds.get("SPOTIFY_CLIENT_SECRET")
    if not client_id or not client_secret:
        return None

    auth = base64.b64encode(f"{client_id}:{client_secret}".encode()).decode()
    req = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=urllib.parse.urlencode({"grant_type": "client_credentials"}).encode(),
        headers={
            "Authorization": f"Basic {auth}",
            "Content-Type": "application/x-www-form-urlencoded",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read())
        token = data["access_token"]
        expires_in = data.get("expires_in", 3600)
        _write_json(_TOKEN_CACHE_PATH, {
            "access_token": token,
            "expires_at": time.time() + expires_in - 60,
        })
        return token
    except Exception:
        return None


def _spotify_search_one(title, artist, token):
    q = urllib.parse.quote(f"track:{title} artist:{artist}")
    url = f"https://api.spotify.com/v1/search?q={q}&type=track&limit=1"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            data = json.loads(resp.read())
        items = data.get("tracks", {}).get("items", [])
        if not items:
            return None
        t = items[0]
        return {
            "popularity": t.get("popularity"),
            "spotify_url": (t.get("external_urls") or {}).get("spotify"),
        }
    except Exception:
        return None


def get_trending(tracks):
    """
    tracks: list of {title, artist, full_name, ...}. Returns a dict keyed by
    full_name -> {popularity, spotify_url} for whichever tracks were found.
    Missing credentials or a failed lookup just means that track is absent
    from the result - never raises, never blocks the harmonic/BPM engine.
    """
    if not has_spotify_credentials():
        return {}

    cache = _read_json(_TRENDING_CACHE_PATH) or {}
    now = time.time()
    token = None
    result = {}

    for t in tracks:
        name = t.get("full_name")
        if not name:
            continue
        cached = cache.get(name)
        if cached and now - cached.get("_cached_at", 0) < _TRENDING_CACHE_TTL_SECONDS:
            if cached.get("popularity") is not None:
                result[name] = {"popularity": cached["popularity"], "spotify_url": cached.get("spotify_url")}
            continue

        if token is None:
            token = _get_spotify_token()
            if token is None:
                break

        hit = _spotify_search_one(t.get("title", ""), t.get("artist", ""), token)
        cache[name] = {**(hit or {}), "_cached_at": now}
        if hit:
            result[name] = hit

    _write_json(_TRENDING_CACHE_PATH, cache)
    return result
