const FORMULA_START = /^[=+\-@\t\r]/u;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;

const runsAsFormula = (value: string): boolean => FORMULA_START.test(value) && !NUMBER.test(value);

/**
 * A cell of a CSV file a person opens in a spreadsheet (C-05, CSV injection). Text the spreadsheet would run as a formula gets a
 * leading ' in the file only. A cell that is a number and nothing else is never a formula, so it is written as it is.
 */
export const spreadsheetCell = (value: string): string => runsAsFormula(value) ? "'" + value : value;

/** The cell `spreadsheetCell` wrote, read back from a file: only the ' it adds comes off, so a table exported and imported again is the same. */
export const fromSpreadsheetCell = (value: string): string => value.startsWith("'") && runsAsFormula(value.slice(1)) ? value.slice(1) : value;
