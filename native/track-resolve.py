"""Resolve a now-playing identity against public music libraries.

Input is whatever the Accessibility probe read off the player UI: a title that
may carry bracketed remaster tags, an artist string, and a duration in seconds.
Output is one best candidate plus the evidence behind it.

No audio is sampled here. The point of the whole design is that a track change
resolves in well under a second of wall-clock waiting instead of a 15 second
capture window, so every store is queried concurrently and cached per term.
"""

import argparse
import difflib
import json
import re
import threading
import unicodedata
import urllib.parse
import urllib.request
from functools import lru_cache

USER_AGENT = "PuppyGuitarist/0.4 (track-identity)"
TIMEOUT = 5.0

# The cn store returns nothing for Chinese pop, so the sweep is ordered by where
# the catalogue actually has the track instead of paying for a dead request.
COUNTRIES = ("tw", "hk", "jp", "us")

_BRACKETED = re.compile(r"[\(\[][^\)\]]*[\)\]]")
_TAIL_VERSION = re.compile(
    r"\s*[-–—]\s*(remaster(ed)?|live|radio edit|single version|album version|"
    r"deluxe|acoustic|demo|instrumental|edit|mix)\b.*$",
    re.IGNORECASE,
)
_FEATURING = re.compile(r"\s*[\(\[](feat|ft|with)\.?[^\)\]]*[\)\]]|\s+(feat|ft)\.?\s+.*$", re.IGNORECASE)
_NON_WORD = re.compile(r"[^\w\u4e00-\u9fff]+")
_CLOCK = re.compile(r"\d{1,2}:\d{2}")


def _fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
        return json.load(response)


def normalize_title(title):
    """Strip the packaging so '晴天 (Live)' and '晴天' compare as one song."""
    text = title or ""
    for _ in range(3):
        stripped = _BRACKETED.sub(" ", text)
        if stripped == text:
            break
        text = stripped
    text = _TAIL_VERSION.sub("", text)
    text = _FEATURING.sub("", text)
    return re.sub(r"\s+", " ", text).strip(" -–—") or (title or "").strip()


def normalize_artist(artist):
    text = unicodedata.normalize("NFKD", artist or "")
    text = _FEATURING.sub("", text)
    text = re.sub(r"\s*[&,、/]\s*.*$", "", text)
    return re.sub(r"\s+", " ", text).strip()


