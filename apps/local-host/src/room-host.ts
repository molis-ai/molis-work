import type { ActionCallContext, ActionReference, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalEffectOf } from "@molis-ai/molis-work-service-evaluation";
import { MolisWorkLocalHost } from "./project-host.js";
import type { MolisWorkLocalHostOptions } from "./project-host-options.js";

export const capabilityKey = (providerId: string, capabilityId: string): string => `${providerId}:${capabilityId}`;

const isExternalRoomPermission = (perm: string): boolean =>
  perm === "web_search:query"
  || perm === "local:network"
  || perm.startsWith("network.")
  || perm.startsWith("network:")
  || perm.startsWith("connector.")
  || perm.startsWith("connectors:");

/**
 * Determines whether an action can reach outside the room (`S-evaluation-isolation`, `S-studio-sandbox-contained`):
 * blocks all external reachability even when `effect === "read"` (declared `external: true`, MCP
 * providers, or network/connector/web-search permissions), plus anything `externalEffectOf` blocks.
 */
function roomExternalReachOf(view: ActionView | undefined): string | null {
  const effectBlock = externalEffectOf(view);
  if (effectBlock) return effectBlock;
  if (!view) return "isolated_replay_blocks_undeclared_action";
  if (view.action.external === true) return "evaluation_room_blocks_external_declared_action";
  if (view.provider.kind === "mcp") return "evaluation_room_blocks_mcp_action";
  if (view.action.permissions.some(isExternalRoomPermission)) return "evaluation_room_blocks_external_permissioned_action";
  return null;
}

/**
 * A Host in an empty Home of its own, for work that must not touch the person's: a question of the evaluation, and what stands beside a
 * plugin draft in its sandbox. Any action that can reach outside (an external read or write, a send, an MCP action,
 * a network/connector/web-search capability, or one it cannot read the declaration of) is refused when
 * called through either `actionClient()` or `homeActionClient()`, unless whoever made the room answers it:
 * whatever was allowed inside, nothing leaves.
 */
export class RoomHost extends MolisWorkLocalHost {
  /** Told apart from the person's own Host wherever a room may do what that one may not. */
  readonly room = true;

  /** `answered`: `provider:capability` of each action that is answered in the room itself. Another action of the same provider is checked like any other. */
  constructor(options: MolisWorkLocalHostOptions, readonly answered: Set<string>, private readonly refusal: (action: ActionReference, why: string) => Error) { super(options); }

  private guardClient<Client extends ReturnType<MolisWorkLocalHost["actionClient"]>>(client: Client): Client {
    const { answered, refusal } = this;
    const findBlock = async (target: Client, caller: ActionCallContext, action: ActionReference, visited: Set<string>): Promise<string | null> => {
      if (action.provider_id && answered.has(capabilityKey(action.provider_id, action.capability_id))) return null;
      const visitKey = capabilityKey(action.provider_id ?? "", action.capability_id);
      if (visited.has(visitKey)) return null;
      visited.add(visitKey);
      const view = await target.discoverOne(caller, action);
      if (view && answered.has(capabilityKey(view.provider.provider_id, view.capability_id))) return null;
      const direct = roomExternalReachOf(view);
      if (direct) return direct;
      for (const required of view?.action.required_actions ?? []) {
        const nested = await findBlock(target, caller, required, visited);
        if (nested) return nested;
      }
      return null;
    };
    return new Proxy(client, {
      get: (target, name) => {
        if (name === "invoke") {
          return async (caller: ActionCallContext, action: ActionReference, input: unknown) => {
            const why = await findBlock(target, caller, action, new Set());
            if (why) throw refusal(action, why);
            return target.invoke(caller, action, input);
          };
        }
        const value: unknown = Reflect.get(target, name, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  override actionClient(...args: Parameters<MolisWorkLocalHost["actionClient"]>): ReturnType<MolisWorkLocalHost["actionClient"]> {
    return this.guardClient(super.actionClient(...args));
  }

  override homeActionClient(): ReturnType<MolisWorkLocalHost["homeActionClient"]> {
    return this.guardClient(super.homeActionClient());
  }
}
