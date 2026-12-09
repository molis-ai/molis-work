import {
  retainActionAuthority,
  type ActionCallContext,
  type ActionClient,
  type ActionExecutionContext,
  type ActionReference,
  type ActionView,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  EvaluationReplayReceipt,
  EvaluationSampleView,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import { evaluationErrors } from "./errors.js";

export interface EvaluationReplayContext {
  readonly replayId: string;
  readonly sample: EvaluationSampleView;
  readonly caller: ActionCallContext;
  readonly client: ActionClient;
}

export type EvaluationReplayScenario = (context: EvaluationReplayContext) => Promise<void>;

// 词表：守 C-08（决定 89）；按能力 ID 的命名兜底拦外发，只会多拦，从不据此放行。
// Kept on purpose, including when the action has a view: not every action that sends content out declares `external_send` yet (built-in
// image generation and web search are not marked), so the declared effect alone cannot hold the isolation boundary. Deleting this table
// together with the inventory of `external` is BL-external-flag-and-replay-patterns (T line / 113-8).
const EXTERNAL_CAPABILITY_PATTERNS = [
  /^connectors\./u,
  /\.send(?:\.|$)/u,
  /\.publish(?:\.|$)/u,
  /\.dispatch_external(?:\.|$)/u,
  /\.webhook(?:\.|$)/u,
  /^mail\.send/u,
  /^slack\.post/u,
];

function isExternalEffectCapability(capabilityId: string, view: ActionView | undefined): string | null {
  if (view) {
    const effect = view.action.effect;
    // What the action says it does comes first: a declared send out is blocked whatever its name, provider or permissions.
    if (effect === "external_send") {
      return "isolated_replay_blocks_external_declared_effect";
    }
    if (view.action.external === true && effect !== "read") {
      return "isolated_replay_blocks_external_declared_action";
    }
    if (view.provider.kind === "mcp" && effect !== "read") {
      return "isolated_replay_blocks_external_mcp_write";
    }
    if (
      effect !== "read"
      && view.action.permissions.some(
        (perm) => perm.startsWith("network.") || perm.startsWith("network:") || perm.startsWith("connector.") || perm.startsWith("connectors:"),
      )
    ) {
      return "isolated_replay_blocks_external_permissioned_write";
    }
    if (effect === "read" && capabilityId.startsWith("connectors.")) {
      return null;
    }
  }
  for (const pattern of EXTERNAL_CAPABILITY_PATTERNS) {
    if (pattern.test(capabilityId)) {
      return "isolated_replay_blocks_external_capability";
    }
  }
  return null;
}

export async function executeIsolatedReplay(options: {
  readonly replayId: string;
  readonly scenario: EvaluationReplayScenario;
  readonly sample: EvaluationSampleView;
  readonly caller: ActionExecutionContext;
  readonly origin: ActionReference;
  readonly clientFor: (caller: ActionCallContext) => ActionClient;
  readonly runInReplayScope: <T>(fn: () => Promise<T>, replayId: string) => Promise<T>;
}): Promise<{
  readonly blockedExternalEffects: EvaluationReplayReceipt["blocked_external_effects"];
}> {
  const blocked: { readonly capability_id: string; readonly reason: string }[] = [];
  const retainedCaller = retainActionAuthority(options.caller, options.origin, options.caller.beforeEffect);

  const lookupView = async (ctx: ActionCallContext, ref: ActionReference): Promise<ActionView | undefined> =>
    await options.clientFor(ctx).discoverOne(ctx, ref);

  const findExternalBlock = async (
    ctx: ActionCallContext,
    ref: ActionReference,
    visited: Set<string>,
  ): Promise<string | null> => {
    const key = `${ref.provider_id ?? ""}:${ref.capability_id}`;
    if (visited.has(key)) return null;
    visited.add(key);
    const view = await lookupView(ctx, ref);
    const direct = isExternalEffectCapability(ref.capability_id, view);
    if (direct !== null) return direct;
    for (const required of view?.action.required_actions ?? []) {
      const nested = await findExternalBlock(ctx, required, visited);
      if (nested !== null) return nested;
    }
    return null;
  };

  const guardedClient: ActionClient = {
    discover: (ctx) => options.clientFor(ctx).discover(ctx),
    discoverOne: (ctx, ref) => options.clientFor(ctx).discoverOne(ctx, ref),
    invoke: async (ctx, action, input) => {
      const blockReason = await findExternalBlock(ctx, action, new Set());
      if (blockReason !== null) {
        blocked.push({ capability_id: action.capability_id, reason: blockReason });
        throw evaluationErrors.replay_external_effect_blocked(
          `隔离回放禁止触发外部副作用动作 ${action.capability_id}（${blockReason}）`,
        );
      }
      return options.runInReplayScope(() => options.clientFor(ctx).invoke(ctx, action, input), options.replayId);
    },
  };

  await options.runInReplayScope(() =>
    options.scenario({
      replayId: options.replayId,
      sample: options.sample,
      caller: retainedCaller,
      client: guardedClient,
    }), options.replayId,
  );

  return { blockedExternalEffects: blocked };
}
