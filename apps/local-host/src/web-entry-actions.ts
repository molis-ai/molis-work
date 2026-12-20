import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionReference, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding,
  type ActionProviderRegistration, type ActionSchema, type ActionUserAction, type EffectClass, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { entryUserAction, webEntryMessage } from "./entry-user-action.js";
import { captureWebSessionAuthority } from "./web-sessions.js";
import { pageLocale } from "./web-locale.js";
import { issueWebEntryAction, keepHostUserAction, releaseHostUserAction, revokeWebEntryAction } from "./plugin-consent-settings-entry.js";
import type { MolisWorkLocalHost } from "./project-host.js";

/**
 * A page's own door into its actions (B9, `specs/visual-ui-experience/work-items/batch27-http-write-actions`). The writes behind it were
 * HTTP-only so that no Agent, MCP client, workflow or plugin could reach them; as actions they keep that: each request the page's route
 * makes issues one frozen `user_action`, and a handler serves only a call that carries one this door issued, for the person, with the
 * project the route named. What the route knows about the request (its owner's ports, the page's fence) rides with that credential,
 * never in the action's input.
 */
export interface WebEntryDoor<Entry> {
  /** One action of this door: the handler first checks the call came through it, then gets this request's entry. */
  define<const S extends ActionSchema, Output>(spec: WebEntryActionSpec<S>, handle: (entry: Entry, input: InferActionInput<S>, caller: ActionExecutionContext) => Output | Promise<Output>):
    { readonly definition: ActionDefinition<InferActionInput<S>, Output>; readonly handler: ActionHandlerBinding };
  /** Register an already declared public action without replacing its input or output contract. */
  bind<Input, Output>(definition: ActionDefinition<Input, Output>, handle: (entry: Entry, input: Input, caller: ActionExecutionContext) => Output | Promise<Output>):
    { readonly definition: ActionDefinition<Input, Output>; readonly handler: ActionHandlerBinding };
  /**
   * The entry of a call that came through this door; throws the door's refusal for any other. For an action that serves the person through
   * this door and other callers its own way, so it cannot be one of `define`'s (`observation.report@1`).
   */
  entryOf(caller: ActionCallContext): Entry;
  /** Calls one of this door's actions as the person, for the request being answered. */
  invoke<Input, Output>(call: WebEntryCall<Entry>, definition: ActionDefinition<Input, Output>, input: Input): Promise<Output>;
  /**
   * For a route that builds the person's caller itself and calls through the catalog (the settings pages, with the Host's permissions
   * for the person): `run` gets that caller with one frozen `user_action` this door issued for the request, good for this door's
   * `entryOf` with `caller`'s project only, and not after `run` ends.
   */
  enter<Result>(caller: ActionCallContext, entry: Entry, run: (caller: ActionCallContext) => Promise<Result>): Promise<Result>;
}

export interface WebEntryActionSpec<S extends ActionSchema> {
  readonly capability_id: string;
  readonly title: string;
  readonly description: string;
  readonly scope: "home" | "project";
  readonly input_schema: S;
  /** What calling it does (113 W1-d), written on every entry. */
  readonly effect: EffectClass;
  /** Waits for a model or another service (the Host bills it as metered). */
  readonly metered?: boolean;
  /** Its input is the person's unsent draft (`ActionMetadata.draft`). */
  readonly draft?: true;
}

export interface WebEntryCall<Entry> {
  readonly host: Pick<MolisWorkLocalHost, "actionClient" | "homeActionClient">;
  /** Only its headers are read: the one-time key names the act in the audit locator. */
  readonly request: Pick<IncomingMessage, "headers">;
  readonly reference?: LocalHostProjectReference;
  readonly entry: Entry;
  readonly original_file?: ActionCallContext["original_file"];
  readonly signal?: AbortSignal;
  readonly assertCurrent?: () => void;
}

/**
 * The request's cancellation signal (B9): aborted when the response closes before it finished, so a write that is still waiting on a
 * model or another service can stop before its effect instead of recording an answer nobody will see. A finished response aborts nothing.
 */
export function responseAbortSignal(response: ServerResponse): AbortSignal {
  const controller = new AbortController();
  const close = () => { if (!response.writableEnded) controller.abort(); };
  response.once("close", close);
  response.once("finish", () => response.off("close", close));
  if (response.destroyed) controller.abort();
  return controller.signal;
}

