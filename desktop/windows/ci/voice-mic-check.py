"""Interactive local wake check. No audio files, network or action dispatch."""
import argparse
from pathlib import Path
import runpy
import time


class TimedInput:
    def __init__(self, stream):
        self.stream = stream
        self.end = time.monotonic() + 12
        self.frames = 12 * 16000

    def read(self, frames):
        if self.frames < frames or time.monotonic() >= self.end:
            raise TimeoutError
        self.frames -= frames
        data, lost = self.stream.read(frames)
        if lost:
            raise BufferError
        return data, False


def trial(worker, model, name, audio):
    rec, classify = worker["detector"](model, name)
    prompt = []

    def signal(event):
        prompt.append(event)
        print("Имя распознано. Скажите «который час».")

    print("Микрофон включается на срок до 12 секунд. Скажите «" + name + ", который час?»")
    with audio.RawInputStream(samplerate=16000, channels=1, dtype="int16") as stream:
        try:
            result = worker["listen"](TimedInput(stream), rec, classify, signal, time.monotonic)
        except TimeoutError:
            result = "timeout"
    if result == "clock":
        print("Имя и команда распознаны. Микрофон отключён.")
        return True
    print("Микрофон отключён.")
    if prompt or result != "timeout":
        print("Обращение распознано, команда времени не подтверждена.")
    else:
        print("Обращение не распознано. Попробуйте произнести имя и вопрос без паузы.")
    return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    parser.add_argument("--worker", type=Path,
                        default=Path(__file__).resolve().parents[1] / "voice-wake.py")
    args = parser.parse_args()
    print("Проверка на этом ПК. Звук не сохраняется, команды не выполняются.")
    name = input("Имя помощника (Enter — Космора): ").strip() or "Космора"
    if not 2 <= len(name) <= 32 or not all(c.isalpha() or c in " -" for c in name):
        print("Проверьте имя.")
        return 2
    if input("Включить микрофон один раз на срок до 12 секунд? Введите 1 для запуска: ").strip() != "1":
        print("Отменено. Микрофон не включался.")
        return 2
    import sounddevice
    import vosk
    vosk.SetLogLevel(-1)
    worker = runpy.run_path(str(args.worker))
    try:
        model = vosk.Model(str(args.model))
        return 0 if trial(worker, model, name, sounddevice) else 1
    except ValueError:
        print("Словарь не поддерживает это имя. Попробуйте другое.")
    except (sounddevice.PortAudioError, BufferError):
        print("Проблема с микрофоном. Проверьте устройство и доступ Windows.")
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
