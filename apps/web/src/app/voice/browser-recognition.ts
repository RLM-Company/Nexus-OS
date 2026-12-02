export type SpeechResult = {
  resultIndex: number;
  results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
};

export type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechResult) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  onspeechend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

export function browserRecognition() {
  const browser = window as Window & {
    kosmoraDesktopDraft?: unknown;
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  if (browser.kosmoraDesktopDraft) return undefined;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

const errors: Record<string, string> = {
  "not-allowed": "Разрешите доступ к микрофону в настройках сайта и повторите.",
  "service-not-allowed": "Оболочка блокирует распознавание речи.",
  "audio-capture": "Микрофон недоступен. Проверьте, подключён ли он.",
  network: "Сервис распознавания браузера недоступен. Проверьте соединение и повторите.",
  "no-speech": "Речь не распознана. Микрофон не услышал речи.",
  aborted: "Запись прервалась. Добавленный текст сохранён.",
  NotReadableError: "Микрофон занят или его не удалось прочитать.",
  NotAllowedError: "Разрешите доступ к микрофону в настройках сайта и повторите.",
  NotFoundError: "Микрофон недоступен. Проверьте, подключён ли он."
};

export function recognitionNotice(code: string) {
  return Object.hasOwn(errors, code)
    ? errors[code]!
    : "Распознавание завершилось ошибкой. Попробуйте ещё раз.";
}

export function abortRecognition(instance: Recognition) {
  instance.onresult = instance.onerror = instance.onend = instance.onspeechend = null;
  try {
    instance.abort();
  } catch {
    // The browser may already have released its recording session.
  }
}
