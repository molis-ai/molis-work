const FORMULA_START = /^[=+\-@\t\r]/u;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu;

/**
 * A cell of a CSV file a person opens in a spreadsheet (C-05, CSV injection). Text the spreadsheet would run as a formula gets a
 * leading ' in the file only. A cell that is a number and nothing else is never a formula, so it is written as it is.
 */
export const spreadsheetCell = (value: string): string => FORMULA_START.test(value) && !NUMBER.test(value) ? "'" + value : value;
