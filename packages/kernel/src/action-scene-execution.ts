import {
  ActionError, READ_ONLY_EFFECTS, narrowAllowedEffects, requireSynchronous, type ActionCallContext, type ActionReference, type ActionSceneExecutionContext,
  type ActionSceneBinding, type ActionSceneDefinition, type ActionSceneHandlerBinding,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { assertCurrentAuthority } from "./action-settlement.js";
import { inCheckPass, inCheckPassAsync, outsideDirectoryPass } from "./directory-pass.js";
import { attachNonBlockingCall, hasNonBlockingCall, tryNonBlockingCall } from "./non-blocking.js";
import { validateActionValue, type ActionValidator } from "./action-schema.js";

export function assertSceneHandler(definition: ActionSceneDefinition, handler: ActionSceneHandlerBinding): void {
  const key = `${definition.scene_id}@${definition.version}`;
  if ([handler.bind, handler.bindings, handler.consume].some(value => typeof value !== "function")) {
    throw new ActionError("actions.unredeemed", `Scene ${key} lacks a bindings, save or consume handler`, { text_key: "common.error.unavailable" });
  }
  if (handler.targets !== undefined && (!definition.configuration_permissions || typeof handler.targets !== "function")) throw new ActionError("actions.definition_invalid", `Scene ${key} has invalid configuration permissions or targets`, { text_key: "common.error.invalid" });
  if (handler.prepare !== undefined && typeof handler.prepare !== "function") throw new ActionError("actions.unredeemed", `Scene ${key} has a non-callable prepare handler`, { text_key: "common.error.unavailable" });
  if (handler.failed !== undefined && typeof handler.failed !== "function") throw new ActionError("actions.unredeemed", `Scene ${key} has a non-callable failed handler`, { text_key: "common.error.unavailable" });
  if (handler.prepare && !definition.event_schema) throw new ActionError("actions.definition_invalid", `Scene ${key} has a prepare handler without an event schema`, { text_key: "common.error.invalid" });
}

/** The original registration is checked without re-entering the availability callback being inspected. */
export function protectSceneReads(handler: ActionSceneHandlerBinding, registered: () => void): ActionSceneHandlerBinding {
  const read = <T>(caller: ActionCallContext, handle: (context: ActionCallContext) => T | Promise<T>): T | Promise<T> => {
    let active = true;
    // Synchronous, so one directory pass: each installation record its parts read is read once for the check.
    const check = (reference?: ActionReference, permissions?: readonly string[]) => inCheckPass(() => {
      if (!active) throw new ActionError("actions.expired", "Scene callback has ended", { text_key: "common.error.conflict" });
      caller.signal?.throwIfAborted(); registered();
      assertCurrentAuthority(caller, reference, permissions);
      caller.signal?.throwIfAborted(); registered();
    });
    const context: ActionCallContext = { ...caller, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS), retain_background_authority: undefined, assert_authority_current: check };
    try {
      check();
      const result = handle(context);
      if (result && typeof result === "object" && "then" in result) {
        return Promise.resolve(result).finally(() => { active = false; });
      }
      active = false;
      return result;
    } catch (error) { active = false; throw error; }
  };
  const bindings: ActionSceneHandlerBinding["bindings"] = caller => read(caller, context => handler.bindings(context));
  if (hasNonBlockingCall(handler.bindings)) {
    attachNonBlockingCall(bindings, ([caller]) => Promise.resolve(read(caller, context => tryNonBlockingCall(handler.bindings, [context]) ?? handler.bindings(context))));
  }
  const availability = handler.availability ? (() => {
    const sync = (caller: ActionCallContext) => inCheckPass(() => requireSynchronous(read(caller, context => handler.availability!(context)), "Scene availability must be synchronous"));
    return hasNonBlockingCall(handler.availability)
      ? attachNonBlockingCall(sync, ([caller], options) => inCheckPassAsync(() => Promise.resolve(read(caller, context => tryNonBlockingCall(handler.availability!, [context], options) ?? handler.availability!(context)))))
      : sync;
  })() : undefined;
  const configuration_availability = handler.configuration_availability ? (() => {
    const sync = (caller: ActionCallContext) => inCheckPass(() => requireSynchronous(read(caller, context => handler.configuration_availability!(context)), "Configuration availability must be synchronous"));
    return hasNonBlockingCall(handler.configuration_availability)
      ? attachNonBlockingCall(sync, ([caller], options) => inCheckPassAsync(() => Promise.resolve(read(caller, context => tryNonBlockingCall(handler.configuration_availability!, [context], options) ?? handler.configuration_availability!(context)))))
      : sync;
  })() : undefined;
  return { ...handler,
    bindings,
    ...(handler.targets ? { targets: (caller: ActionCallContext) => read(caller, context => handler.targets!(context)) } : {}),
    ...(handler.prepare ? { prepare: (caller: ActionCallContext, event: unknown) => read(caller, context => handler.prepare!(context, event)) } : {}),
    ...(availability ? { availability } : {}),
    ...(configuration_availability ? { configuration_availability } : {}),
  };
}

