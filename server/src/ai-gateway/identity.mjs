/**
 * Stable identities for the AI gateway.
 *
 * Guard routing, D1 ledger rows, body-free receipts and recovery all bind the same
 * four-tuple (owner_kind, owner_id, actor_user_id, request_id). A request id from one
 * subject must never collide with or interfere with another subject's operation.
 */

const ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;
const FNV_PRIME = 0x100000001b3n;
const FNV_MASK = (1n << 64n) - 1n;

export function isValidGatewayId(value) {
  return typeof value === 'string' && ID_RE.test(value);
}

export function fourTupleOf({ ownerKind, ownerId, actorUserId, requestId }) {
  return { ownerKind, ownerId, actorUserId, requestId };
}

export function fourTupleKey({ ownerKind, ownerId, actorUserId, requestId }) {
  return JSON.stringify([ownerKind, ownerId, actorUserId, requestId]);
}

/** Deterministic Durable Object name scoped to the full four-tuple. */
export function guardObjectName(identity) {
  return fourTupleKey(identity);
}

function fnv1a64(bytes, seed) {
  let hash = seed;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

/** Deterministic, length-bounded ASCII attempt id unique per four-tuple. */
export async function deriveAttemptId(identity) {
  const bytes = new TextEncoder().encode(fourTupleKey(identity));
  const left = fnv1a64(bytes, 0xcbf29ce484222325n);
  const right = fnv1a64(bytes, 0x84222325cbf29ce4n);
  return `att_${left}${right}`;
}

export function identityFromOwner({ owner, subject, requestId }) {
  return fourTupleOf({
    ownerKind: owner.kind,
    ownerId: owner.id,
    actorUserId: subject.userId,
    requestId,
  });
}
