"""One-shot local wake detector. Only fixed event codes leave the process."""
import json
import os
import sys
import threading


def detector(model, name):
    from vosk import KaldiRecognizer

    name = name.lower().replace("-", " ").replace("ё", "е")
    names = ["космо ра", "ко смо ра", "кос мора"] if name == "космора" else [name]
    names = [n for n in names if all(model.vosk_model_find_word(w) >= 0 for w in n.split())]
    if not names:
        raise ValueError("unsupported name")
    actions = {"который час": "clock", "сколько времени": "clock",
               "время": "clock", "какое сегодня число": "date", "какая сегодня дата": "date"}
    negatives = ["космос", "кошмара", "кошмары", "джарвис", "луна", "моя луна",
                 "привет", "открой чат", "москва", "кошка", "[unk]"]
    grammar = list(dict.fromkeys(names + list(actions) + negatives))
    rec = KaldiRecognizer(model, 16000, json.dumps(grammar, ensure_ascii=False))

    def classify(result):
        text = json.loads(result).get("text", "")
        for phrase in names:
            if text == phrase:
                return "wake"
            if text.startswith(phrase + " "):
                return actions.get(text[len(phrase) + 1:], "wake")
        return None

    return rec, classify


def parent_closed():
    sys.stdin.buffer.read()
    os._exit(0)


def run():
    import sounddevice as audio
    import vosk

    name = json.loads(sys.stdin.readline())
    threading.Thread(target=parent_closed, daemon=True).start()
    vosk.SetLogLevel(-1)
    rec, classify = detector(vosk.Model(sys.argv[1]), name)
    with audio.RawInputStream(samplerate=16000, channels=1, dtype="int16") as stream:
        print("ready", flush=True)
        while True:
            block, overflow = stream.read(1600)
            if overflow:
                rec.Reset()
                continue
            if rec.AcceptWaveform(bytes(block)):
                event = classify(rec.Result())
                if event:
                    break
    print(event, flush=True)
    threading.Event().wait(3)


if __name__ == "__main__":
    run()
