import type { SkillRef } from "../services/agent-definitions.js";
import { ActionError } from "./action-errors-and-client.js";
import type { ActionSchema } from "./action-types-meta.js";

// ── object-schema.ts ──

/**
 * An object schema that keeps its literals, so `inputSchemaFor` can read it. Every field is required
 * unless `required` says otherwise. For the contracts' own schemas: no subpath exports it, and authors have the SDK's `objectSchema`.
 */
export const objectSchema = <const P extends Readonly<Record<string, unknown>>, const R extends readonly (keyof P & string)[] = readonly (keyof P & string)[]>(properties: P, required?: R) =>
  ({ type: "object", properties, required: (required ?? Object.keys(properties)) as R } as const);

// ── effect-class.ts ──

/** The five effect classes an action declares (113 W1-d). Only `external_send` and `destructive` (C-08) ask by default. A leaf file: the sandbox SDK's declarations resolve it on their own. */
export const EFFECT_CLASSES = ["read", "local_write", "exec", "external_send", "destructive"] as const;
export type EffectClass = typeof EFFECT_CLASSES[number];

/** Effect allowlist for read-only callbacks that may inspect directory metadata without executing writes or metered queries. */
export const READ_ONLY_EFFECTS: readonly EffectClass[] = /* @__PURE__ */ Object.freeze(["read"]);

/** True when `allowed_effects` permits at most `"read"` (including the empty allowlist). */
export function isReadOnlyEffects(allowed: readonly EffectClass[] | undefined): boolean {
  return allowed !== undefined && allowed.every(effect => effect === "read");
}

/** Narrow an existing effect allowlist without ever widening it (C-11). */
export function narrowAllowedEffects(current: readonly EffectClass[] | undefined, next: readonly EffectClass[]): readonly EffectClass[] {
  return current === undefined ? next : current.filter(effect => next.includes(effect));
}

// ── local-person.ts ──

/**
 * The person at this machine, as every local entry names them: the Web workbench, the trusted management CLI and MCP, and
 * the Host's own setup on their behalf. One Home has one such person; records already written carry this id, so its value
 * never changes. Telling several people apart is a different identity model (see repository-anti-corruption §4.19).
 */
export const LOCAL_PERSON_ACTOR_ID = "web-user";

// ── blueprint-source.ts ──

/** Blueprints owns this source identity. It carries neither installation nor caller authority. */
export type BlueprintSource =
  | { kind: "package"; plugin_id: string }
  | { kind: "draft"; draft_id: string; revision: number }
  /** What the person saved from a space of theirs (118-4). Editing it changes what the next space gets, never one already made. */
  | { kind: "saved"; setup_id: string };

export type BlueprintPartOrigin = { source: BlueprintSource; part_id: string };

export const nonEmptyString = { type: "string", minLength: 1 } as const;
export const blueprintDraftSourceSchema = objectSchema({
  kind: { const: "draft" },
  draft_id: nonEmptyString,
  revision: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
});

export const BLUEPRINT_SOURCE_SCHEMA = { oneOf: [
  objectSchema({ kind: { const: "package" }, plugin_id: nonEmptyString }),
  blueprintDraftSourceSchema,
  objectSchema({ kind: { const: "saved" }, setup_id: nonEmptyString }),
] } as const satisfies ActionSchema;

export const BLUEPRINT_PART_ORIGIN_SCHEMA = objectSchema({
  source: BLUEPRINT_SOURCE_SCHEMA,
  part_id: nonEmptyString,
});

// ── skill-ref-schema.ts ──

// Shared here so the work executor and skills actions can use the same contracts without a runtime import cycle.
const id = { type: "string", minLength: 1, maxLength: 200 } as const;

export const skillRefSchema = objectSchema({
  source: objectSchema({ kind: { const: "plugin" }, plugin_id: id }),
  skill_id: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,199}$" },
});

export const skillSelectionSchema = objectSchema({
  ...skillRefSchema.properties, install_id: id,
});

