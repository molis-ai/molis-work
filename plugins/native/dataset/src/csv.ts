import type { DatasetColumnType } from "./contract.js";

/** The same record boundaries and errors for the local preview and the stored import. */
export function csvRecords(input: string, invalid: (message: string, problem: "quote" | "unclosed" | "extra") => Error): string[][] {
  const text = input.replace(/^\ufeff/u, "");
  const records: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closed = false, started = false;
  const endRow = () => { if (started || row.length || cell) records.push([...row, cell]); row = []; cell = ""; closed = false; started = false; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
      continue;
    }
    if (char === ",") { row.push(cell); cell = ""; closed = false; started = true; }
    else if (char === "\n" || char === "\r") { if (char === "\r" && text[i + 1] === "\n") i++; endRow(); }
    else if (char === '"' && cell === "" && !closed) { quoted = true; started = true; }
    else {
      if (closed || char === '"') throw invalid("Invalid quoting in a CSV field", "quote");
      cell += char; started = true;
    }
  }
  if (quoted) throw invalid("Unterminated quoted CSV field", "unclosed");
  endRow();
  if (records.some(row => row.length > records[0]!.length)) throw invalid("A CSV row has more fields than the header", "extra");
  return records;
}

export function inferColumnType(values: readonly string[]): DatasetColumnType {
  const filled = values.map((value) => value.trim()).filter((value) => value.length > 0);
  if (filled.length === 0) return "text";
  if (filled.every((value) => /^-?\d+(?:\.\d+)?$/.test(value))) return "number";
  if (filled.every((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))) return "date";
  return "text";
}
