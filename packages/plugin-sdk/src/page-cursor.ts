import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";

/** Stable, trusted identity only. Grants, call IDs and signals are evaluated afresh by each entry. */
export function pageCaller(caller: ActionCallContext & Partial<Pick<ActionExecutionContext, "current_action">>): string {
  const action = caller.current_action, scene = caller.scene_binding, home = caller.home_page;
  return JSON.stringify([
    caller.actor_id, caller.audit_actor_id, caller.actor_kind, caller.audience,
    Object.entries(caller.principal).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0),
    caller.project_id, caller.calling_plugin_uuid, caller.calling_install_id, caller.plugin_install_id, caller.host_plugin?.install_id,
    caller.delegated_by, caller.runtime_session_id, scene && [scene.scene_id, scene.binding_id],
    home && [home.kind, home.project_id, home.page_id, home.version], action && [action.provider_id, action.capability_id, action.version],
  ]);
}

type Field = "text" | "integer" | "number" | "nullableText" | "boolean";
type Position<T extends readonly Field[]> = { -readonly [K in keyof T]: T[K] extends "text" ? string : T[K] extends "nullableText" ? string | null :
  T[K] extends "boolean" ? boolean : number };

const processKey = randomBytes(32);
const invalid = () => new ActionError("actions.input_invalid", "翻页位置已失效，请从第一页重新读取");

/** Only the issuer interprets a position. A durable owner can supply its persisted 256-bit key. */
export function pageCursor<const T extends readonly Field[]>(fields: T, reader: string, resource: readonly unknown[], key: Uint8Array = processKey) {
  const binding = Buffer.from(JSON.stringify([reader, resource, fields]));
  return {
    encode(...position: Position<T>): string {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(binding);
      const bytes = Buffer.concat([cipher.update(JSON.stringify(position), "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url");
    },
    decode(token: string | null | undefined, invalidToken: () => Error = invalid): Position<T> | null {
      if (token == null) return null;
      try {
        const bytes = Buffer.from(token, "base64url");
        if (bytes.length <= 28 || bytes.toString("base64url") !== token) throw invalid();
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAAD(binding);
        decipher.setAuthTag(bytes.subarray(12, 28));
        const value: unknown = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
        if (!Array.isArray(value) || value.length !== fields.length || !fields.every((type, i) => {
          const part: unknown = value[i];
          if (type === "integer") return Number.isSafeInteger(part);
          if (type === "number") return Number.isFinite(part);
          if (type === "boolean") return typeof part === "boolean";
          return typeof part === "string" || (type === "nullableText" && part === null);
        })) throw invalid();
        return value as Position<T>;
      } catch { throw invalidToken(); }
    },
  };
}
