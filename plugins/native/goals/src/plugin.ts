import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { GOALS_PLUGIN_ID, GOALS_TEXT_PREFIX } from "./identity.js";
import { promptBodies } from "./native-markdown.js";
import { splitStepsHandler } from "./split-steps.js";
import { goalSections } from "./sync-sections.js";
import { MATERIALS_PROVIDER_ID, materialsActions, type MaterialsPinnedResult, type MaterialsReadResult } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { setTimeout } from "node:timers/promises";
import { ActionError, pluginMayNameTextKey, pinActionSubject, pinnableSubjectKinds, type ActionClient, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDatabase, PluginDefinition, PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import { goalEntryActions } from "./contract/goal-actions.js";
import { createGoalItemHandlers, createGoalsPresentationHandlers } from "./presentation.js";
import { createGoalsActionHandlers } from "./actions.js";
import { createGoalSourceReviewHandlers, type GoalsInputPorts } from "./input-actions.js";
import { createGoalsAttachActionHandlers } from "./attach-actions.js";
import { confirmedGoalDeliverables } from "./deliverable-actions.js";
import { readMolisWorkSnapshot } from "./snapshot-query.js";
import { goalsRoutes } from "./http/index.js";
import { GOALS_CATCH_UP_JOB, goalsManifest } from "./manifest.js";
import { goalsTreeUiContribution } from "./tree-ui.js";
import { goalsStageUiContribution } from "./page/workbench-stage.js";
import { GoalsModule, GoalInputBindings } from "./module/index.js";
import { requestHash } from "./module/command-support.js";
import { bindLibraryPartition } from "./module/library-partition.js";
import { GovernanceCollaborationModule, GovernanceEventDecisions } from "./governance/index.js";
import { createGoalsApplication } from "./goals-application.js";
import { PluginSqlite } from "./plugin-sqlite.js";
import { eventDecisionVersion, goalsDecisionOfferHandlers, treeDecisionVersion } from "./decision-offers.js";
import { goalForDecisionRequest } from "./module/event-state-decision-records.js";
import { createGoalsPresentationBatchReader } from "./module/presentation-read.js";
import { attentionOver, journalOver, ledgerOver } from "./runtime-ports.js";
import { goalActor } from "./action-contract.js";
import { goalPublication, publishedGoal } from "./publication.js";
import { acceptanceReading } from "./acceptance-summary.js";
import { goalsAcceptanceWiring, type GoalsProjectWindow } from "./plugin-acceptance.js";

const READ_ARTIFACT = { capability_id: "artifacts.read" } as const;
/** The platform's materials service: a reference read back (head), and what fixed versions stand for. */
const READ_MATERIAL = { capability_id: materialsActions.read.capability_id, provider_id: MATERIALS_PROVIDER_ID } as const;
const READ_PINNED = { capability_id: materialsActions.pinned.capability_id } as const;
/** Their own windows: the artifact and the object's owner are asked outside any database window, and the rows written after. */
const SELF_WINDOWED = new Set<string>([goalEntryActions.fragmentSplit.capability_id, "goals.deliverables.add", "goals.deliverables.remove", "goals.deliverables.list", "goals.deliverables.pin", "goals.deliverables.candidates",
  "goals.artifact_inputs.add", "goals.artifact_inputs.remove", "goals.artifact_inputs.list", "goals.artifact_inputs.pin", "goals.inputs.bind", "goals.inputs.list", goalEntryActions.inputsReviewSource.capability_id, goalEntryActions.inputsReviewChange.capability_id]);

/** What of the call's authority another plugin's action is run under (the directory runs it as this caller, never as Goals). */
function controlOf(caller: ActionExecutionContext): PluginExecutionControl {
  const { signal, beforeEffect, assert_authority_current, retainBackgroundAuthority, locale, page_context, query_only } = caller;
  return { beforeEffect, ...(signal ? { signal } : {}), ...(assert_authority_current ? { assert_authority_current } : {}),
    ...(retainBackgroundAuthority ? { retainBackgroundAuthority } : {}), ...(locale ? { locale } : {}), ...(page_context ? { page_context } : {}),
    ...(query_only ? { query_only } : {}) };
}


/** Goals receives the platform's own decision in this project. */
function projectGovernance(sqlite: PluginSqlite, projectId: string, journal: ReturnType<typeof journalOver>,
  approvalHistory: NonNullable<PluginDatabase["approvalHistory"]>): GovernanceCollaborationModule {
  const eventDecisions = new GovernanceEventDecisions(() => {
    const decision = sqlite.currentDecision();
    if (!decision) throw new ActionError("actions.forbidden", "Missing recorded user decision", { text_key: "common.error.forbidden" });
    return decision;
  });
  return new GovernanceCollaborationModule({ db: sqlite, journal, eventDecisions, treeApprovals: {
    current: () => sqlite.currentDecision(),
    read(project, id) {
      const record = project === projectId ? approvalHistory.read(id) : null;
      return record && "request_key" in record ? record : null;
    },
  } });
}

function bindProjectWindows(window: GoalsProjectWindow, before: ReadonlyMap<string, (caller: ActionExecutionContext, input: unknown) => Promise<unknown>>, ready: Promise<void>, assertReviewCurrent: () => void) {
  return (binding: ActionHandlerBinding): ActionHandlerBinding => {
    if (SELF_WINDOWED.has(binding.capability_id)) return { ...binding, handle: async (caller, input) => { await ready; return binding.handle(caller, input); } };
    const definition = goalsManifest.actions!.find(entry => entry.capability_id === binding.capability_id);
    if (!definition) throw new ActionError("actions.unredeemed", `Undeclared Goals capability ${binding.capability_id}`, { text_key: "common.error.unavailable" });
    // Only a call with something prepared before its window gets a third argument; every other handler is called as the platform calls it.
    const handle = (caller: ActionExecutionContext, input: unknown, prepared: unknown) => prepared === undefined
      ? binding.handle(caller, input) : (binding.handle as (caller: ActionExecutionContext, input: unknown, prepared: unknown) => unknown)(caller, input, prepared);
    const apply = (caller: ActionExecutionContext, input: unknown, prepared: unknown) => {
      if (definition.action.requires_trusted_decision) assertReviewCurrent();
      return handle(caller, input, prepared);
    };
    const run = definition.operation === "command"
      ? (caller: ActionExecutionContext, input: unknown, prepared: unknown) => window.write(caller, () => apply(caller, input, prepared))
      : async (caller: ActionExecutionContext, input: unknown, prepared: unknown) => window.read(() => handle(caller, input, prepared));
    const prepare = before.get(binding.capability_id);
    return { ...binding, handle: async (caller, input) => { await ready; const prepared = await prepare?.(caller, input); return run(caller, input, prepared); } };
  };
}

/**
 * Goals as a Plugin Runtime plugin in a project (PG-094 S11). Its modules are built once over `PluginSqlite`, and each call lends them the platform's handle for the
 * length of one synchronous window: a read window for a query, the transaction of `services.project_database` for a command (after
 * the caller's authority is asked again). Attention, the Context Ledger and the journal join that transaction, so a Goal, its
 * event, its reminder and its link are written together or not at all.
 */
export function createGoalsPlugin(): PluginDefinition {
  let problem: Pick<ActionError, "code" | "text_key" | "text_args"> | null = null;
  return { manifest: goalsManifest, prompt_bodies: promptBodies,
    syncProjection(_id, scope) {
      const database = scope.database;
      if (!database) throw new ActionError("actions.unredeemed", "Reference checks require the partition database", { text_key: "common.error.unavailable" });
      return { sections: goalSections, hasReference(projectId, assetId, version) {
        scope.authorize();
        return projectId === scope.projectId && version === undefined && database.get("SELECT goal_id FROM goals WHERE goal_id=?", [assetId]) !== null;
      } };
    },
    async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const projectId = context.project_id, services = context.services;
    const database = services?.database, attention = services?.attention, ledger = services?.contextLedger, actions = services?.actions, background = services?.background;
    const approvalRules = database?.approvalRules, approvalHistory = database?.approvalHistory;
    if (!projectId || !services || !database?.journal || !approvalRules || !approvalHistory || !attention || !ledger || !actions?.directory || !background) {
      throw new ActionError("actions.unredeemed", "Goals requires a partition database, approvals, attention, the reference ledger, an action directory and background jobs", { text_key: "common.error.unavailable" });
    }
    const directory = actions.directory;
    const sqlite = new PluginSqlite(), clock = () => new Date();
    bindLibraryPartition(sqlite, projectId);
    const journal = journalOver(sqlite, projectId), attentionPort = attentionOver(sqlite, attention, projectId), ledgerApi = ledgerOver(sqlite, ledger, projectId);

    const governanceModule = projectGovernance(sqlite, projectId, journal, approvalHistory);
    const inputs = new GoalInputBindings(sqlite, ledgerApi);
    const goals: GoalsModule = new GoalsModule(sqlite, journal, { validateRelationGraph: (project, input) => goals.planning.validateRelationAddition(project, input) },
      { now: clock, deliverables: (project, goalId) => confirmedGoalDeliverables(ledgerApi, project, goalId),
        approvalRules: (project, history) => {
          if (project !== projectId) throw new ActionError("actions.scope_mismatch", "Approval policy belongs to another project", { text_key: "common.error.forbidden" });
          return approvalRules.read(history).rules;
        } });
    // The platform's acceptance, read and hung by Goals itself outside its windows; what a write hung goes once it commits (§10.3).
    const acceptance = goalsAcceptanceWiring({ actions, control: controlOf, sqlite, database, goalIds: () => goals.query.listGoals(projectId).map(goal => goal.goal_id) });
    const window = acceptance.window;
    const application = createGoalsApplication({ goals: { commands: goals.commands, lifecycle: goals.lifecycle, planning: goals.planning, query: goals.query, events: goals.events },
      governance: governanceModule, attention: attentionPort, clock, requirementsHung: acceptance.requirementsHung });
    // The board of a project is made when Goals first starts over its root row (the catch-up below), before anyone has asked for it, so a
    // person's first explicit initialization (`molis-work v1 init` over a database no catalog made) finds it there. It is the board that
    // call asked for: it is answered with that board and recorded as the call's own receipt (a retry replays), not refused as existing.
    // Only the board this very start made is adopted, and once; a board made in an earlier run or by an earlier call is still refused.
    let madeByCatchUp: { project_id: string; observed_event_cursor: number } | null = null;
    const catchUpActor = context.actor_id ?? "", catchUpKey = `project-catalog-create-${projectId}`;
    const initializeBoard: typeof goals.commands.initializeBoard = input => {
      try { return goals.commands.initializeBoard(input); } catch (error) {
        if (!(error instanceof ActionError) || error.code !== "goals.board.exists" || !madeByCatchUp) throw error;
        const outcome = madeByCatchUp;
        madeByCatchUp = null;
        journal.putIdempotency({ projectId, actorId: input.actor_id, operation: "initialize_board", key: input.idempotency_key, requestHash: requestHash({}), outcome, at: clock().toISOString() });
        return { ...outcome, replayed: false };
      }
    };
    const snapshot = () => readMolisWorkSnapshot({ goals: goals.query, governance: governanceModule.query }, projectId);
    const events = () => sqlite.journalReader().readEventsDescending();

    const clientFor = (caller: ActionExecutionContext): ActionClient => ({ discover: () => directory.discover(), discoverOne: (_context, reference) => directory.discoverOne(reference), invoke: (_context, reference, input) => directory.invoke(reference, input, controlOf(caller)) });
    const materials: Pick<GoalsInputPorts, "readMaterial" | "pinned"> = {
      readMaterial: (caller, ref) => directory.invoke<MaterialsReadResult>(READ_MATERIAL, { ref, mode: "head" }, controlOf(caller)),
      pinned: (caller, versions) => directory.invoke<MaterialsPinnedResult>(READ_PINNED, { versions }, controlOf(caller)),
    };
    const batchReader = createGoalsPresentationBatchReader(sqlite);
    const handlers = createGoalsActionHandlers({ events: application.goalEvents, acknowledgements: goals.acknowledgements, projectId,
      board: { initializeBoard },
      collection: { snapshot, events, goals: application.goalQueries, inputs, eventWork: application.goalEvents, batchReader,
        listActivePolicyBindings: targetProjectId => goals.query.listActivePolicyBindings(targetProjectId) },
      batchReader,
      readSearchHeaders: goals.query.searchHeaders,
      readGoal: goalId => application.goalQueries.getGoal(projectId, goalId),
      readContract: goalId => application.goalQueries.readGoalContract(projectId, goalId),
      deliverables: { ledger: ledgerApi, ...window, invalidate: target => services.ui.invalidate(target),
        readArtifact: async (caller, reference) => (await directory.invoke<{ selected: { title: string; version: number; artifact_type_id: string; availability: string; lifecycle_state: string } | null }>(READ_ARTIFACT, { reference }, controlOf(caller))).selected,
        pin: async (caller, subject) => (await pinActionSubject(clientFor(caller), caller, subject)).artifact,
        pinnableKinds: caller => pinnableSubjectKinds(clientFor(caller), caller) },
      materials,
      history: { snapshot, journalEvents: events },
      planning: { planning: goals.planning },
      lifecycle: { lifecycle: goals.lifecycle, trashedPage: goals.query.trashedPage, setActiveGoal: (...args) => goals.commands.setActiveGoal(...args), eventCursor: () => journal.eventCursor(projectId) },
      configuration: { commands: goals.commands, query: goals.query, eventCursor: () => journal.eventCursor(projectId) },
      tree: { submitGoalTreeProposal: input => application.goalTreeSubmission.submitGoalTreeProposal(input),
        listGoalTreeProposals: query => application.goalTree.listGoalTreeProposals(query),
        checkGoalTreeProposal: input => application.goalTreeCheck.checkGoalTreeProposal(input),
        decideGoalTreeProposal: input => {
          const entry = sqlite.currentDecision()?.source.entry;
          return application.goalTreeDecision.decideGoalTreeProposal({ ...input, authority: { ...input.authority,
            whole_confirmation_prompted: entry?.whole_confirmation_prompted, prompted_proposal_id: entry?.prompted_subject_id } });
        } } });
    handlers.push(splitStepsHandler(services.model, window, projectId, journal, input => application.goalTreeSubmission.submitGoalTreeProposal(input),
      id => application.goalTree.readNative(projectId, id)));
    handlers.push(...createGoalSourceReviewHandlers(projectId, inputs, goalId => Boolean(application.goalEvents.readDirectoryItem(projectId, goalId)),
      { ...window, readMaterial: materials.readMaterial }, () => sqlite.currentDecision(), {
        async readAcceptance(caller, goalId) {
          const view = (await acceptance.read(caller, [goalId]))?.get(goalId);
          return view && acceptanceReading(view);
        },
        recordNote: input => application.goalEvents.recordNote(input),
        recordTrustedDecision: input => application.goalEvents.recordTrustedDecision(input),
      }));
    handlers.push(...goalsDecisionOfferHandlers(id => application.goalEvents.readState(projectId, id),
      id => application.goalTree.readNative(projectId, id), id => goalForDecisionRequest(sqlite, id),
      { kind: "plugin", scope: "project", project_id: projectId, plugin_id: context.plugin_id,
        install_id: context.install_id, installation_generation: context.installation_generation, provider_id: context.provider_id ?? context.plugin_id }));

    // What drifted while the project was closed catches up once: the board of a library the platform made with its root row alone,
    // and the decision reminders. It runs as the installation's own job, the one place a write outside an action may reach Attention.
    // A call waits for the catch-up to end (it ends in one transaction), so the first call of a new project meets its board.
    const ready = background.keep(GOALS_CATCH_UP_JOB, async control => {
      // Nothing is written inside activation: the Runtime registers the contribution and marks the installation running first.
      await setTimeout(0, undefined, { signal: control.signal });
      try {
        let made: { project_id: string; observed_event_cursor: number } | null = null;
        await database.transaction(() => control.beforeEffect(), transaction => sqlite.write(transaction, () => {
          if (!goals.query.getBoard(projectId)) {
            const { project_id, observed_event_cursor } = goals.commands.initializeBoard({ project_id: projectId, actor_id: catchUpActor, idempotency_key: catchUpKey });
            made = { project_id, observed_event_cursor };
          }
          application.projectOpened(projectId);
        }));
        madeByCatchUp = made;
        problem = null;
      } catch (error) {
        control.assert_authority_current();
        problem = error instanceof ActionError && error.text_key && pluginMayNameTextKey(error.text_key, GOALS_TEXT_PREFIX)
          ? { code: error.code, text_key: error.text_key, text_args: error.text_args }
          : { code: error instanceof ActionError ? error.code : "actions.execution_failed", text_key: "common.error.internal" };
      }
    }).done.then(() => undefined, () => undefined);

    // What a call asks of other owners before its window opens (a window is synchronous): the platform's view of the Goal's requirements.
    const windowed = bindProjectWindows(window, acceptance.before, ready, () => {
      const proof = sqlite.currentDecision();
      if (!proof) throw new ActionError("actions.forbidden", "Original recorded decision is missing", { text_key: "common.error.forbidden" });
      const { subject, version } = proof.review.target;
      const current = subject.kind === "goal" ? eventDecisionVersion(application.goalEvents.readState(projectId, subject.id))
        : treeDecisionVersion(application.goalTree.readNative(projectId, subject.id));
      if (current !== version) throw new ActionError("actions.conflict", "The goal or proposal changed since review", { text_key: "goals.error.review-stale" });
    });

    const running = handlers.map(windowed);
    const publication = goalPublication.bind(services.fixedVersions!, {
      async snapshot(id, caller) {
        await ready;
        const view = (await acceptance.read(caller, [id]))?.get(id);
        if (!view) throw new ActionError("goals.event_requirement.unread", "Could not read goal requirements", { text_key: "goals.error.event-requirement.unread" });
        return window.read(() => {
          const goal = goals.query.getGoal(projectId, id);
          return goal && !goal.trashed_at ? publishedGoal(goal, view, goals.query.listRelations(projectId, id)) : null;
        });
      },
      preview: ({ title, outcome, why, business_logic, requirements, definition: d }) => ({
        media_type: "text/plain", text: [title, outcome, why, business_logic, ...d.in_scope, ...d.out_of_scope, ...d.constraints,
          ...d.required_inputs, ...d.promised_outputs, ...d.acceptance_criteria.flatMap(c => [c.statement, c.pass_condition, ...c.required_evidence]),
          ...requirements.map(r => r.statement)].filter(Boolean).join("\n"),
      }),
      async save({ title, outcome, why, business_logic, priority, requirements, definition }, caller, copyId) {
        await ready;
        return window.write(caller, () => {
          const { goal } = application.goalEvents.createIntent({ project_id: projectId, ...goalActor(caller),
            title, outcome, why, business_logic, priority, requirements, idempotency_key: "publish:" + copyId }, { definition });
          return { surface: GOALS_PLUGIN_ID, id: goal.goal_id, title: goal.title };
        });
      },
    });
    return { views: [goalsTreeUiContribution, goalsStageUiContribution],
      // 「挂到…」 (batch 44 C1): the platform-shaped parts, each over Goals' own handlers in their own windows.
      actions: [...running, ...publication, ...createGoalsAttachActionHandlers(running, () => window.read(() => goals.query.listGoals(projectId,
        { include_archived: false, include_trashed: false }).map(goal => goal.goal_id))), ...createGoalsPresentationHandlers(projectId, goals.query, application.goalEvents, window.read, ready, acceptance.read, batchReader),
        // 「建成目标」 is Goals' own create, in its own write window; the next step is a read like the presentation values.
        ...createGoalItemHandlers(projectId, windowed(handlers.find(binding => binding.capability_id === goalEntryActions.create.capability_id)!), goals.query, application.goalEvents,
          window.read, ready, batchReader)],
      routes: goalsRoutes({ actions: request => ({ discover: async () => [], discoverOne: async () => undefined, invoke: (definition, input) => actions.invoke(definition, input, request.execution) }) }) };
  }, async health() {
    return problem ? { ok: false, message: tryUiText(problem.text_key ?? "common.error.internal", problem.text_args) ?? problem.code }
      : { ok: true, message: tryUiText("goals.tree-ui.ready") ?? "Ready" };
  } };
}
