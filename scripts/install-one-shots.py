#!/usr/bin/env python3
"""Install Hachimi Sonata voice samples as GuitarPuppy one-shot triggers.

Downloads the sample folders from the MIT-licensed Hachimi Sonata repository
(https://github.com/HasekuraReiri/hachimi-sonata) into the USER-LOCAL voice
pack folder. Nothing is written into the app bundle or the git repository:
the clips are meme fan content (Uma Musume derivative voices), fine for
personal use but not something we should redistribute.

Layout created under VoicePacks/hachimi/:
  library/<套件>/<字>.wav   full sample library, 48 kHz mono PCM16
  one-shots/<key>.wav      key triggers: space.wav, 1.wav ... 0.wav

Re-run any time; existing files are refreshed.
"""
import json
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
import wave
from pathlib import Path

REPO = "HasekuraReiri/hachimi-sonata"
ROOT = Path.home() / "Library/Application Support/GuitarPuppy/VoicePacks/hachimi"
LIB = ROOT / "library"
SHOTS = ROOT / "one-shots"
RATE = 48000

# key -> (套件, [字...]) ; played in order with a short gap.
PHRASES = {
    "space": ("曼波", ["曼", "波"]),
    "1": ("哈基米", ["哈", "基", "米"]),
    "2": ("哈基米", ["南", "北", "绿", "豆"]),
    "3": ("哈基米", ["阿", "西", "噶"]),
    "4": ("哈基米", ["呀", "库", "那", "路"]),
    "5": ("叮咚鸡", ["叮", "咚"]),
    "6": ("曼巴", ["曼1", "巴1"]),
    "7": ("叮咚鸡", ["大", "狗", "叫"]),
    "0": ("打击乐", ["非音高_大鼓_咕咕嘎嘎"]),
}
FOLDERS = ["曼波", "哈基米", "叮咚鸡", "曼巴", "打击乐", "哈基米第二版"]


def api(path):
    url = f"https://api.github.com/repos/{REPO}/contents/{urllib.parse.quote(path)}"
    req = urllib.request.Request(url, headers={"User-Agent": "guitarpuppy-install"})
    with urllib.request.urlopen(req, timeout=30) as fh:
        return json.load(fh)


def download(item, dest):
    url = urllib.parse.quote(item["download_url"], safe=":/?=&")
    req = urllib.request.Request(url, headers={"User-Agent": "guitarpuppy-install"})
    with urllib.request.urlopen(req, timeout=60) as fh:
        dest.write_bytes(fh.read())


def to_mono_wav(src, dest):
    """Any source format -> 48 kHz mono PCM16, peak-normalised."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["afconvert", "-f", "WAVE", "-d", f"LEI16@{RATE}", str(src), str(dest)],
                   check=True, capture_output=True)
    with wave.open(str(dest), "rb") as w:
        frames = w.readframes(w.getnframes())
    import array
    data = array.array("h", frames)
    peak = max((abs(x) for x in data), default=0)
    if peak > 0:
        gain = int(0.89 * 32767) / peak
        data = array.array("h", [max(-32768, min(32767, int(x * gain))) for x in data])
    with wave.open(str(dest), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(data.tobytes())
    return data


def read_wav(path):
    with wave.open(str(path), "rb") as w:
        import array
        return array.array("h", w.readframes(w.getnframes()))


def write_wav(path, data):
    import array
    if not isinstance(data, array.array):
        data = array.array("h", data)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(data.tobytes())


def concat_phrase(stems, folder, library):
    """Join slices into one phrase, trimming each to a musical length.

    The library keeps the original recording length (绿 is 2.8s, 豆 is 3.1s)
    because the synthesiser needs the whole tail. A one-shot needs a rhythm
    instead, so each syllable is capped at 0.32s (0.55s if it is naturally
    long) with 6ms fades so the joins never click.
    """
    import array
    parts = []
    for stem in stems:
        path = library.get((folder, stem))
        if path is None:
            return None
        data = read_wav(path)
        cap = int(RATE * (0.32 if len(data) < RATE * 0.45 else 0.55))
        if len(data) > cap:
            data = data[:cap]
        fade = min(int(RATE * 0.006), len(data) // 4)
        for i in range(fade):
            data[i] = int(data[i] * i / fade)
            data[-1 - i] = int(data[-1 - i] * i / fade)
        parts.append(data)
    gap = array.array("h", [0] * int(RATE * 0.035))
    out = array.array("h")
    for index, part in enumerate(parts):
        if index:
            out.extend(gap)
        out.extend(part)
    return out


def main():
    library = {}
    with tempfile.TemporaryDirectory() as tmp:
        for folder in FOLDERS:
            items = api(f"音源/{folder}")
            audio = [i for i in items if i["name"].lower().endswith((".wav", ".mp3"))]
            print(f"[{folder}] {len(audio)} 个音频")
            for item in audio:
                stem = item["name"].rsplit(".", 1)[0]
                raw = Path(tmp) / item["name"]
                dest = LIB / folder / f"{stem}.wav"
                try:
                    download(item, raw)
                    to_mono_wav(raw, dest)
                    library[(folder, stem)] = dest
                except Exception as exc:  # keep going; report at the end
                    print(f"  跳过 {item['name']}: {exc}")
    SHOTS.mkdir(parents=True, exist_ok=True)
    made = []
    for key, (folder, stems) in PHRASES.items():
        data = concat_phrase(stems, folder, library)
        if data is None:
            print(f"  缺字，{key}.wav 未生成")
            continue
        # short fade in/out so the trigger never clicks
        fade = min(240, len(data) // 8)
        for i in range(fade):
            data[i] = int(data[i] * i / fade)
            data[-1 - i] = int(data[-1 - i] * i / fade)
        write_wav(SHOTS / f"{key}.wav", data)
        made.append(f"{key}.wav ({len(data) / RATE:.2f}s, {len(stems)} 字)")
    (SHOTS / "README.txt").write_text(
        "整句音源 / One-shot triggers\n"
        "==========================\n"
        "文件名 = 按键。按这个键就整句播放，不变调。\n"
        "  space.wav  空格\n  1.wav … 0.wav  数字键 1-0\n"
        "  也支持字母：a.wav、b.wav …（小写）\n\n"
        "删除某个文件，该键就恢复成普通音符。\n"
        "把任何 wav 改成对应键名即可换成自己的音源（推荐 48kHz 单声道）。\n"
        "播放整句时背景旋律会自动降低音量，播完恢复。\n\n"
        "library/ 目录是完整的字库，可自由拼接新整句。\n"
        "采样来源：Hachimi Sonata（MIT）https://github.com/HasekuraReiri/hachimi-sonata\n"
        "赛马娘二创语音，仅限个人非商业使用，请勿再分发。\n",
        encoding="utf-8")
    print("\n整句触发：")
    for name in made:
        print("  " + name)
    print(f"\n安装目录：{ROOT}")
    total = sum(f.stat().st_size for f in ROOT.rglob("*.wav"))
    print(f"总大小：{total / 1048576:.1f} MB")


if __name__ == "__main__":
    sys.exit(main())