/** A role's or Character's Skills (`skills`): each named once, by plugin and Skill id. */
export function parseSkillRefs(value: unknown): SkillRef[] {
  const valid = (ref: unknown): ref is SkillRef => {
    const x = ref as Partial<SkillRef> | null;
    return typeof x === "object" && x !== null && x.source?.kind === "plugin" && typeof x.source.plugin_id === "string"
      && Boolean(x.source.plugin_id) && x.source.plugin_id.length <= 200 && typeof x.skill_id === "string" && /^[a-z0-9][a-z0-9-]{0,199}$/.test(x.skill_id);
  };
  if (!Array.isArray(value) || !value.every(valid)) throw new ActionError("actions.reference_invalid", "Expected a list of plugin skill references with a plugin_id and skill_id", { text_key: "common.error.invalid" });
  const keys = value.map(ref => `${ref.source.plugin_id}\0${ref.skill_id}`);
  if (new Set(keys).size !== keys.length) throw new ActionError("actions.reference_invalid", "Duplicate skill reference", { text_key: "common.error.invalid" });
  return value.map(ref => ({ source: { kind: "plugin", plugin_id: ref.source.plugin_id }, skill_id: ref.skill_id }));
}

// ── account-dto.ts ──

// Generated from Auth unified-account 2.0.0 schemas.json; do not hand-edit business enums.
// Source digest: 54f7059e95dec596d0631a01e7237e533f7545ef3ef38c01dd14d17469a89cdc
export type AccountView = ({ readonly state: "ANONYMOUS" | "EXPIRED" }) | ({ readonly state: "AUTHENTICATED"; readonly user: UserView; readonly session: SessionView; readonly capabilities: ReadonlyArray<PlatformCapability> }) | ({ readonly state: "OFFLINE_CACHED"; readonly user: UserView });
export type AuditEvent = { readonly auditEventId: Id; readonly actorUserId: Id; readonly actorDisplayName?: (string) | (null); readonly tenantName?: (DisplayName) | (null); readonly operation: Id; readonly target: { readonly kind: Id; readonly id: Id }; readonly tenantId: (Id) | (null); readonly occurredAt: Timestamp; readonly result: "SUCCEEDED" | "DENIED"; readonly changes: (ReadonlyArray<{ readonly field: Id; readonly before: (string) | (null); readonly after: (string) | (null); readonly capability?: Id; readonly role?: "OWNER" | "ADMIN" | "MEMBER" | "SELF" }>) | (null); readonly reason?: (string) | (null); readonly requestId?: Id };
export type ClientEnvironmentConfig = ({ readonly environmentId: Id; readonly authOrigin: string; readonly productOrigin: string; readonly clientId: Id; readonly redirectAllowlist: ReadonlyArray<HttpUrl>; readonly environmentKind: "LOCAL" | "TEST"; readonly deliveryMode: "MOCK" | "LIVE"; readonly providerMode: "MOCK" | "LIVE" }) | ({ readonly environmentId: Id; readonly authOrigin: string; readonly productOrigin: string; readonly clientId: Id; readonly redirectAllowlist: ReadonlyArray<HttpUrl>; readonly environmentKind: "PRODUCTION"; readonly deliveryMode: "LIVE"; readonly providerMode: "LIVE" });
export type DisplayName = string;
export type Email = string;
export type HttpUrl = string;
export type Id = string;
export type Invitation = { readonly invitationId: Id; readonly tenantId: Id; readonly targetSummary: string; readonly status: "PENDING" | "ACCEPTED" | "DECLINED" | "REVOKED" | "EXPIRED"; readonly expiresAt: Timestamp; readonly version: Version };
export type LoginCapabilities = { readonly methods: ReadonlyArray<"ACCOUNT_PASSWORD" | "EMAIL_CODE" | "PHONE_OTP" | "GOOGLE" | "GITHUB"> };
export type LoginMethod = { readonly bindingId: Id; readonly type: LoginMethodType; readonly maskedLabel: string; readonly verified: boolean; readonly usableForLogin: boolean };
export type LoginMethodsView = { readonly loginMethods: ReadonlyArray<LoginMethod>; readonly version: Version };
export type LoginMethodType = "EMAIL" | "PHONE" | "GOOGLE" | "GITHUB";
export type Membership = { readonly membershipId: Id; readonly tenantId: Id; readonly userId: Id; readonly role: TenantRole; readonly status: "ACTIVE" | "LEFT" | "REMOVED"; readonly version: Version };
export type MembershipPage = { readonly items: ReadonlyArray<TenantMember>; readonly nextCursor: (string) | (null) };
export type MeView = { readonly user: UserView; readonly loginMethods: ReadonlyArray<LoginMethod>; readonly passwordEnabled: boolean; readonly session: SessionView; readonly platformCapabilities: ReadonlyArray<PlatformCapability> };
export type OwnershipTransfer = { readonly transferId: Id; readonly tenantId: Id; readonly fromMembershipId: Id; readonly toMembershipId: Id; readonly status: "PENDING" | "ACCEPTED" | "CANCELLED" | "EXPIRED"; readonly expiresAt: Timestamp; readonly version: Version };
export type PlatformCapability = "TENANT_CREATE" | "TENANT_READ" | "TENANT_STATUS" | "AUDIT_READ" | "APPLICATION_READ" | "APPLICATION_WRITE" | "CLIENT_READ" | "CLIENT_WRITE" | "USER_READ" | "USER_STATUS" | "USER_EMAIL_WRITE" | "PLATFORM_PERMISSION_WRITE";
export type PlatformTenantView = { readonly tenantId: Id; readonly name: DisplayName; readonly status: "ACTIVE" | "DISABLED"; readonly ownerUserId: Id; readonly version: Version; readonly createdAt?: Timestamp; readonly updatedAt?: Timestamp; readonly memberCount?: Version; readonly ownerDisplayName?: (string) | (null); readonly ownerEmail?: (string) | (null); readonly members?: MembershipPage; readonly recentAudit?: ReadonlyArray<AuditEvent> };
export type PngDataUrl = string;
export type ProductReauthenticationRequest = ({ readonly method: "EMAIL_PASSWORD"; readonly operation: "BIND_METHOD"; readonly target: { readonly method: LoginMethodType }; readonly useSession?: boolean }) | ({ readonly method: "EMAIL_PASSWORD"; readonly operation: "REPLACE_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "EMAIL_PASSWORD"; readonly operation: "UNLINK_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "EMAIL_PASSWORD"; readonly operation: "CHANGE_PASSWORD"; readonly target: { readonly kind: "PASSWORD" }; readonly useSession?: boolean }) | ({ readonly method: "PHONE_OTP"; readonly operation: "BIND_METHOD"; readonly target: { readonly method: LoginMethodType }; readonly useSession?: boolean }) | ({ readonly method: "PHONE_OTP"; readonly operation: "REPLACE_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "PHONE_OTP"; readonly operation: "UNLINK_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "PHONE_OTP"; readonly operation: "CHANGE_PASSWORD"; readonly target: { readonly kind: "PASSWORD" }; readonly useSession?: boolean }) | ({ readonly method: "GOOGLE"; readonly operation: "BIND_METHOD"; readonly target: { readonly method: LoginMethodType }; readonly useSession?: boolean }) | ({ readonly method: "GOOGLE"; readonly operation: "REPLACE_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "GOOGLE"; readonly operation: "UNLINK_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "GOOGLE"; readonly operation: "CHANGE_PASSWORD"; readonly target: { readonly kind: "PASSWORD" }; readonly useSession?: boolean }) | ({ readonly method: "GITHUB"; readonly operation: "BIND_METHOD"; readonly target: { readonly method: LoginMethodType }; readonly useSession?: boolean }) | ({ readonly method: "GITHUB"; readonly operation: "REPLACE_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "GITHUB"; readonly operation: "UNLINK_METHOD"; readonly target: { readonly bindingId: Id }; readonly useSession?: boolean }) | ({ readonly method: "GITHUB"; readonly operation: "CHANGE_PASSWORD"; readonly target: { readonly kind: "PASSWORD" }; readonly useSession?: boolean });
export type ProductTransactionRequest = ({ readonly returnTo?: string; readonly purpose: "LOGIN"; readonly method: "EMAIL_PASSWORD" }) | ({ readonly returnTo?: string; readonly purpose: "LOGIN"; readonly method: "PHONE_OTP" }) | ({ readonly returnTo?: string; readonly purpose: "LOGIN"; readonly method: "GOOGLE" }) | ({ readonly returnTo?: string; readonly purpose: "LOGIN"; readonly method: "GITHUB" }) | ({ readonly returnTo?: string; readonly purpose: "LOGIN"; readonly method: "ACCOUNT_PASSWORD" }) | ({ readonly returnTo?: string; readonly purpose: "LOGIN"; readonly method: "EMAIL_CODE" }) | ({ readonly returnTo?: string; readonly purpose: "EMAIL_SIGNUP"; readonly method: "EMAIL_CODE" }) | ({ readonly returnTo?: string; readonly purpose: "PASSWORD_RESET"; readonly method: "EMAIL_CODE" }) | ({ readonly returnTo?: string; readonly purpose: "BIND"; readonly method: "EMAIL_CODE"; readonly reauthHandle: Id }) | ({ readonly returnTo?: string; readonly purpose: "REPLACE"; readonly method: "EMAIL_CODE"; readonly reauthHandle: Id; readonly bindingId: Id }) | ({ readonly returnTo?: string; readonly purpose: "BIND"; readonly method: "PHONE_OTP"; readonly reauthHandle: Id }) | ({ readonly returnTo?: string; readonly purpose: "REPLACE"; readonly method: "PHONE_OTP"; readonly reauthHandle: Id; readonly bindingId: Id }) | ({ readonly returnTo?: string; readonly purpose: "BIND"; readonly method: "GOOGLE"; readonly reauthHandle: Id }) | ({ readonly returnTo?: string; readonly purpose: "REPLACE"; readonly method: "GOOGLE"; readonly reauthHandle: Id; readonly bindingId: Id }) | ({ readonly returnTo?: string; readonly purpose: "BIND"; readonly method: "GITHUB"; readonly reauthHandle: Id }) | ({ readonly returnTo?: string; readonly purpose: "REPLACE"; readonly method: "GITHUB"; readonly reauthHandle: Id; readonly bindingId: Id });
export type ProfileUpdateRequest = { readonly displayName?: DisplayName; readonly avatarDataUrl?: (PngDataUrl) | (null); readonly expectedVersion: Version } & ({ readonly displayName: DisplayName } | { readonly avatarDataUrl: (PngDataUrl) | (null) });
export type Scope = ({ readonly kind: "PERSONAL" }) | ({ readonly kind: "TENANT"; readonly tenantId: Id });
export type SessionView = { readonly loginSessionId: Id; readonly applicationId: Id; readonly clientId: Id; readonly authenticatedAt: Timestamp; readonly lastActiveAt: Timestamp; readonly idleExpiresAt: Timestamp; readonly absoluteExpiresAt: Timestamp; readonly sessionRevision: Version };
export type TenantCreationPolicyView = { readonly mode: "SELF_SERVICE" | "PLATFORM_ONLY" };
export type TenantMember = { readonly membershipId: Id; readonly tenantId: Id; readonly userId: Id; readonly role: TenantRole; readonly status: "ACTIVE" | "LEFT" | "REMOVED"; readonly version: Version; readonly displayName: string; readonly email: (string) | (null) };
export type TenantRole = "OWNER" | "ADMIN" | "MEMBER";
export type TenantView = { readonly tenantId: Id; readonly name: DisplayName; readonly status: "ACTIVE" | "DISABLED"; readonly myRole: TenantRole; readonly membershipId: Id; readonly membershipVersion: Version; readonly version: Version };
export type Timestamp = string;
export type UserView = { readonly issuer: HttpUrl; readonly userId: Id; readonly displayName: DisplayName; readonly email: (Email) | (null); readonly avatarUrl: ((HttpUrl) | (PngDataUrl)) | (null); readonly version: Version };
export type Version = number;
