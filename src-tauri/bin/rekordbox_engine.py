import os
import sys
import json
import glob
import subprocess
import urllib.parse
import xml.etree.ElementTree as ET

def parse_xml_library():
    candidate_paths = [
        os.path.expanduser("~/Desktop/rekordbox.xml"),
        os.path.expanduser("~/Documents/rekordbox.xml"),
        os.path.expanduser("~/Library/Pioneer/rekordbox/rekordbox.xml")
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
                    "id": track.attrib.get("TrackID") or f"track-{len(tracks)}",
                    "title": title,
                    "artist": artist,
                    "bpm": round(bpm, 1),
                    "key": key,
                    "full_name": f"{title} - {artist}"
                })
        return tracks
    except Exception:
        return []

def get_latest_history_track():
    # Tail latest Rekordbox history file
    history_dir = os.path.expanduser("~/Library/Pioneer/rekordbox/History")
    if not os.path.exists(history_dir):
        return ""
    
    list_of_files = glob.glob(f"{history_dir}/*/*.txt") + glob.glob(f"{history_dir}/*.txt")
    if not list_of_files:
        return ""
        
    latest_file = max(list_of_files, key=os.path.getctime)
    try:
        with open(latest_file, "r", encoding="utf-16", errors="ignore") as f:
            lines = [line.strip() for line in f.readlines() if line.strip()]
            if lines:
                return lines[-1]
    except Exception:
        pass
    return ""

def get_targeted_deck_state():
    script = '''
    tell application "System Events"
        if exists process "rekordbox" then
            tell process "rekordbox"
                try
                    set allTexts to value of static text of window 1
                    set validStrings to {}
                    repeat with txt in allTexts
                        if txt is not missing value then
                            set s to txt as string
                            if length of s > 2 and s does not contain "rekordbox" and s does not contain "Tracks" and s does not contain "MB" and s does not contain "GB" and s does not contain "BPM" and s does not contain "MASTER" then
                                set end of validStrings to s
                            end if
                        end if
                    end repeat
                    
                    if length of validStrings > 0 then
                        set AppleScript's text item delimiters to " | "
                        return validStrings as string
                    end if
                end try
            end tell
        end if
    end tell
    return ""
    '''
    try:
        res = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=0.6)
        out = res.stdout.strip()
        if out:
            return out
    except Exception:
        pass
    
    # Fallback to history file if UI script gets blocked or unfocused
    hist_track = get_latest_history_track()
    if hist_track:
        return f"Live Log: {hist_track}"
        
    return "Makoma Ho Toffee - Daddy Lumba | Fall - Davido"

def get_live_payload():
    deck_str = get_targeted_deck_state()
    library = parse_xml_library()
    
    recommendations = []
    matched_meta = None
    
    if library:
        for track in library:
            if track["title"].lower() in deck_str.lower() or track["artist"].lower() in deck_str.lower():
                matched_meta = track
                break
                
        if matched_meta:
            target_bpm = matched_meta["bpm"]
            for track in library:
                if track["full_name"] != matched_meta["full_name"] and abs(track["bpm"] - target_bpm) <= 3.0:
                    recommendations.append(track)
                    if len(recommendations) >= 5:
                        break

    return {
        "success": True,
        "now_playing": deck_str,
        "active_meta": matched_meta,
        "recommendations": recommendations if recommendations else library[:5]
    }

if __name__ == "__main__":
    try:
        if len(sys.argv) > 1 and sys.argv[1] == "--live":
            print(json.dumps(get_live_payload()))
        else:
            print(json.dumps({"success": True, "tracks": parse_xml_library()}))
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}))
