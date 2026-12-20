"""Foreground Russian dialogue. One Vosk model per consented call, no audio files."""
import json
import os
import queue
import sys
import threading

INTERRUPTS = {"стоп", "тихо", "замолчи", "хватит", "остановись"}


def commands(inbox):
    try:
        for line in sys.stdin:
            inbox.put_nowait(json.loads(line))
    finally:
        os._exit(0)


def emit(turn, kind, text=""):
    print(json.dumps([turn, kind, text], ensure_ascii=False), flush=True)


def recognize(stream, rec, inbox, mode):
    # At most 60s of audio per turn. Never emit a truncated request.
    for _ in range(600):
        data, overflow = stream.read(1600)
        if not inbox.empty():
            return None
        if overflow:
            return ("error", "")
        final = rec.AcceptWaveform(bytes(data))
        if final:
            text = json.loads(rec.Result()).get("text", "").strip()
        elif mode == "interrupt":
            text = json.loads(rec.PartialResult()).get("partial", "").strip()
        else:
            continue
        if mode == "interrupt":
            if text in INTERRUPTS:
                return ("interrupt", "")
        elif text:
            if len(text) > 2000 or "[unk]" in text:
                return ("error", "")
            return ("text", text)
    return ("timeout", "")


def main():
    import sounddevice
    import vosk

    inbox = queue.Queue(maxsize=32)
    threading.Thread(target=commands, args=(inbox,), daemon=True).start()
    vosk.SetLogLevel(-1)
    model = vosk.Model(sys.argv[1])
    speech = vosk.KaldiRecognizer(model, 16000)
    stop = vosk.KaldiRecognizer(model, 16000,
                                json.dumps(sorted(INTERRUPTS) + ["[unk]"], ensure_ascii=False))
    emit(0, "ready")
    while True:
        turn, mode = inbox.get()
        if mode == "pause" or not inbox.empty():
            continue
        if mode not in ("listen", "interrupt"):
            return
        rec = stop if mode == "interrupt" else speech
        rec.Reset()
        with sounddevice.RawInputStream(samplerate=16000, channels=1, dtype="int16") as stream:
            result = recognize(stream, rec, inbox, mode)
        if result and inbox.empty():
            emit(turn, *result)


if __name__ == "__main__":
    main()