/** One callback's finite authority; the consumer retains its own atomic revision checks. */
interface SceneEffect {
  reference?: ActionReference; permissions: readonly string[]; assertCurrent(): void; recheck(): Promise<void>;
}
export async function runSceneEffect<T>(caller: ActionCallContext, options: SceneEffect,
  handle: (context: ActionSceneExecutionContext) => T | Promise<T>): Promise<T> {
  let active = true;
  // Guards the consumer's effects, so it reads what is current (C-09), never a directory pass's answer.
  const check = (reference?: ActionReference, permissions: readonly string[] = []) => outsideDirectoryPass(() => {
    if (!active) throw new ActionError("actions.expired", "Scene callback has ended", { text_key: "common.error.conflict" });
    if (caller.query_only || (caller.allowed_effects !== undefined && !caller.allowed_effects.includes("local_write"))) throw new ActionError("actions.forbidden", "Read-only call attempted to change a scene", { text_key: "common.error.forbidden" });
    caller.signal?.throwIfAborted(); options.assertCurrent();
    assertCurrentAuthority(caller, options.reference, options.permissions);
    if (reference || permissions.length) assertCurrentAuthority(caller, reference, permissions);
    caller.signal?.throwIfAborted(); options.assertCurrent();
  });
  const context: ActionSceneExecutionContext = { ...caller, retain_background_authority: undefined, assert_authority_current: check,
    beforeEffect: async () => {
      check();
      await options.recheck();
      check();
    } };
  try { check(); return await handle(context); }
  finally { active = false; }
}

/** Success and failure consumers receive the same finite effect authority after the judgment settles. */
export async function consumeScene(context: ActionCallContext, scene: {
  handler: ActionSceneHandlerBinding; validateInput: ActionValidator; validateResult: ActionValidator;
}, binding: ActionSceneBinding, prepared: { input: unknown; state?: unknown }, effect: SceneEffect,
  invoke: () => Promise<unknown>): Promise<unknown> {
  let result: unknown;
  try {
    validateActionValue(scene.validateInput, prepared.input, "input");
    result = await invoke();
  } catch (error) {
    // With no failure consumer there is no effect to guard: the judgment's own error is what the caller is told.
    if (!scene.handler.failed) throw error;
    await effect.recheck();
    assertCurrentAuthority(context, effect.reference, effect.permissions);
    effect.assertCurrent();
    return runSceneEffect(context, effect, caller => scene.handler.failed!(caller, prepared.input, error, { binding: structuredClone(binding), state: prepared.state }));
  }
  await effect.recheck();
  validateActionValue(scene.validateResult, result, "output");
  assertCurrentAuthority(context, effect.reference, effect.permissions);
  effect.assertCurrent();
  return runSceneEffect(context, effect, caller => scene.handler.consume(caller, prepared.input, result, { binding: structuredClone(binding), state: prepared.state }));
}
