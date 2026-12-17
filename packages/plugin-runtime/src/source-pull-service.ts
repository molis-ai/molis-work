import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PLUGIN_EVIDENCE_READ_PERMISSION, PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION, PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, PLUGIN_SOURCE_PULL_QUERY_PERMISSION,
  type PluginSourcePullClient, type PluginSourceVocabulary, type SourcePullKind, type SourcePullOptions, type SourcePullRequest, type SourcePullResult,
} from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { createPluginConnectorSourceClient, type PluginConnectorPort } from "./source-pull-connector.js";
import { checkedSourcePresentation, checkedSourcePresentationInput } from "@molis-ai/molis-work-plugin-sdk";

/** The connector client lives in its own file and is offered with this service (`services.sourcePull.connector`). */
export { createPluginConnectorSourceClient, type PluginConnectorPort };
import { assertCapturedPluginActionCurrent, currentPluginInvocation, enterPluginRead, inPluginInstance, pluginInvocationReadOnly, type PluginInstance } from "./action-scope.js";

type InvocationScope = NonNullable<ReturnType<typeof currentPluginInvocation>>;

const errors = defineErrorCodes("plugin", {
  source_pull_call_required: "forbidden", source_pull_permission_undeclared: "forbidden", source_pull_action_not_concurrent: "forbidden",
  source_pull_read_only: "forbidden", source_pull_request_invalid: "invalid", source_pull_hold_invalid: "invalid",
});

const OPERATION_ID = /^[A-Za-z0-9._:-]{1,200}$/u;
const EVIDENCE_REF = /^molis-work-evidence\/sha256\/[0-9a-f]{64}$/u;
/** The fields each kind of request may carry, and no others: where a pull goes is the platform's to decide, never an argument. */
const REQUEST_FIELDS: Readonly<Record<SourcePullKind, readonly string[]>> = Object.freeze({
  web_query: ["kind", "operation_id", "source_name", "query", "read_pages"],
});
/** What the Host's side is handed for one pull. `hold` is the plugin's; everything else is the call's own state. */
export interface PluginSourcePullRun {
  /** Told the references of the bodies about to be written; the write waits for it. */
  hold(content_refs: readonly string[]): Promise<void>;
  readonly signal: AbortSignal;
  /** Throws when the call is no longer current (cancelled, revoked, stopped, ended). */
  current(): void;
  /** The same recheck, and the action's own, right before an effect (a body written, a record kept). */
  beforeEffect(): Promise<void>;
}

/** The Host's side: the request's route, the transports, the evidence store. No plugin code chooses any of them. */
export interface PluginSourcePullPort {
  plan(request: SourcePullRequest): { intent_fingerprint: string };
  pull(request: SourcePullRequest, run: PluginSourcePullRun): Promise<SourcePullResult>;
  readEvidence(content_ref: string): string | null;
  /** Pure: no I/O, no state. */
  readonly vocabulary: PluginSourceVocabulary;
  /** Sources through the integration registry; a Host without a registry leaves it out and the plugin gets no `connector`. */
  readonly connector?: PluginConnectorPort;
}

export interface PluginSourcePullGate extends PluginInstance {
  /** The project this activation belongs to: the record of a `per_record` slot is always the call's, and the call's project must be this one. */
  readonly project_id?: string;
  assertActive(): void;
  requireGrant(permission: string): void;
  /**
   * A pure read of a held service (whether an account is connected, a source presentation), asked as a read: the space's default serves
   * an enabled plugin and the person's refusal refuses (总规范 §5.9 统筹口径二十四). Absent, `requireGrant` answers.
   */
  requireRead?(permission: string): void;
}


/**
 * The client a plugin's `services.sourcePull` is. Authority comes from the call the plugin's code is running in, never from an
 * argument (as `services.connections`): this installation's own action declaring the permission (and `scheduling: "concurrent"` to
 * pull), or one of its kept jobs. Outside every call, in a scene, from another installation, and in a read-only call for the
 * methods that write, it refuses. The request is closed: a field the kind does not list is refused before anything leaves.
 */
