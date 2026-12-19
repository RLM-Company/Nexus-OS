"""Mic diagnostic tests use only synthetic streams."""
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
import runpy
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

check = runpy.run_path(str(Path(__file__).resolve().parents[1] / "ci/voice-mic-check.py"))


class MicTests(unittest.TestCase):
    def test_cancel_before_loading_audio(self):
        with patch("sys.argv", ["test", "model"]), patch("builtins.input", side_effect=["", "0"]), \
                redirect_stdout(StringIO()):
            self.assertEqual(check["main"](), 2)

    def check_event(self, event, lost=False):
        device = MagicMock()
        device.__enter__.return_value.read.return_value = (bytes(3200), lost)
        audio = SimpleNamespace(RawInputStream=lambda **kwargs: device)

        def listen(stream, *args):
            stream.read(1600)
            if event is None:
                for _ in range(120):
                    stream.read(1600)
            return event

        worker = {"listen": listen, "detector": lambda *_: (None, None)}
        try:
            with redirect_stdout(StringIO()):
                return check["trial"](worker, None, "Космора", audio)
        finally:
            device.__exit__.assert_called_once()

    def test_correct_command_only(self):
        self.assertTrue(self.check_event("clock"))
        self.assertFalse(self.check_event("timer-300"))

    def test_timeout(self):
        self.assertFalse(self.check_event(None))

    def test_input_loss(self):
        with self.assertRaises(BufferError):
            self.check_event("clock", lost=True)