import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
/** `scope` names the door in the call's audit locator (`web:<scope>`); it grants nothing. */
export function webEntryDoor<Entry>(scope: string): WebEntryDoor<Entry> {
  const issued = new WeakMap<ActionUserAction, { readonly entry: Entry; readonly project_id: string | null }>();
  const entryOf = (caller: ActionCallContext): Entry => {
    const held = caller.user_action ? issued.get(caller.user_action) : undefined;
    if (!held || !isDirectLocalPerson(caller)
      || caller.project_id !== held.project_id) throw new ActionError("actions.forbidden", `Web entry authority mismatch for ${scope}`, { text_key: "common.error.forbidden" });
    return held.entry;
  };
  function define<const S extends ActionSchema, Output>(spec: WebEntryActionSpec<S>,
    handle: (entry: Entry, input: InferActionInput<S>, caller: ActionExecutionContext) => Output | Promise<Output>) {
    // Decision 107 #26: a read-only entry door action is a query, not a command claiming effect: "read".
    const isRead = spec.effect === "read";
    const definition: ActionDefinition<InferActionInput<S>, Output> = { capability_id: spec.capability_id, operation: isRead ? "query" : "command",
      action: { title: spec.title, description: spec.description, kind: isRead ? "query" : "operation", scope: spec.scope, effect: spec.effect, scheduling: "concurrent",
        audiences: ["user"], permissions: [], subject_kinds: [], input_schema: spec.input_schema, output_schema: { type: "object" },
        execution: { cost: spec.metered ? "metered" : "none" }, ...(spec.draft ? { draft: true as const } : {}) } };
    return defineAction<InferActionInput<S>, Output>(definition, (caller, input) => handle(entryOf(caller), input, caller));
  }
  return {
    define,
    bind: (definition, handle) => defineAction(definition, (caller, input) => handle(entryOf(caller), input, caller)),
    entryOf,
    enter: async (caller, entry, run) => {
      const user_action: ActionUserAction = Object.freeze(entryUserAction("web", scope, { id: randomUUID() }));
      issued.set(user_action, { entry, project_id: caller.project_id });
      // Only the identity through the Host's queue: a settings credential is not a protected page action (`hasProtectedWebAction`).
      keepHostUserAction(user_action);
      try { return await run({ ...caller, user_action }); }
      finally {
        releaseHostUserAction(user_action);
        issued.delete(user_action);
      }
    },
    invoke: async (call, definition, input) => {
      const user_action: ActionUserAction = Object.freeze(entryUserAction("web", scope, webEntryMessage(call.request)));
      issued.set(user_action, { entry: call.entry, project_id: call.reference?.project_id ?? null });
      issueWebEntryAction(user_action);
      // The door's actions are the Host's own, need no permission and are called by exact identity: the person's call reaches that one
      // action and nothing else, without working out the person's whole directory per request (`invokeLocalWebCatalogAction` likewise).
      const sessionCurrent = captureWebSessionAuthority(), locale = pageLocale();
      const assertAuthority = (target?: ActionReference) => {
        sessionCurrent();
        call.assertCurrent?.();
        call.signal?.throwIfAborted();
        if (target && (target.capability_id !== definition.capability_id)) throw new ActionError("actions.forbidden", `Web entry authority mismatch for ${scope}`, { text_key: "common.error.forbidden" });
      };
      assertAuthority();
      // Called by the provider that registered it (batch 113 W1-f): a same-named action of anyone else is neither reached nor in the way.
      const provider_id = doorProviders.get(definition);
      const target: ActionReference = { capability_id: definition.capability_id, ...(provider_id ? { provider_id } : {}) };
      const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: call.reference?.project_id ?? null, audience: "user", principal: { kind: "human", entry: "workbench" },
        permissions: [], user_action, allowed_actions: [target],
        ...(locale ? { locale } : {}), ...(call.signal ? { signal: call.signal } : {}), ...(call.original_file ? { original_file: call.original_file } : {}),
        validate_authority: async target => { assertAuthority(target); }, assert_authority_current: target => { assertAuthority(target); } };
      try {
        return await bindActionClient(call.reference ? call.host.actionClient(call.reference) : call.host.homeActionClient(), () => caller).invoke({ ...definition, ...target }, input);
      } finally {
        revokeWebEntryAction(user_action);
        issued.delete(user_action);
      }
    },
  };
}

/** Which provider registered a door's action, so the door calls exactly that one. */
const doorProviders = new WeakMap<object, string>();

/** One `system` provider for a door's actions, registered with the Host's platform providers (`project-host.ts`). */
export function webEntryProvider(provider_id: string, title: string, actions: readonly { readonly definition: ActionDefinition; readonly handler: ActionHandlerBinding }[],
  title_text?: OwnedTextRef): ActionProviderRegistration {
  for (const action of actions) doorProviders.set(action.definition, provider_id);
  return { provider: { provider_id, title, ...(title_text ? { title_text } : {}), kind: "system" }, definitions: actions.map(action => action.definition), handlers: actions.map(action => action.handler) };
}
