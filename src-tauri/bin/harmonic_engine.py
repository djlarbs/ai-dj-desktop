#!/usr/bin/env python3
"""
Harmonic/energy track-matching engine.

Scores candidate tracks against a reference (a loaded deck) using:
  - Camelot Wheel key compatibility
  - BPM closeness
  - Energy proxy (Rekordbox star Rating; there is no real Energy field
    or Color-tag usage in this library)

This module is intentionally standalone: it does not import or modify
rekordbox_engine.py's deck-detection (_GROUP2_SCRIPT / get_deck_state)
or library-loading (parse_library) code paths. Rating data comes from
library_extras.load_metadata_map() rather than its own DB connection -
two independent full-library scans landing on the same cache-expiry
tick was making a cold chip click take ~12s.
"""
import re
import random

import library_extras

_CAMELOT_RE = re.compile(r"^\s*(\d{1,2})\s*([AB])\s*$", re.IGNORECASE)

KEY_WEIGHT = 0.55
BPM_WEIGHT = 0.35
ENERGY_WEIGHT = 0.10

BPM_MAX_DIFF = 16.0  # BPM delta beyond which bpm_score bottoms out at 0

# Crowd-read ("vibe check") bias: shifts the BPM target and widens/narrows
# the matching window fed into the existing bpm_score()/camelot_score()
# formulas below - it does not change those formulas themselves. None/
# unrecognized crowd_mode always resolves to a 0-shift, 1.0x-window neutral
# default, so behavior is identical to before this feature existed.
CROWD_BPM_SHIFT = {"building": 6.0, "peak": 0.0, "cooling": -6.0}
CROWD_BPM_WINDOW_SCALE = {"building": 1.5, "peak": 0.6, "cooling": 1.3}
# Curveball's "how wild can a wildcard be" cap, in BPM. None = uncapped
# (original behavior). Peak keeps even its wildcards close to normal;
# Building allows much bigger swings.
CROWD_CURVEBALL_MAX_DELTA = {"building": None, "peak": 22.0, "cooling": 40.0}


def _crowd_bpm_target(bpm, crowd_mode):
    if not bpm:
        return bpm
    return bpm + CROWD_BPM_SHIFT.get(crowd_mode, 0.0)


def _crowd_bpm_window(crowd_mode):
    return BPM_MAX_DIFF * CROWD_BPM_WINDOW_SCALE.get(crowd_mode, 1.0)


def parse_camelot(key):
    """'8B' -> (8, 'B'). Returns None for anything not in Camelot notation."""
    if not key:
        return None
    m = _CAMELOT_RE.match(str(key))
    if not m:
        return None
    num = int(m.group(1))
    if not (1 <= num <= 12):
        return None
    return (num, m.group(2).upper())


def camelot_score(key_a, key_b):
    """1.0 same key, 0.8 adjacent (compatible), 0.7 relative maj/min, else 0.0."""
    a = parse_camelot(key_a)
    b = parse_camelot(key_b)
    if a is None or b is None:
        return 0.0
    if a == b:
        return 1.0
    num_a, letter_a = a
    num_b, letter_b = b
    if letter_a == letter_b and (num_a - num_b) % 12 in (1, 11):
        return 0.8
    if num_a == num_b and letter_a != letter_b:
        return 0.7
    return 0.0


