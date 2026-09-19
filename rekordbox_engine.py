import os
import glob
import json
import sqlite3
import platform

def find_rekordbox_db():
    system = platform.system()
    home = os.path.expanduser("~")
    
    if system == "Darwin":  # macOS
        paths = [
            os.path.join(home, "Library/Pioneer/rekordbox6/master.db"),
            os.path.join(home, "Library/Pioneer/rekordbox/master.db"),
        ]
    elif system == "Windows":
        appdata = os.getenv("APPDATA", "")
        paths = [
            os.path.join(appdata, "Pioneer", "rekordbox6", "master.db"),
            os.path.join(appdata, "Pioneer", "rekordbox", "master.db"),
        ]
    else:
        paths = []

    for path in paths:
        if os.path.exists(path):
            return path
            
    pioneer_dir = os.path.join(home, "Library/Pioneer")
    matches = glob.glob(f"{pioneer_dir}/**/*.db", recursive=True)
    if matches:
        return matches[0]
        
    return None

def extract_tracks():
    db_path = find_rekordbox_db()
    if not db_path:
        return {"error": "Could not locate Rekordbox database on disk."}

    try:
        from pyrekordbox import Rekordbox6Database
        db = Rekordbox6Database(db_path)
        tracks = []
        
        for item in db.get_content():
            if not getattr(item, "Title", None):
                continue

            bpm_val = getattr(item, "AverageBpm", 0) or 0
            bpm = round(bpm_val / 100.0, 2) if bpm_val > 1000 else round(float(bpm_val), 2)

            track_id = getattr(item, "ID", None)

            tracks.append({
                "id": str(track_id) if track_id else f"row-{len(tracks)}",
                "title": item.Title,
                "artist": getattr(item, "ArtistName", "Unknown Artist"),
                "bpm": bpm,
                "key": str(getattr(item, "Tonality", "N/A")),
                "energy": getattr(item, "Rating", 1)
            })

        return {"success": True, "tracks": tracks, "total": len(tracks), "db_path": db_path}

    except Exception as err:
        return {"error": f"Database read error: {str(err)}", "db_path": db_path}

if __name__ == "__main__":
    result = extract_tracks()
    print(json.dumps(result))
