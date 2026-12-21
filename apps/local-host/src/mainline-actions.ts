import { webSurfaceSession } from "@molis-ai/molis-work-host-base";
import { pluginPagesFor } from "./plugin-page-authority.js";
import type { WorkEventSliceReader } from "@molis-ai/molis-work-service-mainline";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { ActionError, bindActionHandler, requireSynchronous, type ActionCallContext, type ActionClient, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { scopeInstallations } from "./scope-installations.js";
import { MAINLINE_PROVIDER_ID, mainlineActions, mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { pluginTextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import { MainlineStore, completeItem, convertItem, createItem, decideBackgroundTask, editGroups, holdsBind, holdsCandidates, holdsCreate, holdsList, holdsRelease, moveItem, MAINLINE_HOME_TABLES,
  openObject, placeTask, readBackgroundTasks, readContents, readItemTasks, readItemSubject, readMainline, readWaiting, readWorkLine, workLineContains, removeItem, renameItem, runBackgroundTaskCommand, switchItem,
  type ItemDeclaration, type MainlineItemPorts, type TaskReviewPorts } from "@molis-ai/molis-work-service-mainline";

/** What the Host gives the work items: the Home that keeps the store, and the installations a call's project reaches with their Manifests. */
export interface MainlineHostPorts {
  homeDirectory: string;
  /** The presentation declarations of the enabled installations the caller's project reaches, each owned by the plugin whose Manifest it is. */
  declarations(caller: ActionCallContext): Promise<readonly ItemDeclaration[]>;
}

/**
 * The Host's ports over its trusted catalog: the item sources of a project are what its reachable installations' Manifests declare,
 * each owned by that installation's plugin and called under the provider it runs as (the plugin id for one the Host vouches for, its
 * install identity otherwise); a disabled, quarantined or removed installation declares none.
 */
export function mainlineHost(homeDirectory: string, plugins: ProjectPluginHost): MainlineHostPorts {
  return { homeDirectory, declarations: async caller => {
    const { installations } = await scopeInstallations(plugins, caller);
    return installations.filter(({ record }) => !["disabled", "quarantined", "uninstalled"].includes(record.state))
      .flatMap(({ record, manifest }) => !manifest?.presentation ? [] : manifest.presentation.objects.map(object => ({ ...object, owner: record.plugin_id,
        owner_prefix: pluginTextOwner(manifest).prefix, provider_id: resolveActionProviderId(record) })));
  } };
}

/** The person's own store in the caller's project: the owner and the project come from the call, never from its input. */
export function mainlineItemPorts(host: MainlineHostPorts): MainlineItemPorts {
  return {
    withStore: (caller, work) => {
      const projectId = caller.project_id;
      if (!projectId) throw new ActionError("actions.project_required", "Mainline needs a project", { text_key: "workbench.mainline.error.project-required" });
      // `home.db`'s shared connection, lent for this synchronous work only.
      return withHomeDatabase(host.homeDirectory, MAINLINE_HOME_TABLES, library => work(new MainlineStore(library.writer, caller.actor_id, projectId)));
    },
    declarations: caller => host.declarations(caller),
  };
}

/**
 * The mainline service in the Host (specs/work-line §5–§6, specs/work-mainline), registered once as `system.mainline`: every call is
 * answered by `horizontal/mainline` through the caller's own client, so the directory, the grants and the diagnostics are the caller's.
 * Without a Home there are no work items: their actions are left out and a line read for one item is refused.
 */
export function mainlineProvider(clientFor: (caller: ActionCallContext) => ActionClient, host?: MainlineHostPorts, reviews?: TaskReviewPorts): ActionProviderRegistration {
  const slicesFor = (caller: ActionCallContext): WorkEventSliceReader | undefined => {
    const session = webSurfaceSession();
    if (!host || !session || !isDirectHuman(caller) || caller.audience !== "user") return undefined;
    const pages = pluginPagesFor(host.homeDirectory);
    return (view, window, read, late) => {
      const live = view.provider.plugin_id && pages.refreshOwner(view.provider.plugin_id, view.provider.project_id ?? null);
      if (!live) return read();
      const check = () => { caller.signal?.throwIfAborted(); requireSynchronous(caller.assert_authority_current?.({ ...view, provider_id: view.provider.provider_id }, view.action.permissions)); };
      const signal = AbortSignal.any([session, live.owner.lifetime.signal, ...(caller.signal ? [caller.signal] : [])]);
      return pages.events.slices.read(live.owner, "mainline", session, JSON.stringify([caller.actor_id, caller.project_id, caller.locale, view.capability_id]),
        JSON.stringify(window), check, () => read(signal), late, revision => pages.events.late(live.owner, "mainline", session, caller.project_id, revision));
    };
  };
  const items = host ? mainlineItemPorts(host) : undefined;
  const tasks = (caller: ActionCallContext) => (directory: Parameters<typeof readItemTasks>[2]) => readItemTasks(caller, clientFor(caller), directory);
  const itemHandlers = items ? [
    bindActionHandler(mainlineItemActions.read, (input, caller) => readMainline(caller, clientFor(caller), items, input, tasks(caller))),
    bindActionHandler(mainlineItemActions.subject, (input, caller) => readItemSubject(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.create, (input, caller) => createItem(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.convert, (input, caller) => convertItem(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.rename, (input, caller) => renameItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.move, (input, caller) => moveItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.complete, (input, caller) => completeItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.remove, (input, caller) => removeItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.groups, (input, caller) => editGroups(caller, items, input)),
    bindActionHandler(mainlineItemActions.switch, (input, caller) => switchItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.contents, (input, caller) => readContents(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.holdsList, (input, caller) => holdsList(caller, items, input)),
    bindActionHandler(mainlineItemActions.holdsBind, (input, caller) => holdsBind(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.holdsRelease, (input, caller) => holdsRelease(caller, items, input)),
    bindActionHandler(mainlineItemActions.holdsCandidates, (input, caller) => holdsCandidates(caller, items, input)),
    bindActionHandler(mainlineItemActions.holdsCreate, (input, caller) => holdsCreate(caller, clientFor(caller), items, input)),
  ] : [];
  return { provider: { provider_id: MAINLINE_PROVIDER_ID, title: "事项线与后台任务", title_text: { owner: "workbench", key: "workbench.provider.mainline" }, kind: "system" },
    definitions: [mainlineActions.line, mainlineActions.contains, mainlineActions.waiting, mainlineActions.place, mainlineActions.tasks, mainlineActions.command, mainlineActions.decide, mainlineActions.open,
      ...(items ? Object.values(mainlineItemActions) : [])],
    handlers: [
      bindActionHandler(mainlineActions.line, (input, caller) => readWorkLine(caller, clientFor(caller), input, items, reviews, slicesFor(caller))),
      bindActionHandler(mainlineActions.contains, (input, caller) => workLineContains(caller, clientFor(caller), input)),
      bindActionHandler(mainlineActions.waiting, (input, caller) => readWaiting(caller, clientFor(caller), input)),
      bindActionHandler(mainlineActions.place, (input, caller) => placeTask(caller, clientFor(caller), input, items)),
      bindActionHandler(mainlineActions.tasks, (_input, caller) => readBackgroundTasks(caller, clientFor(caller), undefined, reviews)),
      bindActionHandler(mainlineActions.command, (input, caller) => runBackgroundTaskCommand(caller, clientFor(caller), input)),
      bindActionHandler(mainlineActions.decide, (input, caller) => decideBackgroundTask(caller, clientFor(caller), input, reviews)),
      bindActionHandler(mainlineActions.open, (input, caller) => openObject(caller, clientFor(caller), input)),
      ...itemHandlers,
    ] };
}