def energy_boost_target(key):
    """
    The Camelot key that is `key`'s '+7 Energy Boost' target - the real
    Camelot Easymix technique of moving 7 positions around the wheel on the
    same letter (e.g. 5A -> 12A, 8A -> 3A via 8+7=15, 15-12=3), which jumps
    energy upward. Wheel positions are 1-12, so this wraps with a -1/+1
    offset rather than a plain modulo (num % 12 would map 12 -> 0, not a
    valid Camelot number). Returns None for anything not in Camelot
    notation.

    Deliberately forward-only and NOT folded into camelot_score() above:
    +7 is not its own inverse (adding 7 six more times cycles through all
    12 keys before returning to the start), so "reference + 7 = candidate"
    and "candidate + 7 = reference" are different, non-overlapping
    relationships - only the former is "Energy Boost" (an upward move);
    the latter would be a distinct -7/"energy drop" relationship from the
    candidate's own perspective. camelot_score() already has settled,
    verified behavior backing Harmonic Match/BPM/Curveball's key-relatedness
    checks, so this new relationship gets its own function instead of
    changing what that one returns for every existing mode.
    """
    parsed = parse_camelot(key)
    if parsed is None:
        return None
    num, letter = parsed
    boosted_num = ((num - 1 + 7) % 12) + 1
    return f"{boosted_num}{letter}"


def is_energy_boost(reference_key, candidate_key):
    """
    True if candidate_key is exactly reference_key's '+7 Energy Boost'
    target (see energy_boost_target) - i.e. reference + 7 == candidate.
    Forward-only: does not also match the reverse case (candidate + 7 ==
    reference), which is a different relationship from the candidate's
    perspective, not an Energy Boost from the reference's.
    """
    target = energy_boost_target(reference_key)
    if target is None:
        return False
    candidate = parse_camelot(candidate_key)
    if candidate is None:
        return False
    return f"{candidate[0]}{candidate[1]}" == target


def energy_boost_matches(reference, library, exclude_names=None, limit=8):
    """
    '+7 Energy Boost' chip: a binary FILTER, not a weighted score like
    Harmonic Match - keeps only tracks whose key is exactly the given
    reference's '+7 Energy Boost' target. `reference` is a single deck dict
    (whichever deck the tab's own Deck 1/Deck 2 toggle has selected), not
    "best of all loaded decks" like the other modes - the relationship is
    directional and only makes sense against one specific reference key at
    a time (see is_energy_boost's docstring).
    """
    if not reference or not reference.get("key"):
        return []
    exclude_names = exclude_names or set()
    ref_key = reference.get("key")
    matches = []
    for t in library:
        name = t.get("full_name")
        if not name or name in exclude_names:
            continue
        if is_energy_boost(ref_key, t.get("key")):
            matches.append(t)
            if len(matches) >= limit:
                break
    return [dict(t, match_score=0.0) for t in matches]


def bpm_score(bpm_a, bpm_b, max_diff=BPM_MAX_DIFF):
    if not bpm_a or not bpm_b:
        return 0.0
    diff = abs(float(bpm_a) - float(bpm_b))
    return max(0.0, 1.0 - diff / max_diff)


def energy_score(rating_a, rating_b):
    if not rating_a or not rating_b:
        return 0.0
    diff = abs(int(rating_a) - int(rating_b))
    return max(0.0, 1.0 - diff / 5.0)


def load_energy_map():
    """
    Rating-only map keyed by "Title - Artist", built from
    library_extras.load_metadata_map() (which already has Rating alongside
    genre/play_count/date_created from its one shared, longer-lived cache)
    rather than this module opening its own separate DB connection.
    """
    meta = library_extras.load_metadata_map()
    return {name: m["rating"] for name, m in meta.items() if m.get("rating")}


def score_track(reference, candidate, energy_map=None, crowd_mode=None):
    """
    reference: dict with at least 'key' and 'bpm' (a loaded deck, or a track)
    candidate: dict with 'key', 'bpm', 'full_name' (a library track)
    """
    energy_map = energy_map if energy_map is not None else {}
    k = camelot_score(reference.get("key"), candidate.get("key"))
    b = bpm_score(_crowd_bpm_target(reference.get("bpm"), crowd_mode), candidate.get("bpm"), max_diff=_crowd_bpm_window(crowd_mode))

    ref_name = reference.get("full_name") or f"{reference.get('title', '')} - {reference.get('artist', '')}"
    cand_name = candidate.get("full_name", "")
    ref_rating = energy_map.get(ref_name)
    cand_rating = energy_map.get(cand_name)

    if ref_rating and cand_rating:
        e = energy_score(ref_rating, cand_rating)
        return k * KEY_WEIGHT + b * BPM_WEIGHT + e * ENERGY_WEIGHT

    norm = KEY_WEIGHT + BPM_WEIGHT
    return k * (KEY_WEIGHT / norm) + b * (BPM_WEIGHT / norm)