export function createPluginSourcePullClient(manifest: PluginManifest, port: PluginSourcePullPort, gate: PluginSourcePullGate): PluginSourcePullClient {
  const declared = (permission: string) => manifest.permissions.some(item => item.permission === permission);
  const enter = (permissions: readonly string[], writes: boolean, concurrent: boolean) => {
    const scope = currentPluginInvocation();
    if (!scope || !inPluginInstance(scope, gate) || "scene" in scope) throw errors.source_pull_call_required("Source pulls and evidence reads require an action or job of this plugin", { key: "common.error.forbidden" });
    const permission = permissions.find(item => scope.caller.permissions.includes(item) && ("definition" in scope ? scope.definition.action.permissions.includes(item) : true));
    if (!permission) throw errors.source_pull_permission_undeclared("Caller lacks a declared and granted source permission", { key: "common.error.forbidden" });
    if ("definition" in scope && concurrent && scope.definition.action.scheduling !== "concurrent") throw errors.source_pull_action_not_concurrent("Source pulls require a concurrent action", { key: "common.error.forbidden" });
    if (writes && pluginInvocationReadOnly(scope)) throw errors.source_pull_read_only("A read-only call cannot pull source data", { key: "common.error.forbidden" });
    return { scope, permission };
  };
  const currentFor = (scope: InvocationScope, permission: string, signal?: AbortSignal) => () => {
    signal?.throwIfAborted(); gate.assertActive(); gate.requireGrant(permission);
    assertCapturedPluginActionCurrent(scope, gate); signal?.throwIfAborted();
  };
  const entered = (request: unknown, writes: boolean) => {
    const checked = checkedRequest(request);
    return { checked, ...enter([PLUGIN_SOURCE_PULL_QUERY_PERMISSION], writes, writes) };
  };
  const client: { -readonly [Key in keyof PluginSourcePullClient]: PluginSourcePullClient[Key] } = {};
  if (declared(PLUGIN_SOURCE_PULL_QUERY_PERMISSION)) {
    client.plan = async request => {
      const { checked, scope, permission } = entered(request, false);
      currentFor(scope, permission)();
      return { intent_fingerprint: port.plan(checked).intent_fingerprint };
    };
    client.pull = async (request: SourcePullRequest, options: SourcePullOptions): Promise<SourcePullResult> => {
      if (!options || typeof options.hold !== "function") throw errors.source_pull_hold_invalid("A hold is required before writing source content", { key: "common.error.invalid" });
      const { checked, scope, permission } = entered(request, true);
      const signal = AbortSignal.any([scope.signal, options.signal].filter((item): item is AbortSignal => item !== undefined));
      const current = currentFor(scope, permission, signal);
      const beforeEffect = async () => { current(); if ("definition" in scope) await scope.caller.beforeEffect(); current(); };
      await beforeEffect();
      const result = await port.pull(checked, {
        signal, current, beforeEffect,
        async hold(content_refs) {
          if (!Array.isArray(content_refs) || content_refs.length === 0 || content_refs.length > 100 || !content_refs.every(ref => typeof ref === "string" && EVIDENCE_REF.test(ref))) {
            throw errors.source_pull_hold_invalid("Invalid content reference in source hold", { key: "common.error.invalid" });
          }
          current();
          await options.hold(Object.freeze([...new Set(content_refs)]));
          current();
        },
      });
      await beforeEffect();
      return structuredClone(result);
    };
  }
  if (declared(PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION)) {
    // Pure and read-only: any call of this installation may ask, its action declaring the permission or not, and the permission service is
    // asked as for a read (总规范 §5.9 统筹口径二十四); the person turning the permission off refuses it. Each answer is a copy of plain data.
    const vocabulary = port.vocabulary;
    const reading = () => enterPluginRead(gate, PLUGIN_SOURCE_PULL_PUBLIC_FEED_PERMISSION, message => errors.source_pull_call_required(message, { key: "common.error.forbidden" }));
    const word = (value: unknown, max = 2_048): string => {
      if (typeof value !== "string" || value.length === 0 || value.length > max) throw errors.source_pull_request_invalid(`Source argument must be text between 1 and ${max} characters`, { key: "common.error.invalid" });
      return value;
    };
    client.vocabulary = Object.freeze<PluginSourceVocabulary>({
      presentation: async (id, input) => {
        const checked = checkedSourcePresentationInput(input), name = word(id, 64);
        const current = reading();
        const result = await vocabulary.presentation(name, checked);
        current();
        return checkedSourcePresentation(result);
      },
    });
  }
  if (declared(PLUGIN_EVIDENCE_READ_PERMISSION)) {
    client.evidence = Object.freeze({
      async read(content_ref: string): Promise<string | null> {
        if (typeof content_ref !== "string" || !EVIDENCE_REF.test(content_ref)) throw errors.source_pull_request_invalid("Invalid evidence content reference", { key: "common.error.invalid" });
        const { scope, permission } = enter([PLUGIN_EVIDENCE_READ_PERMISSION], false, false);
        currentFor(scope, permission, scope.signal)();
        return port.readEvidence(content_ref);
      },
    });
  }
  if (declared(PLUGIN_SOURCE_PULL_CONNECTOR_PERMISSION) && port.connector) client.connector = createPluginConnectorSourceClient(manifest, port.connector, gate);
  return Object.freeze(client);
}

function checkedRequest(request: unknown): SourcePullRequest {
  if (!request || typeof request !== "object" || Array.isArray(request)) throw errors.source_pull_request_invalid("Source request must be an object", { key: "common.error.invalid" });
  const value = request as Record<string, unknown>, kind = value.kind;
  if (typeof kind !== "string" || !Object.hasOwn(REQUEST_FIELDS, kind)) throw errors.source_pull_request_invalid("Unknown source request kind", { key: "common.error.invalid" });
  const allowed = REQUEST_FIELDS[kind as SourcePullKind];
  const extra = Object.keys(value).filter(key => !allowed.includes(key));
  if (extra.length > 0) throw errors.source_pull_request_invalid("Source request contains unknown fields", { key: "common.error.invalid" });
  if (typeof value.operation_id !== "string" || !OPERATION_ID.test(value.operation_id)) throw errors.source_pull_request_invalid("Invalid source operation ID", { key: "common.error.invalid" });
  if (typeof value.source_name !== "string" || !value.source_name.length) throw errors.source_pull_request_invalid("Source name must be a nonempty string", { key: "common.error.invalid" });
  const base = { operation_id: value.operation_id, source_name: value.source_name };
  if (typeof value.query !== "string" || !value.query.length) throw errors.source_pull_request_invalid("Source query must be a nonempty string", { key: "common.error.invalid" });
  if (!Number.isSafeInteger(value.read_pages) || (value.read_pages as number) < 1) throw errors.source_pull_request_invalid("read_pages must be a positive integer", { key: "common.error.invalid" });
  return { kind: "web_query", ...base, query: value.query, read_pages: value.read_pages as number };
}
