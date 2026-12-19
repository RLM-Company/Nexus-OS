"""Deterministic microphone-free tests for the Windows wake loop."""
from pathlib import Path
import json
import runpy
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace

wake = runpy.run_path(str(Path(__file__).resolve().parents[1] / "voice-wake.py"))


class Input:
    def __init__(self, phrases):
        self.phrases = iter(phrases)
        self.time = 0

    def read(self, size):
        self.time, self.text = next(self.phrases)
        return b"", self.text is None

    def Reset(self):
        pass

    def AcceptWaveform(self, block):
        return True

    def Result(self):
        return json.dumps({"text": self.text})


class VoiceTests(unittest.TestCase):
    def run_stream(self, *phrases, name="Космора"):
        source = Input(phrases)
        model = SimpleNamespace(vosk_model_find_word=lambda word: 1)
        events = []
        with patch.dict(sys.modules, {"vosk": SimpleNamespace(KaldiRecognizer=lambda *_: source)}):
            rec, classify = wake["detector"](model, name)
        result = wake["listen"](source, rec, classify, events.append, lambda: source.time)
        return events + [result]

    def test_ignores_unaddressed_speech(self):
        self.assertEqual(self.run_stream((0, "джарвис время"), (1, "время"),
                                         (2, "космо ра который час")), ["clock"])

    def test_one_followup(self):
        self.assertEqual(self.run_stream((1, "луна"), (2, "поставь таймер на пять минут"),
                                         name="Луна"), ["prompt", "timer-300"])

    def test_expiry_and_audio_loss(self):
        for last in [(9, "отмени таймер"), (3, None)]:
            self.assertEqual(self.run_stream((1, "космо ра"), last), ["prompt", "timeout"])

    def test_unknown_phrase_cannot_execute_partial_action(self):
        self.assertEqual(self.run_stream((1, "космо ра отмени таймер и время"), (2, "отмени таймер")),
                         ["wake"])

    def test_custom_name_replaces_default(self):
        self.assertEqual(self.run_stream((1, "космо ра время"), (2, "луна какое сегодня число"),
                                         name="Луна"), ["date"])


if __name__ == "__main__":
    unittest.main()
