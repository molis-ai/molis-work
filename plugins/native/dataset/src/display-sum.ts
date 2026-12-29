/** Use grouped digits only when the number and the default three fractional digits keep the exact sum. */
export function displaySum(sum: string): number | { decimal: string } {
  const value = Number(sum);
  return String(value) === sum && !/[.][0-9]{4}/u.test(sum) ? value : { decimal: sum };
}
