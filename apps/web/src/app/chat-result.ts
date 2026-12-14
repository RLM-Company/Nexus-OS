export function codeExtension(language: string) {
  const extensions: Record<string, string> = {
    typescript: "ts",
    python: "py",
    javascript: "js",
    shell: "sh",
    bash: "sh",
    ruby: "rb",
    rust: "rs",
    "c++": "cpp",
    "c#": "cs",
    kotlin: "kt",
    markdown: "md",
    diff: "patch",
    yaml: "yaml",
    text: "txt",
    plaintext: "txt",
    powershell: "ps1",
    golang: "go"
  };
  const key = language.toLowerCase();
  if (Object.hasOwn(extensions, key)) return extensions[key]!;
  return /^(js|jsx|ts|tsx|py|java|cpp|c|cs|go|rs|css|html|json|sql|sh|md|php|xml|swift|patch|toml|yml|rb|lua|r|dart|scss)$/.test(
    key
  )
    ? key
    : "txt";
}
export function sheetText(rows: string[][], csv: boolean) {
  return rows
    .map((row) =>
      row
        .map((raw) => {
          const value =
            /^[\s\p{Cc}\u200b-\u200f]*[=+@\-＝＋＠－]/u.test(raw) &&
            !/^[-+]\d+(?:[.,]\d+)?%?$/.test(raw)
              ? "'" + raw
              : raw;
          return csv ? '"' + value.replaceAll('"', '""') + '"' : value.replace(/[\t\r\n]+/g, " ");
        })
        .join(csv ? "," : "\t")
    )
    .join("\r\n");
}
