/** Subscription and model settings use 100,000,000 units per credit. Keep tiny amounts visible. */
export function creditParts(abs: bigint, digits: number, fixed: boolean) {
  const minUnit = 10n ** BigInt(Math.max(0, 8 - digits));
  let keep = digits;
  if (abs < minUnit) {
    const frac = abs.toString().padStart(8, "0");
    const firstNonZero = frac.search(/[1-9]/u);
    keep = firstNonZero === -1 ? digits : Math.min(8, firstNonZero + 2);
  }
  const shift = 8 - keep;
  const rounded = shift > 0
    ? (abs + (10n ** BigInt(shift)) / 2n) / (10n ** BigInt(shift))
    : abs;
  const raw = rounded.toString().padStart(keep + 1, "0");
  const intPart = raw.slice(0, raw.length - keep);
  let fracPart = keep > 0 ? raw.slice(-keep) : "";
  if (!fixed || keep > digits) fracPart = fracPart.replace(/0+$/u, "");
  return { intPart, fracPart };
}

/** Keep the model card's two decimals, except for a carry into the next whole credit. */
export function managedCreditText(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return null;
  const units = BigInt(value);
  const { intPart, fracPart } = creditParts(units, 2, true);
  return BigInt(intPart) > units / 100_000_000n ? intPart : intPart + "." + fracPart;
}
