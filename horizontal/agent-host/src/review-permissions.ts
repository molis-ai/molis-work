import { resolve } from "node:path";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { mcpToolEffect, type AgentMcpToolFacts } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createHash } from "node:crypto";
import { capability, type EffectClass, type PermissionScope, type PermissionSubject } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";

/**
 * What a decision on one review allows, as its execution owner derived it from the original proposal when the review was asked
 * (105-1a): the UPS target a one-time grant, a lasting allow, a standing rule or the workspace tier is checked against. It is never
 * read back from the card, whose words and flags only present the same facts.
 */
export interface ReviewPermission {
  readonly scope: PermissionScope;
  readonly subject: PermissionSubject;
  readonly capability: string;
  readonly effect: EffectClass;
  readonly mcp?: { project: string; trust?: { serverId: string; identity: string } };
  /**
   * Present when the person may keep this as a lasting allow, and the only case a standing rule or the workspace tier can answer it:
   * an eligible MCP tool or a command inside the Host boundary that names no extra access (S-22), in a round without an explicit work selection.
   */
  readonly lasting?: { readonly label: string; readonly coverage: Readonly<Record<string, unknown>> };
  /** A write into the round's own read-write folder, answered by the folder (spec §5.9 item 38); never kept as an allow of its own. */
  readonly byFolder?: true;
}

export const projectScope = (projectId: string): PermissionScope => ({ kind: "partition", partitionId: projectId });

export const reviewSubject = (pluginId: string): PermissionSubject =>
  pluginId === ASSISTANT_PLUGIN_ID ? { kind: "assistant" } : { kind: "plugin", pluginUuid: pluginId };

/**
 * A file the round writes into its own project folder (`dir:write:<folder>`). `byFolder` when the folder was read-write as the Host read it
 * for the round and the round has no explicit work selection: the folder answers the write, so it is not asked (spec §5.9 item 38, user
 * 2026-12-02 and 2026-12-15).
 */
export function folderWritePermission(owner: { project_id: string; plugin_id: string }, folderId: string, byFolder: boolean): ReviewPermission {
  return { scope: projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.dirWrite(folderId), effect: "local_write",
    ...(byFolder ? { byFolder: true as const } : {}) };
}

