"""No physical microphone or external services."""
import json
from pathlib import Path
from queue import Queue
import runpy
import unittest

recognize = runpy.run_path(str(Path(__file__).resolve().parents[1] / "voice-dialog.py"))["recognize"]


class FakeAudio:
    def __init__(self, text, final=True, overflow=False):
        self.text = text
        self.final = final
        self.overflow = overflow

    def read(self, count):
        return b"", self.overflow

    def AcceptWaveform(self, data):
        return self.final

    def Result(self):
        return json.dumps({"text": self.text})

    def PartialResult(self):
        return json.dumps({"partial": self.text})


class DialogTests(unittest.TestCase):
    def run_mode(self, mode, text, **kwargs):
        audio = FakeAudio(text, **kwargs)
        return recognize(audio, audio, Queue(), mode)

    def test_only_final_phrases(self):
        self.assertEqual(self.run_mode("listen", "расскажи про луну"), ("text", "расскажи про луну"))
        self.assertEqual(self.run_mode("listen", "черновик", final=False), ("timeout", ""))

    def test_barge_in(self):
        for word in ("стоп", "тихо", "замолчи", "хватит", "остановись"):
            self.assertEqual(self.run_mode("interrupt", word, final=False), ("interrupt", ""))
        self.assertEqual(self.run_mode("interrupt", "поставь задачу"), ("timeout", ""))

    def test_no_partial_dispatch_after_data_loss(self):
        self.assertEqual(self.run_mode("listen", "часть", overflow=True), ("error", ""))
        self.assertEqual(self.run_mode("listen", "[unk] отправь"), ("error", ""))
        self.assertEqual(self.run_mode("listen", "я" * 2001), ("error", ""))

    def test_mute_wins_over_result(self):
        q = Queue()
        q.put([2, "pause"])
        audio = FakeAudio("запоздалый ответ")
        self.assertIsNone(recognize(audio, audio, q, "listen"))


if __name__ == "__main__":
    unittest.main()
