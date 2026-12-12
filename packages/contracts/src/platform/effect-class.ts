/** The five effect classes an action declares (113 W1-d). Only `external_send` and `destructive` (C-08) ask by default. A leaf file: the sandbox SDK's declarations resolve it on their own. */
export const EFFECT_CLASSES = ["read", "local_write", "exec", "external_send", "destructive"] as const;
export type EffectClass = typeof EFFECT_CLASSES[number];

/** Effect allowlist for read-only callbacks that may inspect directory metadata without executing writes or metered queries. */
export const READ_ONLY_EFFECTS: readonly EffectClass[] = Object.freeze(["read"]);

/** True when `allowed_effects` permits at most `"read"` (including the empty allowlist). */
export function isReadOnlyEffects(allowed: readonly EffectClass[] | undefined): boolean {
  return allowed !== undefined && allowed.every(effect => effect === "read");
}

/** Narrow an existing effect allowlist without ever widening it (C-11). */
export function narrowAllowedEffects(current: readonly EffectClass[] | undefined, next: readonly EffectClass[]): readonly EffectClass[] {
  return current === undefined ? next : current.filter(effect => next.includes(effect));
}
