/** A number as text writes it. The exponent stays within what a number field can hold. */
const DECIMAL = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d{1,3}))?$/iu;

interface Decimal { readonly digits: bigint; readonly scale: number }

function parse(text: string): Decimal | null {
  const found = DECIMAL.exec(text);
  if (!found) return null;
  const [, sign, whole = "", fraction = "", exponent = "0"] = found;
  if (!whole && !fraction) return null;
  const scale = fraction.length - Number(exponent), digits = BigInt(sign + (whole + fraction));
  return scale < 0 ? { digits: digits * 10n ** BigInt(-scale), scale: 0 } : { digits, scale };
}

/** Whether the text is one number, so it can go into `decimalSum`. */
export const isDecimal = (text: string): boolean => parse(text) !== null;

/** The exact sum, written plainly: no exponent and no trailing zeros. */
export function decimalSum(numbers: readonly { readonly value: string; readonly times: number }[]): string {
  const parts = numbers.flatMap(({ value, times }) => { const number = parse(value); return number ? [{ ...number, times: BigInt(times) }] : []; });
  const scale = parts.reduce((most, part) => Math.max(most, part.scale), 0);
  const total = parts.reduce((sum, part) => sum + part.digits * part.times * 10n ** BigInt(scale - part.scale), 0n);
  const digits = String(total < 0n ? -total : total).padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale), fraction = digits.slice(digits.length - scale).replace(/0+$/u, "");
  return (total < 0n ? "-" : "") + whole + (fraction && "." + fraction);
}
