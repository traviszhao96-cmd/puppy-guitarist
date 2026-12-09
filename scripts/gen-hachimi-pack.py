#!/usr/bin/env python3
"""Generate the built-in 鬼畜 voice pack entirely from macOS text-to-speech.

One WAV per *syllable*, not per phrase: the app walks a prebuilt queue and
plays one slice per keystroke. Every slice is synthesised locally with `say`,
trimmed, normalised, padded to a common length and written as mono PCM16 WAV
at 48 kHz -- the same rate as the audio engine, so the only speed change comes
from the deliberate 2^(semitones/12) pitch shift.

Nothing third-party is bundled: the pack is original and reproducible.

Pack layout (consumed by GuitarSoloSound.loadBank):
  0.wav, 1.wav, ...   one syllable each, in lyric order
  lyrics.txt          one character per line, same order as the WAVs
The presence of lyrics.txt switches the engine into queue mode; packs that
only contain <midi>.wav files keep the older zone/pitch-shift behaviour.
"""
import struct
import subprocess
import tempfile
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "Resources" / "GuitarSolo" / "packs" / "hachimi"

# 哈基米 / 南北绿豆 / 阿西嘎 / 曼波 -- twelve syllables, one key each.
LYRICS = "哈基米南北绿豆阿西嘎曼波"
# Only Ting-Ting / Sinji / Meijia reliably produce speech on this macOS build;
# rotating them (plus different rates) gives each syllable its own character.
VOICES = ["Ting-Ting", "Sinji", "Meijia"]
RATES = [210, 195, 225]

SAMPLE_RATE = 48_000
TARGET_SECONDS = 0.34
TARGET_FRAMES = int(SAMPLE_RATE * TARGET_SECONDS)


def fit_word(text: str, voice: str, rate: int) -> list[int]:
    """Re-synthesise a long syllable faster rather than chopping off its tail."""
    word = render_word(text, voice, rate)
    for _ in range(4):
        if len(word) <= TARGET_FRAMES:
            break
        rate = int(rate * 1.2)
        word = render_word(text, voice, rate)
    return word[:TARGET_FRAMES] if len(word) > TARGET_FRAMES else word


def render_word(text: str, voice: str, rate: int) -> list[int]:
    with tempfile.TemporaryDirectory() as tmp:
        aiff = Path(tmp) / "voice.aiff"
        wav = Path(tmp) / "voice.wav"
        subprocess.run(
            ["say", "-v", voice, "-r", str(rate), text, "-o", str(aiff)],
            check=True,
        )
        subprocess.run(
            ["afconvert", "-f", "WAVE", "-d", f"LEI16@{SAMPLE_RATE}",
             str(aiff), str(wav)],
            check=True,
        )
        with wave.open(str(wav), "rb") as src:
            channels = src.getnchannels()
            rate_hz = src.getframerate()
            raw = src.readframes(src.getnframes())

    if rate_hz != SAMPLE_RATE:
        raise RuntimeError(f"unexpected sample rate {rate_hz}")

    data = list(struct.unpack("<%dh" % (len(raw) // 2), raw))
    if channels == 2:
        data = data[0::2]

    # Trim leading/trailing silence, keeping a short pad so the attack is intact.
    threshold = 260
    pad = int(rate_hz * 0.010)
    first = next((i for i, s in enumerate(data) if abs(s) > threshold), 0)
    last = next(
        (i for i in range(len(data) - 1, -1, -1) if abs(data[i]) > threshold),
        len(data) - 1,
    )
    data = data[max(0, first - pad): min(len(data), last + pad + 1)]
    if len(data) < rate_hz // 25:
        raise RuntimeError(f"slice too short: {text}")

    peak = max(1, max(abs(s) for s in data))
    gain = 0.80 * 32767 / peak
    return [int(max(-32768, min(32767, s * gain))) for s in data]


def write_slice(dest: Path, data: list[int]) -> None:
    # Short fades avoid clicks at slice boundaries; apply after padding so the
    # tail is always silent regardless of the word's natural length.
    fade_in = max(1, int(SAMPLE_RATE * 0.002))
    fade_out = max(1, int(SAMPLE_RATE * 0.014))
    out = []
    for i, s in enumerate(data):
        env = 1.0
        if i < fade_in:
            env = i / fade_in
        elif i > len(data) - fade_out:
            env = max(0.0, (len(data) - i) / fade_out)
        out.append(int(max(-32768, min(32767, s * env))))

    with wave.open(str(dest), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SAMPLE_RATE)
        f.writeframes(struct.pack("<%dh" % len(out), *out))


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.wav"):
        old.unlink()

    words = [
        fit_word(ch, VOICES[i % len(VOICES)], RATES[i % len(RATES)])
        for i, ch in enumerate(LYRICS)
    ]
    # Every slice gets the same length so the queue has a steady rhythm.
    target = TARGET_FRAMES

    total = 0
    for i, (ch, word) in enumerate(zip(LYRICS, words)):
        data = word[:target] if len(word) > target else word + [0] * (target - len(word))
        dest = OUT / f"{i}.wav"
        write_slice(dest, data)
        total += dest.stat().st_size
        print(f"{dest.name:<8} {ch}  自然 {len(word)/SAMPLE_RATE:.3f}s -> 统一 {len(data)/SAMPLE_RATE:.3f}s"
              f"  {dest.stat().st_size // 1024}K")

    (OUT / "lyrics.txt").write_text("\n".join(LYRICS) + "\n", encoding="utf-8")
    print(f"\n{len(LYRICS)} 单字切片 / {total / 1024:.0f} KB / 统一 {target/SAMPLE_RATE:.3f}s -> {OUT}")
    print(f"歌词: {LYRICS}")


if __name__ == "__main__":
    main()
