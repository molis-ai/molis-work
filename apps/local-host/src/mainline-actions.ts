import {
  ActionError, actionSubjectKey, bindActionHandler, requireSynchronous,
  type ActionCallContext, type ActionClient, type ActionView, type ActionProvider, type ActionProviderRegistration, type ActionSubject, type BoundActionClient, assertCallerCurrent, type ActionDefinition,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, isDirectLocalPerson, isDirectPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PresentationValues, PresentationValuesInput } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { automaticActions, MAINLINE_PROVIDER_ID, mainlineActions, mainlineErrors, mainlineItemActions, type BackgroundTaskHeldReview } from "@molis-ai/molis-work-contracts/services/mainline";
import { elsewhereActions } from "@molis-ai/molis-work-contracts/services/project-line";
import { relationActions } from "@molis-ai/molis-work-contracts/services/relations";
import { activeLocale, runWithRegisteredText, webSurfaceSession } from "@molis-ai/molis-work-host-base";
import { resolveActionProviderId } from "@molis-ai/molis-work-plugin-runtime";
import { isPresentationValuesReader, presentationFormFields } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { pluginTextOwner, renderPresentationForm, stateRingFamily } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentReviewQueue } from "@molis-ai/molis-work-service-agent-host";
import {
  completeItem, completeObject, convertItem, createItem, decideBackgroundTask, decideRelation, detachItem, editGroups, findRelations,
  holdsBind, holdsCandidates, holdsCreate, holdsList, holdsRelease, moveItem, openObject, placeTask,
  readAutomatic, readBackgroundTasks, readContents, readItemSubject, readItemTasks, readMainline, readWaiting, readWorkLine,
  removeItem, renameItem, restoreItem, resumeAutomatic, revertMainline, runBackgroundTaskCommand, setFirst, stopAutomatic, switchItem, suggestRelation, undoRelation, withdrawRelation, workLineContains,
  type ItemDeclaration, type MainlineItemPorts, type RelationPorts, type TaskReviewPorts, type WorkEventSliceReader,
} from "@molis-ai/molis-work-service-mainline";
import { readSurfaceValues, startSurfaceRead } from "@molis-ai/molis-work-service-surfaces";
import { resolveActionLibraryWords } from "./action-words.js";
import { elsewhereAvailability, joinedNamesAvailability, readElsewhere, readJoinedNames, readJoinedProject, type ElsewherePorts } from "./elsewhere.js";
import { joinedProjects, type JoinedProjectsPorts } from "./joined-projects.js";
import { picksFolder, projectReviewForTask } from "./agent-review-http.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { withPersonNotices } from "./notifications/person-notices.js";
import { holdPartition, partitionHeldUntil } from "./partition-platform-services.js";
import type { ComputerRoundHolder } from "@molis-ai/molis-work-service-computer";
import { hasProtectedWebAction } from "./installed-stage-identity.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import type { ProjectPluginHost } from "./project-plugin-ports.js";
import { relationCheck } from "./relation-check.js";
import { bindRelationGate } from "./relation-gate.js";
import { relationPorts } from "./relation-ports.js";
import { kitPluginWords, scopeInstallations, scopeInstallationsFor } from "./scope-installations.js";

// ---- Mainline host & action provider ----

export interface MainlineHostPorts {
  homeDirectory: string;
  declarations(caller: ActionCallContext): Promise<readonly ItemDeclaration[]>;
  /** Without it the Host has no conversations and keeps no records: matters are arranged, and nothing relates them. */
  relations?: RelationPorts;
  /** What the person keeps from AI, for the check that has a model read their matters. Without it there is none. */
  keptFromAi?(projectId: string, subject: ActionSubject): boolean;
  /** What the person refused their Assistant, for the same check. */
  refusedAssistant?(caller: ActionCallContext, view: Omit<ActionView, "availability">): boolean;
  /** The lines kept of the person's other projects, for their personal space. */
  elsewhere?: ElsewherePorts;
}

