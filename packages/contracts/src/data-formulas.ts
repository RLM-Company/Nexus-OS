import type { CsvTable, DataSettings } from "./data-workspace.js";

export type FormulaCell = { row: number; column: number };
export type FormulaValue = FormulaCell & { value: string };
export const FORMULA_LIMIT = 2000;
export const FORMULA_LENGTH = 256;
type ErrorCode =
  "#REF!" | "#VALUE!" | "#DIV/0!" | "#NUM!" | "#CYCLE!" | "#NAME?" | "#LIMIT!" | "#PARSE!";
class FormulaError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}
function fail(code: ErrorCode): never {
  throw new FormulaError(code);
}
const bounded = (value: number) =>
  Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : fail("#NUM!");
export function formulaKey(row: number, column: number) {
  return row + ":" + column;
}
export function spreadsheetAddress(row: number, column: number) {
  let name = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name + (row + 2);
}
export function validateFormulaCells(table: CsvTable, settings: DataSettings) {
  const cells = settings.formula_cells ?? [];
  if (!Array.isArray(cells) || cells.length > FORMULA_LIMIT)
    throw Error("Некорректный список формул.");
  const seen = new Set<string>();
  for (const cell of cells) {
    if (
      !cell ||
      !Number.isSafeInteger(cell.row) ||
      !Number.isSafeInteger(cell.column) ||
      cell.row < 0 ||
      cell.row >= table.rows.length ||
      cell.column < 0 ||
      cell.column >= table.headers.length
    )
      throw Error("Некорректные координаты формулы.");
    const key = formulaKey(cell.row, cell.column),
      raw = table.rows[cell.row]![cell.column]!;
    if (
      seen.has(key) ||
      !raw.startsWith("=") ||
      raw.length < 2 ||
      raw.length > FORMULA_LENGTH ||
      !raw.isWellFormed()
    )
      throw Error("Некорректная формула или повтор координат.");
    seen.add(key);
  }
}
type SheetReference = FormulaCell & { sheet?: string };
const cellToken = /^(?:'([^'\r\n]{1,31})'!)?([A-Z]{1,3})([1-9]\d{0,5})$/u;
function reference(text: string): SheetReference {
  const match = cellToken.exec(text);
  if (!match) fail("#REF!");
  let column = 0;
  for (const char of match[2]!) column = column * 26 + char.charCodeAt(0) - 64;
  return {
    row: Number(match[3]) - 2,
    column: column - 1,
    ...(match[1] ? { sheet: match[1].normalize("NFC").toUpperCase() } : {})
  };
}
function numeric(raw: string) {
  const text = raw.trim();
  if (!text) return null;
  if (!/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/u.test(text)) return null;
  const n = Number(text.replace(",", "."));
  return Number.isFinite(n) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : null;
}
function decimal(n: number): string {
  const s = String(n);
  if (!s.includes("e")) return s;
  const [mantissa, exponent] = s.split("e");
  const sign = mantissa!.startsWith("-") ? "-" : "",
    digits = mantissa!.replace(/^-/, "").replace(".", "");
  const point = mantissa!.replace(/^-/, "").split(".")[0]!.length + Number(exponent);
  return (
    sign +
    (point <= 0
      ? "0." + "0".repeat(-point) + digits
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : digits.slice(0, point) + "." + digits.slice(point))
  );
}
type Read = (cell: SheetReference, aggregate: boolean) => number | null;
class Parser {
  private at = 0;
  private depth = 0;
  constructor(
    private readonly tokens: string[],
    private readonly read: Read,
    private readonly tick: () => void
  ) {}
  private peek() {
    return this.tokens[this.at];
  }
  private take() {
    this.tick();
    return this.tokens[this.at++];
  }
  private accept(s: string) {
    if (this.peek() !== s) return false;
    this.take();
    return true;
  }
  private require(s: string) {
    if (!this.accept(s)) fail("#PARSE!");
  }
  private nested<T>(fn: () => T): T {
    if (++this.depth > 32) fail("#LIMIT!");
    try {
      return fn();
    } finally {
      this.depth--;
    }
  }
  run() {
    const n = this.expr();
    if (this.peek() !== undefined) fail("#PARSE!");
    return bounded(n);
  }
  private expr(): number {
    let n = this.term();
    while (this.peek() === "+" || this.peek() === "-") {
      const op = this.take(),
        right = this.term();
      n = bounded(op === "+" ? n + right : n - right);
    }
    return n;
  }
  private term(): number {
    let n = this.unary();
    while (this.peek() === "*" || this.peek() === "/") {
      const op = this.take(),
        right = this.unary();
      if (op === "/" && right === 0) fail("#DIV/0!");
      n = bounded(op === "*" ? n * right : n / right);
    }
    return n;
  }
  private unary(): number {
    if (this.accept("+")) return this.nested(() => this.unary());
    if (this.accept("-")) return this.nested(() => -this.unary());
    const n = this.primary();
    return this.accept("^") ? bounded(n ** this.nested(() => this.unary())) : n;
  }
  private primary(): number {
    if (this.accept("(")) {
      const n = this.nested(() => this.expr());
      this.require(")");
      return n;
    }
    const token = this.take();
    if (!token) fail("#PARSE!");
    if (/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(token)) return bounded(Number(token));
    if (cellToken.test(token)) return this.read(reference(token), false) ?? 0;
    if (/^[A-Z]+$/u.test(token) && this.accept("(")) return this.nested(() => this.call(token));
    return fail("#PARSE!");
  }
  private call(name: string): number {
    if (!["SUM", "AVERAGE", "MIN", "MAX", "COUNT", "ABS", "ROUND"].includes(name)) fail("#NAME?");
    const args: number[] = [];
    if (this.peek() !== ")") {
      do {
        const start = this.peek(),
          second = this.tokens[this.at + 1];
        if (
          start &&
          cellToken.test(start) &&
          (second === ":" || second === "," || second === ";" || second === ")")
        ) {
          this.take();
          const a = reference(start);
          if (this.accept(":")) {
            const b = reference(this.take() ?? "");
            if (b.sheet && b.sheet !== a.sheet) fail("#REF!");
            if (
              b.row < a.row ||
              b.column < a.column ||
              (b.row - a.row + 1) * (b.column - a.column + 1) > 10000
            )
              fail("#LIMIT!");
            for (let r = a.row; r <= b.row; r++)
              for (let c = a.column; c <= b.column; c++) {
                const value = this.read(
                  { row: r, column: c, ...(a.sheet ? { sheet: a.sheet } : {}) },
                  true
                );
                if (value !== null) args.push(value);
              }
          } else {
            const value = this.read(a, true);
            if (value !== null) args.push(value);
          }
        } else args.push(this.expr());
      } while (this.accept(",") || this.accept(";"));
    }
    this.require(")");
    if (name === "COUNT") return args.length;
    if (name === "ABS") {
      if (args.length !== 1) fail("#VALUE!");
      return Math.abs(args[0]!);
    }
    if (name === "ROUND") {
      if (args.length !== 2 || !Number.isInteger(args[1]) || Math.abs(args[1]!) > 10)
        fail("#VALUE!");
      const factor = 10 ** args[1]!,
        v = args[0]!;
      return bounded((Math.sign(v) * Math.round(Math.abs(v) * factor)) / factor);
    }
    if (!args.length) {
      if (name === "AVERAGE") fail("#DIV/0!");
      return 0;
    }
    if (name === "MIN" || name === "MAX")
      return args.reduce((a, b) => (name === "MIN" ? Math.min(a, b) : Math.max(a, b)));
    const sum = args.reduce((a, b) => bounded(a + b), 0);
    return name === "AVERAGE" ? bounded(sum / args.length) : sum;
  }
}
function tokenize(raw: string) {
  const tokens: string[] = [];
  const lexer =
    /\s*('[^'\r\n]{1,31}'![A-Za-z]{1,3}[1-9]\d{0,5}|\d+(?:\.\d*)?|\.\d+|[A-Za-z]+[0-9]*|[+\-*/^():,;])/guy;
  const input = raw.slice(1).trim();
  let end = 0;
  while (end < input.length) {
    lexer.lastIndex = end;
    const match = lexer.exec(input);
    if (!match) fail("#PARSE!");
    tokens.push(match[1]!.toUpperCase());
    end = lexer.lastIndex;
  }
  return tokens;
}
/** Only marked cells are interpreted. No eval, external links, network, or external workbook references. */
export type FormulaSheet = { id: string; name: string; table: CsvTable; settings: DataSettings };
export function calculateWorkbookFormulas(
  sheets: readonly FormulaSheet[],
  activeId: string
): FormulaValue[] {
  const byName = new Map<string, number>(),
    marked = new Set<string>();
  const keyOf = (index: number, cell: FormulaCell) =>
    index + ":" + formulaKey(cell.row, cell.column);
  let count = 0;
  for (const [index, sheet] of sheets.entries()) {
    validateFormulaCells(sheet.table, sheet.settings);
    const name = sheet.name.normalize("NFC").toUpperCase();
    if (byName.has(name)) throw Error("Повтор имени листа.");
    byName.set(name, index);
    for (const cell of sheet.settings.formula_cells ?? []) {
      marked.add(keyOf(index, cell));
      if (++count > FORMULA_LIMIT) throw Error("Превышен лимит формул книги.");
    }
  }
  const activeIndex = sheets.findIndex((sheet) => sheet.id === activeId);
  if (activeIndex < 0) throw Error("Активный лист отсутствует.");
  const cache = new Map<string, number | ErrorCode>(),
    active = new Set<string>();
  let steps = 0;
  const tick = () => {
    if (++steps > 250000) fail("#LIMIT!");
  };
  const calc = (index: number, cell: FormulaCell): number => {
    const key = keyOf(index, cell),
      cached = cache.get(key);
    if (cached !== undefined) {
      if (typeof cached === "string") fail(cached);
      return cached;
    }
    if (active.has(key)) fail("#CYCLE!");
    if (active.size >= 64) fail("#LIMIT!");
    active.add(key);
    try {
      tick();
      const raw = sheets[index]!.table.rows[cell.row]![cell.column]!;
      const value = new Parser(
        tokenize(raw),
        (reference, aggregate) => read(index, reference, aggregate),
        tick
      ).run();
      cache.set(key, value);
      return value;
    } catch (error) {
      const code = error instanceof FormulaError ? error.code : "#PARSE!";
      cache.set(key, code);
      return fail(code);
    } finally {
      active.delete(key);
    }
  };
  const read = (index: number, cell: SheetReference, aggregate: boolean): number | null => {
    tick();
    const target = cell.sheet === undefined ? index : byName.get(cell.sheet);
    if (target === undefined) fail("#REF!");
    const table = sheets[target]!.table;
    if (
      cell.row < 0 ||
      cell.row >= table.rows.length ||
      cell.column < 0 ||
      cell.column >= table.headers.length
    )
      fail("#REF!");
    if (marked.has(keyOf(target, cell))) return calc(target, cell);
    const raw = table.rows[cell.row]![cell.column]!,
      n = numeric(raw);
    if (n === null && !aggregate && raw.trim()) fail("#VALUE!");
    return n;
  };
  return (sheets[activeIndex]!.settings.formula_cells ?? []).map((cell) => {
    try {
      return { ...cell, value: decimal(calc(activeIndex, cell)) };
    } catch (error) {
      return { ...cell, value: error instanceof FormulaError ? error.code : "#PARSE!" };
    }
  });
}
export function calculateTableFormulas(table: CsvTable, settings: DataSettings): FormulaValue[] {
  return calculateWorkbookFormulas([{ id: "single", name: "Лист 1", table, settings }], "single");
}
export function materializeFormulaValues(
  table: CsvTable,
  values: readonly FormulaValue[]
): CsvTable {
  if (!values.length) return table;
  const rows = table.rows.slice(),
    copied = new Set<number>();
  for (const cell of values) {
    if (!copied.has(cell.row)) {
      rows[cell.row] = rows[cell.row]!.slice();
      copied.add(cell.row);
    }
    rows[cell.row]![cell.column] = cell.value;
  }
  return { ...table, rows };
}
