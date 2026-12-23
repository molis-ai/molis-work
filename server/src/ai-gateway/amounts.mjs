/**
 * Lossless decimal integer helpers for the AI gateway.
 *
 * Cross-service JSON and D1 storage use canonical decimal strings. Every value is checked
 * against SQLite's signed 64-bit range before it is bound with CAST(? AS INTEGER). Floats,
 * exponents, signs on unsigned values, leading zeros and unsafe JS numbers are rejected.
 */

export const SQLITE_INT64_MAX = 9223372036854775807n;
export const SQLITE_INT64_MIN = -9223372036854775808n;

export class DecimalAmountError extends Error {
  constructor(code, field, message = `${code}: ${field}`) {
    super(message);
    this.name = 'DecimalAmountError';
    this.code = code;
    this.field = field;
  }
}

const UNSIGNED_RE = /^(?:0|[1-9][0-9]*)$/u;
const SIGNED_RE = /^(?:0|-?[1-9][0-9]*)$/u;

export function isCanonicalUnsignedString(value) {
  return typeof value === 'string' && UNSIGNED_RE.test(value);
}

export function isCanonicalSignedString(value) {
  return typeof value === 'string' && SIGNED_RE.test(value);
}

function assertRange(value, { signed, field }) {
  const min = signed ? SQLITE_INT64_MIN : 0n;
  if (value < min || value > SQLITE_INT64_MAX) {
    throw new DecimalAmountError('OUT_OF_RANGE', field, `value out of SQLite integer range: ${field}`);
  }
  return value;
}

/** Strict unsigned parser for public JSON/D1 fields. Accepts canonical strings or BigInt. */
export function parseUnsignedDecimal(value, field = 'amount') {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new DecimalAmountError('INVALID_DECIMAL', field, `negative value: ${field}`);
    return assertRange(value, { signed: false, field });
  }
  if (!isCanonicalUnsignedString(value)) {
    throw new DecimalAmountError('INVALID_DECIMAL', field, `not a canonical unsigned decimal string: ${field}`);
  }
  return assertRange(BigInt(value), { signed: false, field });
}

/** Strict signed parser for deltas and gross profit. Accepts canonical strings or BigInt. */
export function parseSignedDecimal(value, field = 'amount') {
  if (typeof value === 'bigint') return assertRange(value, { signed: true, field });
  if (!isCanonicalSignedString(value)) {
    throw new DecimalAmountError('INVALID_DECIMAL', field, `not a canonical signed decimal string: ${field}`);
  }
  return assertRange(BigInt(value), { signed: true, field });
}

export function formatUnsignedDecimal(value, field = 'amount') {
  if (typeof value !== 'bigint' || value < 0n) {
    throw new DecimalAmountError('INVALID_DECIMAL', field, `expected non-negative BigInt: ${field}`);
  }
  return assertRange(value, { signed: false, field }).toString();
}

export function formatSignedDecimal(value, field = 'amount') {
  if (typeof value !== 'bigint') {
    throw new DecimalAmountError('INVALID_DECIMAL', field, `expected BigInt: ${field}`);
  }
  return assertRange(value, { signed: true, field }).toString();
}

/**
 * Storage normalization for monetary/count decimals. Only canonical decimal strings and BigInt
 * are accepted; JS Numbers (including safe integers) are rejected so a value can never pass
 * through floating-point arithmetic.
 */
export function toStorageDecimal(value, field = 'amount', { signed = false } = {}) {
  if (typeof value === 'bigint') {
    return signed ? formatSignedDecimal(value, field) : formatUnsignedDecimal(value, field);
  }
  if (typeof value === 'string') {
    if (signed ? !isCanonicalSignedString(value) : !isCanonicalUnsignedString(value)) {
      throw new DecimalAmountError(
        'INVALID_DECIMAL',
        field,
        `not a canonical ${signed ? 'signed' : 'unsigned'} decimal string: ${field}`,
      );
    }
    return assertRange(BigInt(value), { signed, field }).toString();
  }
  throw new DecimalAmountError('INVALID_DECIMAL', field, `unsupported decimal value: ${field}`);
}

export function toStorageSignedDecimal(value, field = 'amount') {
  return toStorageDecimal(value, field, { signed: true });
}

/** Byte counts come from TextEncoder.byteLength and fit a non-negative safe integer. */
export function parseByteCount(value, field = 'bytes') {
  if (typeof value === 'bigint') {
    if (value < 0n) throw new DecimalAmountError('INVALID_DECIMAL', field, `negative byte count: ${field}`);
    return value;
  }
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new DecimalAmountError('INVALID_DECIMAL', field, `invalid byte count: ${field}`);
  }
  return BigInt(value);
}

export function assertSafeTimestamp(value, field = 'timestamp') {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new DecimalAmountError('INVALID_TIMESTAMP', field, `invalid non-negative timestamp: ${field}`);
  }
  return value;
}

/** Normalize a canonical decimal string or BigInt for lossless status output. */
export function canonicalUnsignedString(value, field = 'amount') {
  return toStorageDecimal(value, field);
}

export function canonicalSignedString(value, field = 'amount') {
  return toStorageDecimal(value, field, { signed: true });
}

/** Round-half-up integer division for signed numerators and positive denominators. */
export function roundDiv(numerator, denominator, field = 'ratio') {
  if (denominator <= 0n) throw new DecimalAmountError('INVALID_DIVISOR', field, `denominator must be positive: ${field}`);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder === 0n) return quotient;
  if (numerator >= 0n) return remainder * 2n >= denominator ? quotient + 1n : quotient;
  return -remainder * 2n >= denominator ? quotient - 1n : quotient;
}