/** Without a Home there is no list of events, so nothing to take a place back in: what gives it back is not declared either. */
const withoutUndo = <I, O>({ action: { undo: _undo, ...action }, ...definition }: ActionDefinition<I, O>): ActionDefinition<I, O> => ({ ...definition, action });

export function mainlineHost(homeDirectory: string, plugins: ProjectPluginHost, relations?: Omit<Parameters<typeof relationPorts>[0], "manifests"> & Required<Pick<MainlineHostPorts, "keptFromAi" | "refusedAssistant">>, elsewhere?: ElsewherePorts & JoinedProjectsPorts): MainlineHostPorts {
  const manifests = async (caller: ActionCallContext) => (await scopeInstallations(plugins, caller)).installations.flatMap(({ record, manifest }) => manifest && !["disabled", "quarantined", "uninstalled"].includes(record.state) ? [manifest] : []);
  return { homeDirectory, ...(elsewhere ? { elsewhere } : {}), ...(relations ? { relations: { ...relationPorts({ ...relations, manifests }), ...(elsewhere ? { joined: joinedProjects(elsewhere) } : {}) }, keptFromAi: relations.keptFromAi, refusedAssistant: relations.refusedAssistant } : {}), declarations: async caller => {
    const { installations } = await scopeInstallations(plugins, caller);
    return installations.filter(({ record }) => !["disabled", "quarantined", "uninstalled"].includes(record.state))
      .flatMap(({ record, manifest }) => !manifest?.presentation ? [] : manifest.presentation.objects.map(object => ({ ...object, owner: record.plugin_id,
        owner_prefix: pluginTextOwner(manifest).prefix, provider_id: resolveActionProviderId(record) })));
  } };
}

