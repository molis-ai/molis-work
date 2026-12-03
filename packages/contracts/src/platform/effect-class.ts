/** The five effect classes an action declares (113 W1-d). Only `external_send` and `destructive` (C-08) ask by default. A leaf file: the sandbox SDK's declarations resolve it on their own. */
export const EFFECT_CLASSES = ["read", "local_write", "exec", "external_send", "destructive"] as const;
export type EffectClass = typeof EFFECT_CLASSES[number];
