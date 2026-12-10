import type { PluginContribution } from '@molis-ai/molis-work-contracts/platform/plugin';
import type { PluginActiveInstance, PluginContributionSource } from './lifecycle.js';
import { onPluginActivationRevoked, pluginActivationOpen } from './action-scope.js';
/** A passive view of the current activation, sharing the same token used by active lifecycle admission. */
export function currentPluginInstance(input: {
  pluginId:string; enabled():boolean;
  state():{status:string;install_id:string|null}|undefined;
  tokens:Map<string,symbol>; contribution(installId:string, source?: (source: PluginContributionSource) => void):PluginContribution|null|undefined;
  /** Subscribes to the Supervisor's changes for this Plugin (revoked, failed, blocked, replaced); returns the unsubscribe. */
  changes(listener:()=>void):()=>void;
}):PluginActiveInstance|undefined {
  if(!input.enabled())return undefined;
  const state=input.state();if(!state||state.status!=='running'||state.install_id===null)return undefined;
  let origin: PluginContributionSource | undefined;
  const installId=state.install_id,contribution=input.contribution(installId, source => { origin = source; });
  if(!contribution||contribution.kind!=='app')return undefined;
  let token=input.tokens.get(input.pluginId);
  if(token===undefined){token=Symbol(input.pluginId);input.tokens.set(input.pluginId,token);}
  const active = () => input.tokens.get(input.pluginId)===token&&input.enabled()
    &&input.contribution(installId)===contribution&&input.state()?.status==='running';
  // Told on the Supervisor's own changes and on the end of the activation that offered it (stopped, uninstalled, replaced), never by a timer.
  const watch = (stopped: () => void) => {
    let open = true;
    const check = () => {
      if (!open || active() && (!origin || pluginActivationOpen(origin.activation))) return;
      end();
      stopped();
    };
    const stopChanges = input.changes(check), stopActivation = onPluginActivationRevoked(origin?.activation, check);
    function end(): void {
      if (!open) return;
      open = false;
      stopChanges();
      stopActivation();
    }
    return end;
  };
  return {install_id:installId, contribution, active, watch, source: () => origin && active() && pluginActivationOpen(origin.activation) ? origin : undefined};
}
