/** What Excel's number formats make of a cell's number, the one rule both workbook readers (`ooxml-extract.ts`, `office-binary/excel.ts`) follow. */

/** Excel's built-in date and time formats, the East Asian ones included; 46 counts hours past a day. */
const isBuiltInDate = (id: number) => (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
const ELAPSED_HOURS = 46;

/** Elapsed hours, a date, or neither. */
export type ExcelNumberKind = "date" | "elapsed" | undefined;

const twoDigits = (value: number) => String(value).padStart(2, "0");

/** What a written number format makes of its number. The format's letters are Excel's own syntax. */
function writtenKind(format: string): ExcelNumberKind {
  // Excel takes no format longer than this.
  if (format.length > 255) return undefined;
  const section = format.replace(/"[^"]*"|\\.|[_*]./gu, "").split(";")[0]!;
  if (/\[[hms]+\]/iu.test(section)) return "elapsed";
  return /[ymdhs]/iu.test(section.replace(/\[[^\]]*\]/gu, "")) ? "date" : undefined;
}

/** The kind of each of a workbook's cell formats: by the format the workbook writes for the id, else by Excel's built-in one. */
export function excelNumberKinds(cellFormats: readonly number[], written: ReadonlyMap<number, string>): ExcelNumberKind[] {
  return cellFormats.map(id => {
    const format = written.get(id);
    return format !== undefined ? writtenKind(format) : id === ELAPSED_HOURS ? "elapsed" : isBuiltInDate(id) ? "date" : undefined;
  });
}

/** A day count as ISO date and time: the raw serial number would mean nothing to a reader. */
function dateText(serial: number, epoch1904: boolean, elapsed: boolean): string | undefined {
  if (serial < 0 || serial >= 2_958_466) return undefined;
  const seconds = Math.round(serial * 86_400), day = Math.floor(seconds / 86_400), rest = seconds % 86_400;
  // Rounding to the nearest second can carry into year 10000. The 1904 calendar starts 1,462 days later.
  if (!elapsed && day >= 2_958_466 - (epoch1904 ? 1462 : 0)) return undefined;
  const minutes = twoDigits(Math.floor(rest / 60) % 60), tail = rest % 60 ? `:${twoDigits(rest % 60)}` : "";
  if (elapsed) return `${Math.floor(seconds / 3600)}:${minutes}${tail}`;
  const time = `${twoDigits(Math.floor(rest / 3600))}:${minutes}${tail}`;
  if (!day) return time;
  // Excel's 1900 calendar has a 29 February that never was; days after it are one ahead.
  const date = !epoch1904 && day === 60 ? "1900-02-29"
    : new Date(Date.UTC(epoch1904 ? 1904 : 1899, epoch1904 ? 0 : 11, (epoch1904 ? 1 : day < 60 ? 31 : 30) + day)).toISOString().slice(0, 10);
  return rest ? `${date} ${time}` : date;
}

/** A cell's number as it is read: a date where its format makes it one, else the 15 significant digits Excel keeps and shows (0.1 + 0.2 is 0.3 there). */
export function excelNumber(value: number, kind: ExcelNumberKind, epoch1904: boolean): { readonly kind: "number" | "date"; readonly text: string } | undefined {
  if (!Number.isFinite(value)) return undefined;
  const date = kind && dateText(value, epoch1904, kind === "elapsed");
  return date ? { kind: "date", text: date } : { kind: "number", text: String(Number(value.toPrecision(15))) };
}
