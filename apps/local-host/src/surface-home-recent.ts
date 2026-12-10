import type { ActionCallContext, ActionClient, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { startSurfaceRead } from "@molis-ai/molis-work-service-surfaces";
import { createHomeEventReader, homeEventWindow } from "./home-event-actions.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { webSurfaceSession } from "./web-sessions.js";

type Recent = NonNullable<SurfaceHomeDisplay["recent"]>;
const ownerOf = (view: ActionView) => ({ plugin: view.provider.plugin_id, partition: view.provider.project_id ?? null });
const sourceKey = (provider: string | undefined, action: string) => JSON.stringify([provider, action]);

/** Read only the requested installation on refresh. A page's late answers survive its first display budget. */
export async function readSurfaceRecent(client: ActionClient, caller: ActionCallContext, home: string, signal: AbortSignal,
  selection: { slice?: string; slice_partition?: string | null }): Promise<{ recent: Recent; owners: Iterable<ReturnType<typeof ownerOf>> }> {
  const session = webSurfaceSession(), window = homeEventWindow(new Date());
  const budget = startSurfaceRead(signal, session ? "home" : "bounded");
  const pages = pluginPagesFor(home);
  const owners = new Map<string, ReturnType<typeof ownerOf>>(), issues: Recent["issues"] = [];
  try {
    const collect = createHomeEventReader(client, undefined, undefined, {
      select(view) {
        const owner = ownerOf(view);
        if (selection.slice && (selection.slice !== owner.plugin || selection.slice_partition !== owner.partition)) return false;
        owners.set(sourceKey(view.provider.provider_id, view.capability_id), owner);
        return true;
      },
      issue(view, message) { issues.push({ ...ownerOf(view), message }); },
      slice(view, input, read) {
        const owner = ownerOf(view);
        const live = owner.plugin && pages.refreshOwner(owner.plugin, owner.partition);
        if (!session || !live) return budget.wait(read(budget.signal));
        const source = JSON.stringify([caller.actor_id, caller.project_id, caller.locale, view.provider.provider_id, view.capability_id]);
        const check = () => {
          signal.throwIfAborted();
          requireSynchronous(caller.assert_authority_current?.({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, view.action.permissions));
        };
        const result = pages.events.slices.read(live.owner, "home", session, source, JSON.stringify(input), check,
          () => read(AbortSignal.any([signal, session, live.owner.lifetime.signal])), () => !budget.active,
          () => pages.events.late(live.owner, "home", session, caller.project_id), !!selection.slice);
        return budget.wait(result);
      },
    });
    const result = await collect(caller, window);
    const recent: Recent = { window, issues, events: result.events.filter(event => event.recent)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id))
      .map(({ id, event_id, source, origin, title, summary, occurred_at, open }) => ({
        ...owners.get(sourceKey(source.provider_id, source.capability_id))!, id, event_id, source, origin, title, summary, occurred_at, open,
      })) };
    return { recent, owners: owners.values() };
  } finally { budget.dispose(); }
}