def _fold(text):
    """Key for equality-style comparison: case, width and punctuation neutral."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch)).lower()
    return re.sub(r"\s+", " ", _NON_WORD.sub(" ", text)).strip()


def similarity(left, right):
    if not left or not right:
        return 0.0
    return difflib.SequenceMatcher(None, _fold(left), _fold(right)).ratio()


def duration_fit(read, candidate):
    """1.0 = same cut, 0.45 = plausible alternate cut, 0 = different recording.

    The player UI rounds to the nearest second and remasters drift a second or
    two, so a small delta is not evidence of a different track. A large delta is.
    """
    if not read or not candidate:
        return 0.5
    delta = abs(read - candidate)
    if delta <= max(3, read * 0.02):
        return 1.0
    if delta <= max(8, read * 0.06):
        return 0.45
    return 0.0


@lru_cache(maxsize=256)
def _itunes(term, country):
    query = urllib.parse.urlencode({"term": term, "entity": "song", "limit": 25, "country": country})
    try:
        return tuple(_fetch("https://itunes.apple.com/search?" + query).get("results", []))
    except Exception:
        return ()


@lru_cache(maxsize=256)
def _deezer(term):
    query = urllib.parse.urlencode({"q": term, "limit": 25})
    try:
        return tuple(_fetch("https://api.deezer.com/search?" + query).get("data", []))
    except Exception:
        return ()


@lru_cache(maxsize=256)
def _deezer_detail(track_id):
    try:
        return json.dumps(_fetch("https://api.deezer.com/track/%s" % track_id))
    except Exception:
        return "{}"


def _from_itunes(term, country):
    out = []
    for item in _itunes(term, country):
        milliseconds = item.get("trackTimeMillis")
        out.append(
            {
                "title": item.get("trackName") or "",
                "artist": item.get("artistName") or "",
                "album": item.get("collectionName") or "",
                "duration": round(milliseconds / 1000) if milliseconds else None,
                "year": (item.get("releaseDate") or "")[:4] or None,
                "cover": (item.get("artworkUrl100") or "").replace("100x100bb", "300x300bb") or None,
                "preview": item.get("previewUrl"),
                "store": country,
                "origin": "itunes",
                "id": item.get("trackId"),
            }
        )
    return out


def _from_deezer(term):
    out = []
    for item in _deezer(term):
        album = item.get("album") or {}
        out.append(
            {
                "title": item.get("title") or "",
                "artist": (item.get("artist") or {}).get("name") or "",
                "album": album.get("title") or "",
                "duration": item.get("duration"),
                "year": None,
                "cover": album.get("cover_medium"),
                "preview": item.get("preview"),
                "store": "deezer",
                "origin": "deezer",
                "id": item.get("id"),
            }
        )
    return out


def _score(read_title, read_artist, read_duration, candidate):
    title = similarity(read_title, candidate["title"])
    artist = similarity(read_artist, candidate["artist"]) if read_artist else 0.5
    fit = duration_fit(read_duration, candidate["duration"])
    score = title * 0.52 + artist * 0.28 + fit * 0.20
    # A same-named track of a different length is a cover or a different cut.
    # It stays visible as a fallback but must not outrank the real recording.
    if fit == 0:
        score *= 0.55
    return {"title": round(title, 4), "artist": round(artist, 4), "duration": fit, "score": round(score, 4)}


def _confidence(evidence):
    score, fit = evidence["score"], evidence["duration"]
    if score >= 0.80 and fit >= 0.45:
        return "high"
    if score >= 0.65 and fit >= 0.45:
        return "medium"
    if score >= 0.80:
        return "medium"
    return "low"


def resolve(title, artist, duration=None):
    read_title = normalize_title(title)
    read_artist = normalize_artist(artist)
    result = {
        "input": {"title": title, "artist": artist, "duration": duration},
        "normalized": {"title": read_title, "artist": read_artist},
        "match": None,
        "bpm": None,
        "key": None,
        "confidence": "low",
        "reason": "no-candidate",
        "candidates": [],
    }
    if not read_title:
        result["reason"] = "empty-title"
        return result

    term = ("%s %s" % (read_title, read_artist)).strip()
    buckets = {}

    def sweep(country):
        buckets[country] = _from_itunes(term, country)

    # Four stores plus Deezer. Sequential HTTPS round trips would blow the
    # sub-second budget, so they all go out at once.
    threads = [threading.Thread(target=sweep, args=(country,), daemon=True) for country in COUNTRIES]
    deezer_rows = []
    threads.append(threading.Thread(target=lambda: deezer_rows.extend(_from_deezer(term)), daemon=True))
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(TIMEOUT * 2)

    pool = [candidate for rows in buckets.values() for candidate in rows]
    pool.extend(deezer_rows)

    scored = []
    for candidate in pool:
        evidence = _score(read_title, read_artist, duration, candidate)
        if evidence["title"] < 0.5:
            continue
        if read_artist and evidence["artist"] < 0.35:
            continue
        scored.append({**candidate, "evidence": evidence})
    scored.sort(key=lambda item: -item["evidence"]["score"])
    result["candidates"] = [
        {key: item[key] for key in ("title", "artist", "duration", "store", "origin", "evidence")}
        for item in scored[:5]
    ]

    if not scored:
        return result

    best = scored[0]
    evidence = best["evidence"]
    result["confidence"] = _confidence(evidence)
    result["match"] = {
        key: best[key] for key in ("title", "artist", "album", "duration", "year", "cover", "preview", "store", "origin", "id")
    }
    result["match"]["evidence"] = evidence
    if evidence["duration"] == 0:
        result["reason"] = "version-mismatch"
    elif result["confidence"] == "low":
        result["reason"] = "weak-match"
    else:
        result["reason"] = "matched"

    if result["confidence"] != "low":
        _attach_bpm(result, scored, read_title, read_artist, duration)
    return result


def _attach_bpm(result, scored, read_title, read_artist, duration):
    """Deezer is the only free catalogue that publishes BPM, so ask it directly.

    The text search is fuzzy in a different way than the stores are, hence the
    duration gate: a radio edit and an album cut share a title but not a tempo.
    """
    candidates = []
    for row in scored[:5]:
        if row["origin"] != "deezer":
            continue
        candidates.append(row)
    if not candidates:
        for row in _from_deezer(("%s %s" % (read_title, read_artist)).strip()):
            evidence = _score(read_title, read_artist, duration, row)
            if evidence["title"] >= 0.75 and evidence["artist"] >= 0.5:
                candidates.append({**row, "evidence": evidence})
    candidates.sort(key=lambda row: -(row["evidence"]["duration"] * 2 + row["evidence"]["score"]))

    for row in candidates[:3]:
        detail = json.loads(_deezer_detail(row["id"]))
        bpm = detail.get("bpm")
        if not bpm:
            continue
        bpm = round(float(bpm), 2)
        if bpm <= 0:
            continue
        result["bpm"] = bpm
        result["bpmSource"] = "deezer"
        album = detail.get("album") or {}
        if not result["match"].get("cover"):
            result["match"]["cover"] = album.get("cover_medium") or album.get("cover_big")
        if not result["match"].get("preview"):
            result["match"]["preview"] = detail.get("preview")
        return


def parse_clock(text):
    """'04:43' -> 283. Returns None for anything that is not a clock."""
    if not text:
        return None
    text = text.strip()
    if not _CLOCK.fullmatch(text):
        return None
    minutes, seconds = text.split(":")
    return int(minutes) * 60 + int(seconds)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("title")
    parser.add_argument("artist", nargs="?", default="")
    parser.add_argument("--duration", default=None, help="seconds or mm:ss")
    arguments = parser.parse_args()
    duration = arguments.duration
    if not duration:
        duration = None
    elif ":" in duration:
        duration = parse_clock(duration)
    else:
        duration = int(duration)
    print(json.dumps(resolve(arguments.title, arguments.artist, duration), ensure_ascii=False))


if __name__ == "__main__":
    main()