/** D-22. Keep only required names and their types, including nested required members. Optional fields never enter the key. */
function requiredShape(root: Record<string, unknown>) {
  // JSON Schema local references can be recursive. Include each required definition once, never the whole $defs catalog.
  const references = new Map<string, unknown>();
  let resolved = true;
  function visit(schema: unknown): unknown {
    if (Array.isArray(schema)) return schema.map(visit);
    if (!isRecord(schema)) return schema;
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const names = Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string").sort() : [];
    const ref = schema.$ref;
    if (typeof ref === "string" && ref !== "#" && !references.has(ref)) {
      references.set(ref, null);
      let target: unknown = ref.startsWith("#/") ? root : undefined;
      for (const part of ref.slice(2).split("/")) {
        let key: string;
        try { key = decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~"); }
        catch { target = undefined; break; }
        target = isRecord(target) && Object.hasOwn(target, key) ? target[key] : undefined;
      }
      if (target === undefined) resolved = false;
      else references.set(ref, visit(target));
    }
    return {
      type: Array.isArray(schema.type) ? [...schema.type].sort() : schema.type,
      required: names.map(name => [name, visit(properties[name])]),
      items: visit(schema.items), prefixItems: visit(schema.prefixItems),
      anyOf: visit(schema.anyOf), oneOf: visit(schema.oneOf), allOf: visit(schema.allOf), ref,
    };
  }
  const shape = visit(root);
  return { shape, references: [...references], resolved };
}

/** Settings and the review card must agree on which grants still apply after a server refresh. */
export function mcpToolTarget(facts: AgentMcpToolFacts) {
  const { server, tool, connection_identity: identity } = facts;
  const required = requiredShape(facts.input_schema);
  const digest = createHash("sha256").update(canonicalJsonText([identity, required], "null")).digest("hex");
  return { key: capability.mcpTool(server, `${tool}#${digest}`), resolved: required.resolved };
}

export function mcpToolPermission(owner: { project_id: string; plugin_id: string }, facts: AgentMcpToolFacts,
  rulesAllowed: boolean, trustedRead: boolean): ReviewPermission {
  const { server, tool, scope, connection_identity: identity, annotations } = facts;
  const target = mcpToolTarget(facts);
  const effect = mcpToolEffect(annotations, trustedRead);
  // C-08. An explicit destructive operation or outbound send still needs the person's confirmation.
  const remember = rulesAllowed && target.resolved && effect !== "read" && effect !== "external_send"
    && annotations?.destructiveHint !== true && annotations?.openWorldHint !== true;
  return { scope, subject: reviewSubject(owner.plugin_id), capability: target.key, effect,
    mcp: { project: owner.project_id, ...(effect === "read" ? { trust: { serverId: server, identity } } : {}) },
    ...(remember ? { lasting: { label: tool, coverage: { kind: "mcp-tool", server, tool } } } : {}) };
}

/** A command as the runtime published it for review (the SDK's `CommandReview`), with the round's original execution root. */
export interface CommandFacts {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly envAllowlist: readonly string[];
  readonly timeoutMs: number;
  readonly escalate: boolean;
  readonly grants?: unknown;
  readonly background?: boolean;
  readonly outlivesRun?: boolean;
  readonly workspacePath?: string;
}

/**
 * One exact command plan. Running outside the sandbox and the extra access it names are part of the key, so an allow of the plain
 * command never covers them (S-22); such a command has no `lasting`, and is approved for this once only.
 */
export function commandPermission(owner: { project_id: string; plugin_id: string }, command: CommandFacts, rulesAllowed: boolean): ReviewPermission {
  const digest = createHash("sha256").update(JSON.stringify([
    command.executable, command.argv, command.cwd, command.workspacePath ?? null, command.envAllowlist, command.timeoutMs,
    command.background === true, command.outlivesRun === true, command.escalate, command.grants ?? null,
  ])).digest("hex").slice(0, 32);
  const inBoundary = !command.escalate && command.grants === undefined;
  return {
    scope: projectScope(owner.project_id), subject: reviewSubject(owner.plugin_id), capability: capability.exec(`cmd:${digest}`), effect: "exec",
    ...(inBoundary && rulesAllowed ? { lasting: {
      label: [command.executable, ...command.argv].join(" ").slice(0, 120),
      coverage: { kind: "command", command: command.executable, args: [...command.argv], cwd: command.workspacePath ? resolve(command.workspacePath, command.cwd) : command.cwd || "." },
    } } : {}),
  };
}

/**
 * Operating a site or an application (the original surface subject): the site's origin or the application's id is the subject, so
 * the grant covers that site or app for any AI in the Home. An upload sends a file out and is its own capability.
 */
export function surfacePermission(subject: { surface: string; action: string; scope: string }, appRulesAllowed: boolean): ReviewPermission | undefined {
  if (subject.surface === "browser") {
    let url: URL;
    try { url = new URL(subject.scope); } catch { return undefined; }
    if (url.protocol !== "http:" && url.protocol !== "https:" || url.origin !== subject.scope) return undefined;
    return { scope: { kind: "home" }, subject: { kind: "browser", origin: url.origin }, effect: "external_send",
      capability: subject.action === "upload" ? "operate:surface:upload" : capability.operateSurface };
  }
  if (subject.surface !== "desktop") return undefined;
  return { scope: { kind: "home" }, subject: { kind: "desktop_app", bundleId: subject.scope }, effect: "external_send",
    capability: appRulesAllowed ? capability.operateSurface : "operate:surface:once" };
}

/** Anything else a person approves once: the review kind itself, in the project the review belongs to. */
export function reviewKindPermission(request: { project_id: string; plugin_id: string; kind: string }): ReviewPermission {
  return { scope: projectScope(request.project_id), subject: reviewSubject(request.plugin_id), capability: capability.action(`review:${request.kind}`), effect: "external_send" };
}
