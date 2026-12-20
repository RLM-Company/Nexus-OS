"""Offline Windows wake smoke. Run with the configured Vosk Python and pwsh."""
import argparse
import base64
from pathlib import Path
import runpy
import subprocess

import vosk


TRIGGERS = {
    "Космора": "prompt",
    "Космора, который час": "clock",
    "Космора, таймер на пять минут": "timer-300",
    "Космора, какое сегодня число": "date",
    "Космора, отмени таймер": "cancel",
}
DISTRACTORS = [
    "кошмары", "кошмара", "космос", "космос который час", "Джарвис", "отмени таймер",
    "кошмары время", "луна", "до завтра", "космонавт", "кошка", "москва",
    "сколько времени", "космическая станция", "кошмар", "кора", "космодром",
    "доброе утро", "кошмарный", "кошмар, который час", "кошмар, отмени таймер",
    "кошмары сегодня", "ночные кошмары", "кошмара нет", "Джарвис время",
    "кошмары, таймер на пять минут", "что за кошмар",
]


def synthesize(phrases):
    script = """
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono)
$s = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    foreach ($voice in 'Irina','Pavel') {
        $s.SelectVoice("Microsoft $voice")
        foreach ($rate in -2,-1,0,1,2) {
            $s.Rate = $rate
            foreach ($phrase in @('PHRASES')) {
                $stream = [IO.MemoryStream]::new()
                $s.SetOutputToAudioStream($stream, $format)
                $s.Speak($phrase)
                $s.SetOutputToNull()
                Write-Output "$voice $rate $([Convert]::ToBase64String($stream.ToArray()))"
                $stream.Dispose()
            }
        }
    }
} finally { $s.Dispose() }
""".replace("PHRASES", "','".join(text.replace("'", "''") for text in phrases))
    encoded = base64.b64encode(script.encode("utf-16le")).decode("ascii")
    output = subprocess.check_output(["pwsh", "-NoProfile", "-NonInteractive",
                                      "-EncodedCommand", encoded])
    for line in output.splitlines():
        name, rate, audio = line.split()
        yield name.decode(), int(rate), base64.b64decode(audio, validate=True)


class EndOfAudio(Exception):
    pass


class Replay:
    def __init__(self, data):
        self.data = data + bytes(64000)
        self.pos = 0

    def read(self, frames):
        if self.pos >= len(self.data):
            raise EndOfAudio
        start = self.pos
        self.pos += frames * 2
        return self.data[start:self.pos].ljust(frames * 2, bytes(1)), False

    def now(self):
        return self.pos / 32000


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    parser.add_argument("--worker", type=Path,
                        default=Path(__file__).resolve().parents[1] / "voice-wake.py")
    args = parser.parse_args()
    vosk.SetLogLevel(-1)
    worker = runpy.run_path(str(args.worker))
    model = vosk.Model(str(args.model))
    phrases = list(TRIGGERS) + DISTRACTORS
    failures = count = 0
    for name, rate, data in synthesize(phrases):
        phrase = phrases[count % len(phrases)]
        count += 1
        rec, classify = worker["detector"](model, "Космора")
        stream = Replay(data)
        events = []
        try:
            events.append(worker["listen"](stream, rec, classify, events.append, stream.now))
        except EndOfAudio:
            pass
        expected = [TRIGGERS[phrase]] if phrase in TRIGGERS else []
        if events != expected and not (expected and expected != ["prompt"]
                                       and events == ["prompt"] + expected):
            failures += 1
            print(name, rate, phrase, expected, events)
    print(f"{count} synthetic samples, {failures} errors")
    if failures or count != len(phrases) * 10:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