export function mainlineItemPorts(host: MainlineHostPorts): MainlineItemPorts {
  return {
    homeDirectory: host.homeDirectory,
    declarations: caller => host.declarations(caller),
    changed: attentionChanged,
  };
}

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
    bindActionHandler(mainlineItemActions.detach, (input, caller) => detachItem(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.first, (input, caller) => setFirst(caller, items, input)),
    bindActionHandler(mainlineItemActions.completeObject, (input, caller) => completeObject(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.rename, (input, caller) => renameItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.move, (input, caller) => moveItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.complete, (input, caller) => completeItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.remove, (input, caller) => removeItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.restore, (input, caller) => restoreItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.revert, (input, caller) => revertMainline(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.groups, (input, caller) => editGroups(caller, items, input)),
    bindActionHandler(mainlineItemActions.switch, (input, caller) => switchItem(caller, items, input)),
    bindActionHandler(mainlineItemActions.contents, (input, caller) => readContents(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.holdsList, (input, caller) => holdsList(caller, items, input)),
    bindActionHandler(mainlineItemActions.holdsBind, (input, caller) => holdsBind(caller, clientFor(caller), items, input)),
    bindActionHandler(mainlineItemActions.holdsRelease, (input, caller) => holdsRelease(caller, items, input)),
    bindActionHandler(mainlineItemActions.holdsCandidates, (input, caller) => holdsCandidates(caller, items, input)),
    bindActionHandler(mainlineItemActions.holdsCreate, (input, caller) => holdsCreate(caller, clientFor(caller), items, input)),
  ] : [];
  const relations = host?.relations, keptFromAi = host?.keptFromAi, refusedAssistant = host?.refusedAssistant, checks = items && relations && keptFromAi && refusedAssistant ? relationCheck({ home: host.homeDirectory, items, relations, keptFromAi, refusedAssistant }) : undefined, relationHandlers = items && relations && checks ? [
    bindActionHandler(relationActions.find, (input, caller) => findRelations(caller, clientFor(caller), items, relations, input)),
    bindActionHandler(relationActions.decide, (input, caller) => decideRelation(caller, clientFor(caller), items, relations, input, tasks(caller))),
    bindActionHandler(relationActions.undo, (input, caller) => undoRelation(caller, items, input)),
    bindActionHandler(relationActions.suggest, (input, caller) => suggestRelation(caller, clientFor(caller), items, input)),
    bindActionHandler(relationActions.withdraw, (input, caller) => withdrawRelation(caller, items, input)),
    { ...bindActionHandler(relationActions.check, (_input, caller) => checks.run(caller, clientFor(caller))), availability: checks.availability },
  ] : [];
  if (host && items && relations) bindRelationGate(host.homeDirectory, clientFor, items, relations);
  const elsewhere = host?.elsewhere, elsewhereHandlers = elsewhere ? [{ ...bindActionHandler(elsewhereActions.read, (input, caller) => readElsewhere(elsewhere, caller, input)), availability: elsewhereAvailability },
    { ...bindActionHandler(elsewhereActions.joined, (_input, caller) => readJoinedNames(elsewhere, caller)), availability: joinedNamesAvailability },
    { ...bindActionHandler(elsewhereActions.project, (input, caller) => readJoinedProject(elsewhere, caller, input.subject_id)), availability: joinedNamesAvailability }] : [];
  const automaticHandlers = host ? [
    bindActionHandler(automaticActions.read, (_input, caller) => readAutomatic(caller, clientFor(caller), partitionHeldUntil(host.homeDirectory, caller.project_id!),
      views => resolveActionLibraryWords(views, { homeDirectory: host.homeDirectory }).providers)),
    bindActionHandler(automaticActions.stop, (input, caller) => stopAutomatic(caller, clientFor(caller), input)),
    bindActionHandler(automaticActions.resume, (input, caller) => resumeAutomatic(caller, clientFor(caller), input)),
    bindActionHandler(automaticActions.hold, async (input, caller) => {
      // What the person paused, nobody else lets go: only the person acting directly, or a plugin delegating the person's own call (`actions:delegate`, e.g. Schedule's page); a judgment, bare workflow, agent or plugin by itself is refused (C-11).
      const directPerson = isDirectPerson(caller);
      const delegatedPerson = caller.principal?.kind === "human" && caller.judgment_use === undefined
        && caller.audience === "workflow" && caller.delegated_by !== undefined && caller.delegated_audience === "user";
      if (!directPerson && !delegatedPerson) throw new ActionError("actions.person_required", "Only the person pauses what runs by itself", { text_key: "common.error.forbidden" });
      await caller.beforeEffect?.();
      requireSynchronous(caller.assert_authority_current?.());
      return { held_until: holdPartition(host.homeDirectory, caller.project_id!, input.until) };
    }),
  ] : [];
  return { provider: { provider_id: MAINLINE_PROVIDER_ID, title: "事项线与后台任务", title_text: { owner: "workbench", key: "workbench.provider.mainline" }, kind: "system" },
    definitions: [mainlineActions.line, mainlineActions.contains, mainlineActions.waiting, items ? mainlineActions.place : withoutUndo(mainlineActions.place), mainlineActions.tasks, mainlineActions.command, mainlineActions.decide, mainlineActions.open,
      ...(items ? Object.values(mainlineItemActions) : []), ...(relationHandlers.length ? Object.values(relationActions) : []), ...(elsewhere ? Object.values(elsewhereActions) : []), ...(host ? Object.values(automaticActions) : [])],
    handlers: [
      bindActionHandler(mainlineActions.line, (input, caller) => readWorkLine(caller, clientFor(caller), input, items, reviews, slicesFor(caller))),
      bindActionHandler(mainlineActions.contains, (input, caller) => workLineContains(caller, clientFor(caller), input, items)),
      bindActionHandler(mainlineActions.waiting, (input, caller) => readWaiting(caller, clientFor(caller), input,
        host && withPersonNotices(host.homeDirectory, false, ({ all }) => all.putOffs().filter(one => one.partition_id === caller.project_id)) || undefined, reviews)),
      bindActionHandler(mainlineActions.place, (input, caller) => placeTask(caller, clientFor(caller), input, items)),
      bindActionHandler(mainlineActions.tasks, (_input, caller) => readBackgroundTasks(caller, clientFor(caller), undefined, reviews)),
      bindActionHandler(mainlineActions.command, (input, caller) => runBackgroundTaskCommand(caller, clientFor(caller), input)),
      bindActionHandler(mainlineActions.decide, (input, caller) => decideBackgroundTask(caller, clientFor(caller), input, reviews)),
      bindActionHandler(mainlineActions.open, (input, caller) => openObject(caller, clientFor(caller), input)),
      ...itemHandlers, ...relationHandlers, ...elsewhereHandlers, ...automaticHandlers,
    ] };
}

// ---- Held reviews for background tasks ----

function reviewOwnerOf(caller: ActionCallContext, provider: ActionProvider) {
  return isDirectLocalPerson(caller) && caller.project_id && provider.kind === "plugin" && provider.plugin_id && provider.plugin_install_id
    && (!provider.project_id || provider.project_id === caller.project_id)
    ? { project_id: caller.project_id, plugin_id: provider.plugin_id, install_id: provider.plugin_install_id } : null;
}

function reviewMatches(request: AgentReviewRequest | null | undefined, owner: NonNullable<ReturnType<typeof reviewOwnerOf>>, sessionId: string): request is AgentReviewRequest {
  return !!request && request.project_id === owner.project_id && request.plugin_id === owner.plugin_id
    && request.reference.owner.kind === "agent-review" && request.reference.owner.install_id === owner.install_id && request.run?.session_id === sessionId;
}

/** The same queue, review document and self-approval guard used in a session's review surface. */
export function mainlineHeldReviews(queueFor: () => Promise<AgentReviewQueue | undefined>, _computerHolder?: () => ComputerRoundHolder | null): TaskReviewPorts {
  const openOf = (queue: AgentReviewQueue, owner: NonNullable<ReturnType<typeof reviewOwnerOf>>, tasks: Parameters<TaskReviewPorts["open"]>[2]) => {
    const hints = tasks.flatMap(task => task.held_reviews ? [{ task: task.id, ...task.held_reviews }] : []);
    const pending = new Map(queue.pendingIds(owner, hints.map(hint => hint.session_id)).map(row => [row.session_id, new Set(row.ids)]));
    return hints.map(hint => ({ ...hint, ids: hint.ids.filter(id => pending.get(hint.session_id)?.has(id)) }));
  };
  return {
    async open(caller, provider, tasks) {
      const owner = reviewOwnerOf(caller, provider), queue = owner && await queueFor();
      return new Map(owner && queue ? openOf(queue, owner, tasks).map(({ task, ids }) => [task, ids]) : []);
    },
    async read(caller, provider, tasks) {
      const result = new Map<string, BackgroundTaskHeldReview[]>(), owner = reviewOwnerOf(caller, provider);
      if (!owner || !hasProtectedWebAction(caller.user_action)) return result;
      const queue = await queueFor();
      if (!queue) return result;
      const hints = openOf(queue, owner, tasks), owned = new Set(hints.flatMap(hint => hint.ids));
      const rows = new Map((await queue.readMany([...owned])).map(row => [row.request.review_id, row]));
      caller.signal?.throwIfAborted();
      for (const hint of hints) {
        const decisions = hint.ids.flatMap((id): BackgroundTaskHeldReview[] => {
          const row = rows.get(id);
          const decision = row && reviewMatches(row.request, owner, hint.session_id) ? projectReviewForTask(row) : null;
          return decision ? [decision] : [];
        });
        if (decisions.length) result.set(hint.task, decisions);
      }
      return result;
    },
    async decide(caller, provider, review, source) {
      const assertPerson = () => {
        if (!isDirectLocalPerson(caller) || !hasProtectedWebAction(caller.user_action)) throw new ActionError("actions.forbidden", "Review decision requires the person's approval entry", { text_key: "workbench.agent-review.entry-refused" });
      };
      assertPerson();
      const owner = reviewOwnerOf(caller, provider), queue = await queueFor();
      const changed = () => mainlineErrors.decision_changed("Review is no longer open for a decision", { key: "workbench.agent-review.cannot-decide" });
      if (!owner || !queue) throw changed();
      const assertCurrent = (request: AgentReviewRequest | null) => {
        assertPerson();
        assertCallerCurrent(caller);
        source.authority.assertCurrent();
        if (!reviewMatches(request, owner, review.sessionId) || request.reference.version !== review.version || picksFolder(request)) throw changed();
      };
      assertCurrent(queue.get(review.id));
      await queue.refresh(owner.project_id);
      return await queue.respond({ review_id: review.id, version: review.version, decision: review.role, actor_id: caller.actor_id }, {
        beforeEffect: async () => {
          await caller.beforeEffect();
          await source.authority();
        },
        beforeSave: source.checkTask,
        assertCurrent,
      });
    },
  };
}

// ---- Mainline row presentations ----

/** Both item surfaces render the same installations that can declare an item source in mainlineHost. */
export async function mainlinePresentations(
  plugins: ProjectPluginHost,
  projectId: string,
  client: BoundActionClient,
  subjects: ActionSubject[],
  signal: AbortSignal,
) {
  const rows = new Map<string, { markup: string; done: boolean }>();
  if (!subjects.length) return rows;
  const [{ installations }, directory] = await Promise.all([
    scopeInstallationsFor(plugins, projectId),
    client.discover(),
  ]);
  const routes = subjects.flatMap((subject) => {
    const candidates = installations.flatMap((install) => {
      const { record, manifest } = install;
      if (record.state !== "running") return [];
      const object = manifest?.presentation?.objects.find((entry) => entry.kind === subject.kind);
      const form = object && presentationFormFields(object, "row");
      if (!manifest || !object || !form) return [];
      const ownerPrefix = pluginTextOwner(manifest).prefix;
      return directory
        .filter(
          (action) =>
            action.provider.plugin_install_id === record.install_id &&
            action.provider.plugin_id === record.plugin_id &&
            isPresentationValuesReader(action) &&
            action.action.subject_kinds.includes(subject.kind) &&
            action.availability.available,
        )
        .map((action) => ({
          install,
          object: { ...object, owner: record.plugin_id, owner_prefix: ownerPrefix },
          subject,
          action,
          fields: form.fields,
        }));
    });
    return candidates.length === 1 ? candidates : [];
  });
  const deadline = startSurfaceRead(signal);
  try {
    const current = () => { signal.throwIfAborted(); };
    const answers = await readSurfaceValues(
      routes,
      {
        values: (action, input, readSignal) =>
          client.invoke<PresentationValuesInput, PresentationValues>(
            { capability_id: action.capability_id, operation: action.operation, action: action.action, provider_id: action.provider.provider_id },
            input,
            { signal: readSignal, query_only: true, beforeEffect: async () => readSignal.throwIfAborted() },
          ),
      },
      deadline,
      current,
    );
    current();
    const locale = activeLocale();
    const projectReaders = new Map(installations.map((entry) => [entry.record.plugin_id, entry.readLocalePacks()]));
    const actionWords = resolveActionLibraryWords(directory, { projectReaders, locale });
    for (const { install, object, subject, action } of routes) {
      install.assertCurrent();
      const read = answers.get(actionSubjectKey(subject))?.item;
      if (!read || read.state !== "ok") continue;
      const status = object.status, raw = status && read.values?.[status.field];
      const ring = status && typeof raw === "string" && Object.hasOwn(status.map, raw) ? status.map[raw]?.ring : undefined;
      const ownerName =
        actionWords.providers.get(action)
        ?? (install.manifest ? kitPluginWords(install, locale ?? undefined).name : undefined)
        ?? action.provider.title;
      // The markup is made here, so the owner's words are read here, from this very installation.
      const words = install.readLocalePacks(), draw = () => renderPresentationForm(object, "row", { locale, ownerDisplay: { name: ownerName }, read });
      const markup = words ? runWithRegisteredText(words, draw) : draw();
      rows.set(subject.kind + ":" + subject.id, { markup, done: Boolean(ring && stateRingFamily(ring) === "done") });
    }
    return rows;
  } finally {
    deadline.dispose();
  }
}
