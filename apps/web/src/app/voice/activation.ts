export const defaultName = "Космора";

export function validName(raw: string) {
  const name = raw.trim().replace(/\s+/gu, " ").normalize("NFC");
  return name.length >= 2 && name.length <= 32 && /^\p{L}+(?:[ -]\p{L}+){0,2}$/u.test(name)
    ? name
    : null;
}

const fold = (s: string) => s.toLowerCase().replaceAll("ё", "е");

// null = unrelated speech, "" = name only, otherwise original command text.
export function addressedText(raw: string, name = defaultName): string | null {
  const valid = validName(name);
  if (!valid) return null;
  const text = raw.normalize("NFC").trim().replace(/\s+/gu, " ");
  const names = fold(valid) === "космора" ? [valid, "Kosmora"] : [valid];
  for (const phrase of [text, text.replace(/^эй[,\s]+/iu, "")]) {
    for (const alias of names) {
      if (fold(phrase.slice(0, alias.length)) !== fold(alias)) continue;
      const rest = phrase.slice(alias.length);
      if (!rest || /^[\s,.:!?—–]/u.test(rest)) return rest.replace(/^[\s,.:!?—–]+/u, "");
    }
  }
  return null;
}

export function wakePhrase(raw: string, name: string, until: number, now: number) {
  const command = addressedText(raw, name);
  if (command === null) return now < until ? raw.trim() : null;
  return command;
}
