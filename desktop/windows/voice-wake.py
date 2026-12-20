"""One-shot local wake detector. Only fixed event codes leave the process."""
import json
import os
import sys
import threading


ACTIONS = {
    "который час": "clock", "сколько времени": "clock", "время": "clock",
    "какое сегодня число": "date", "какая сегодня дата": "date",
    "какой сегодня день": "date", "помощь": "help", "что ты умеешь": "help",
    "сколько осталось на таймере": "remaining", "отмени таймер": "cancel",
}
for duration, seconds in (("минуту", 60), ("две минуты", 120), ("пять минут", 300),
                         ("десять минут", 600), ("пятнадцать минут", 900),
                         ("полчаса", 1800), ("час", 3600)):
    for prefix in ("таймер на ", "поставь таймер на "):
        ACTIONS[prefix + duration] = f"timer-{seconds}"


def detector(model, name):
    from vosk import KaldiRecognizer

    name = name.lower().replace("-", " ").replace("ё", "е")
    names = ["космо ра", "ко смо ра", "кос мора"] if name == "космора" else [name]
    names = [n for n in names if all(model.vosk_model_find_word(w) >= 0 for w in n.split())]
    if not names:
        raise ValueError("unsupported name")
    actions = ACTIONS
    # Use the singular distractor. Inflected forms displaced the wake name
    # in the small Russian model. Never accept these words as a wake token.
    negatives = ["космос", "кошмар", "космодром", "джарвис", "луна", "моя луна",
                 "привет", "открой чат", "москва", "кошка", "[unk]"]
    grammar = list(dict.fromkeys(names + list(actions) + negatives))
    # The stock Russian model has no Космора token. Weight its spoken form
    # without accepting the confusable words in the negative set.
    if name == "космора":
        grammar = ["космо ра"] * 3 + grammar
    rec = KaldiRecognizer(model, 16000, json.dumps(grammar, ensure_ascii=False))

    def classify(result, prompted=False):
        text = json.loads(result).get("text", "")
        if prompted and text in actions:
            return actions[text]
        for phrase in names:
            if text == phrase:
                return "prompt"
            if text.startswith(phrase + " "):
                return actions.get(text[len(phrase) + 1:], "wake")
        return None

    return rec, classify


def listen(stream, rec, classify, notify, now):
    deadline = None
    while True:
        block, overflow = stream.read(1600)
        if deadline is not None and now() >= deadline:
            return "timeout"
        if overflow:
            rec.Reset()
            if deadline is not None:
                return "timeout"
            continue
        if not rec.AcceptWaveform(bytes(block)):
            continue
        event = classify(rec.Result(), deadline is not None)
        if event == "prompt":
            if deadline is not None:
                return "wake"
            deadline = now() + 8
            notify("prompt")
        elif event:
            return event


def parent_closed():
    sys.stdin.buffer.read()
    os._exit(0)


def run():
    import time
    import sounddevice as audio
    import vosk

    name = json.loads(sys.stdin.readline())
    threading.Thread(target=parent_closed, daemon=True).start()
    vosk.SetLogLevel(-1)
    rec, classify = detector(vosk.Model(sys.argv[1]), name)
    with audio.RawInputStream(samplerate=16000, channels=1, dtype="int16") as stream:
        print("ready", flush=True)
        event = listen(stream, rec, classify, lambda s: print(s, flush=True), time.monotonic)
    print(event, flush=True)
    threading.Event().wait(3)


if __name__ == "__main__":
    run()