def top_matches(reference, library, limit=8, exclude_names=None):
    exclude_names = exclude_names or set()
    energy_map = load_energy_map()
    scored = []
    for t in library:
        name = t.get("full_name")
        if not name or name in exclude_names:
            continue
        s = score_track(reference, t, energy_map)
        if s > 0:
            scored.append((s, t))
    scored.sort(key=lambda x: x[0], reverse=True)
    return [dict(t, match_score=round(s, 3)) for s, t in scored[:limit]]


def recommend_for_decks(decks, library, exclude_names=None, limit=8, crowd_mode=None):
    """
    Scores each library track against every loaded deck and keeps its best
    score, so a track compatible with either deck surfaces (rather than
    always favoring whichever deck happens to be first in the list).
    """
    if not decks:
        return []
    exclude_names = exclude_names or set()
    energy_map = load_energy_map()
    best_by_name = {}
    for t in library:
        name = t.get("full_name")
        if not name or name in exclude_names:
            continue
        best = 0.0
        for deck in decks:
            s = score_track(deck, t, energy_map, crowd_mode)
            if s > best:
                best = s
        if best > 0:
            best_by_name[name] = (best, t)

    ranked = sorted(best_by_name.values(), key=lambda x: x[0], reverse=True)[:limit]
    return [dict(t, match_score=round(s, 3)) for s, t in ranked]


def recommend_bpm_only(decks, library, exclude_names=None, limit=8, crowd_mode=None):
    """'BPM Match' chip: ranks purely by tempo closeness, ignoring key."""
    if not decks:
        return []
    exclude_names = exclude_names or set()
    best_by_name = {}
    for t in library:
        name = t.get("full_name")
        if not name or name in exclude_names:
            continue
        best = 0.0
        for deck in decks:
            s = bpm_score(_crowd_bpm_target(deck.get("bpm"), crowd_mode), t.get("bpm"), max_diff=_crowd_bpm_window(crowd_mode))
            if s > best:
                best = s
        if best > 0:
            best_by_name[name] = (best, t)
    ranked = sorted(best_by_name.values(), key=lambda x: x[0], reverse=True)[:limit]
    return [dict(t, match_score=round(s, 3)) for s, t in ranked]


def curveball_pick(decks, library, exclude_names=None, count=8, crowd_mode=None):
    """
    'Curveball' chip: a deliberate wildcard. Picks tracks that are outside
    the usual matching window for EVERY loaded deck (unrelated Camelot key
    AND a BPM gap too wide to be a normal match) as a surprise transition
    option, rather than the safe top-ranked picks. crowd_mode caps how
    extreme that wildcard is allowed to be (see CROWD_CURVEBALL_MAX_DELTA).
    """
    if not decks:
        return []
    exclude_names = exclude_names or set()
    max_delta = CROWD_CURVEBALL_MAX_DELTA.get(crowd_mode)
    candidates = []
    for t in library:
        name = t.get("full_name")
        if not name or name in exclude_names:
            continue
        outside_all_decks = True
        for deck in decks:
            key_related = camelot_score(deck.get("key"), t.get("key")) > 0
            bpm_close = bpm_score(deck.get("bpm"), t.get("bpm")) > 0.3
            bpm_diff = abs((deck.get("bpm") or 0) - (t.get("bpm") or 0))
            too_extreme = max_delta is not None and bpm_diff > max_delta
            if key_related or bpm_close or too_extreme:
                outside_all_decks = False
                break
        if outside_all_decks:
            candidates.append(t)

    if not candidates:
        return []
    picks = random.sample(candidates, k=min(count, len(candidates)))
    return [dict(t, match_score=0.0) for t in picks]
