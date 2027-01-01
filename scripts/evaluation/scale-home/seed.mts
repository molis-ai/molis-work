/**
 * Fills an empty directory with a large made-up Home and keeps it, for the measurements and walkthroughs of batch 57.
 *
 *   node --import tsx scripts/evaluation/scale-home/seed.mts --out <empty or new directory> [--size full|small] [--today YYYY-MM-DD]
 *
 * README.md says what goes in, how, and how to open it. Refuses the person's own Home and any directory that holds something.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import {
  LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, bindActionClient, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { RecurrenceRule } from "@molis-ai/molis-work-contracts/platform/recurrence";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { createDesktopWebCore, openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, ensureSystemAgentService, molisWorkHostProjectReference, recordProjectEnabledConsentAtHome, workspaceRefFor } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { feedQueryActions, type FeedSourceRecord } from "@molis-ai/molis-work-plugin-feed";
import { JELLY_ACTIONS, JELLY_ACTION_PERMISSIONS, JELLY_PLUGIN_ID, createJellyActionHandlers, jellyActions } from "@molis-ai/molis-work-plugin-jelly";
import { LINGGUANG_ACTIONS, LINGGUANG_ACTION_PERMISSIONS, LINGGUANG_PLUGIN_ID, createLingguangActionHandlers, lingguangActions, type LingguangStore } from "@molis-ai/molis-work-plugin-lingguang";
import { PAGES_ACTIONS, PAGES_ACTION_PERMISSIONS, PAGES_PLUGIN_ID, createPagesActionHandlers, pagesActions, type PagesStore } from "@molis-ai/molis-work-plugin-pages";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { TODO_ACTIONS, TODO_ACTION_PERMISSIONS, TODO_PLUGIN_ID, createTodoActionHandlers, localDate, todoActions, type TodoStore } from "@molis-ai/molis-work-plugin-todo";
import { startStandInModelServer, type StandInAnswer, type StandInRequest } from "@molis-ai/molis-work-service-evaluation/harness";
import { LocalHostHttpClient } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "../../../tests/fixtures/builtin-plugin-uuids.js";
import { createLocalFeedSourceService } from "../../../tests/fixtures/feed-library.js";
import { openJellyStore, openLingguangStore, openPagesStore, openTodoStore } from "../../../tests/fixtures/plugin-home-stores.js";
import { EvaluationCliUsageError, assertIsolatedScratchHome, withIsolatedEvaluationHome } from "../home-guard.mjs";
import { STAND_IN_DUMMY_TOKEN, configureIsolatedModelProvider } from "../stand-in-server.mjs";
import { code, dayFrom, markdown, paragraph, person, place, seeded, title } from "./content.mts";
import { LARGE_FILE, sourceFile, writeReferences, writeRepository } from "./folder.mts";
import { SCALE_PLANS, type ProjectPlan, type ScaleSize, type SpacePlan } from "./plan.mts";

const { values } = parseArgs({ options: { out: { type: "string" }, size: { type: "string", default: "full" }, today: { type: "string" } } });
if (!values.out) throw new EvaluationCliUsageError("Give --out <an empty or new directory>");
// The Home and the folders its projects work in lie side by side: a Home that is not its own from the start is refused by the product.
const out = assertIsolatedScratchHome(values.out);
if (!Object.hasOwn(SCALE_PLANS, values.size)) throw new EvaluationCliUsageError(`--size is one of ${Object.keys(SCALE_PLANS).join(", ")}`);
const anchor = values.today ?? localDate();
if (!/^\d{4}-\d{2}-\d{2}$/u.test(anchor) || Number.isNaN(Date.parse(anchor))) throw new EvaluationCliUsageError("--today is a day as YYYY-MM-DD");
const plan = SCALE_PLANS[values.size as ScaleSize];

const PROVIDER = "scale-stand-in", MODEL = "stand-in";
const projectIdOf = (project: ProjectPlan) => `project-onboarding-00000000-0000-4000-8000-${String(project.key).padStart(12, "0")}`;
const REPEATS: readonly RecurrenceRule[] = [{ unit: "day", every: 1 }, { unit: "week", every: 1, weekdays: [5] }, { unit: "week", every: 2, weekdays: [1, 3] }, { unit: "month", every: 1, day: { on: "date", date: 15 } }];
const PERSONAL_PLUGINS = ["todo", "jelly", "lingguang", "pages", "feed", "inbox"] as const;
interface Space { readonly id: string; readonly name: string; readonly plan: SpacePlan }
const spaces: readonly Space[] = [{ id: PERSONAL_SPACE_PROJECT_ID, name: "personal", plan: plan.personal }, ...plan.projects.map(project => ({ id: projectIdOf(project), name: project.name, plan: project }))];

const started = performance.now();
const say = (text: string) => console.log(`${((performance.now() - started) / 1_000).toFixed(0).padStart(5)} s  ${text}`);

/**
 * What the model of a Coding round answers. A round opens with one numbered request from `codingRound`; it reads a file, every third one also
 * writes one, and then it reports at length. Anything else the Host asks a model for on the side gets a short plain answer.
 */
function answer(request: StandInRequest): StandInAnswer {
  // The Host's own notices stand behind the person's words, so the request is looked for and not taken from the end.
  const messages = (request.body.messages as readonly { readonly role: string; readonly content?: unknown }[]).map(({ role, content }) => ({ role, round: role === "user" ? /第 (\d+) 轮：/u.exec(JSON.stringify(content))?.[1] : undefined }));
  const latest = messages.findLastIndex(message => message.round !== undefined), usage = { input: 6_000, output: 700 };
  if (latest < 0 || !request.tools.includes("read")) return { text: "整理仓库工具", usage: { input: 60, output: 8 } };
  const round = Number(messages[latest]!.round), random = seeded(`round-${round}`), done = messages.slice(latest).filter(message => message.role === "tool").length;
  if (done === 0) return { calls: [{ name: "read", input: { path: round % 10 === 0 ? LARGE_FILE : sourceFile(round % plan.folder.files) } }], usage };
  if (done === 1 && round % 3 === 0) return { calls: [{ name: "write", input: { path: `notes/round-${String(round).padStart(3, "0")}.md`, text: markdown(random, 4) } }], usage };
  return { text: `${markdown(random, 5)}\n\n\`\`\`ts\n${code(random, round % 10 === 0 ? 240 : 30).join("\n")}\n\`\`\`\n`, usage };
}
const codingRound = (round: number) => `第 ${round} 轮：${title(seeded(`ask-${round}`), round - 1)}，先看相关文件，再说明怎么处理。`;

/** The plugins' own handlers over one space's libraries, called as the person, with no Host running. Only what the space holds gets a library. */
function closedSpace(home: string, { id, plan: size }: Space) {
  const actions = new ActionService(), opened: { close(): void }[] = [];
  const keep = <Store extends { close(): void }>(store: Store): Store => { opened.push(store); return store; };
  const register = (provider_id: string, definitions: readonly ActionDefinition[], handlers: readonly ActionHandlerBinding[]) => {
    const own = new Set(handlers.map(handler => handler.capability_id));
    actions.registerProvider({ provider: { provider_id, kind: "plugin", title: provider_id, project_id: id }, definitions: definitions.filter(definition => own.has(definition.capability_id)), handlers: [...handlers] });
  };
  const never = () => { throw new Error("The seed asks no model and imports no file"); };
  if (size.todos) { const todo = keep(openTodoStore(home, undefined, id)); register(TODO_PLUGIN_ID, TODO_ACTIONS, createTodoActionHandlers({ ...ownPartitionStores<TodoStore>(run => run(todo)) })); }
  if (size.events || size.series) { const jelly = keep(openJellyStore(home, id)); register(JELLY_PLUGIN_ID, JELLY_ACTIONS, createJellyActionHandlers({ read: run => jelly.read(run), write: async run => jelly.write(run) }, { invalidate() {} })); }
  if (size.notes) { const ideas = keep(openLingguangStore(home, id)); register(LINGGUANG_PLUGIN_ID, LINGGUANG_ACTIONS, createLingguangActionHandlers({ ...ownPartitionStores<LingguangStore>(run => run(ideas)), modelAvailability: never })); }
  if (size.pages) { const pages = keep(openPagesStore(home, id)); register(PAGES_PLUGIN_ID, PAGES_ACTIONS, createPagesActionHandlers({ ...ownPartitionStores<PagesStore>(run => run(pages)), modelAvailability: never, prepareImport: never })); }
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [...TODO_ACTION_PERMISSIONS, ...JELLY_ACTION_PERMISSIONS, ...LINGGUANG_ACTION_PERMISSIONS, ...PAGES_ACTION_PERMISSIONS] };
  return { client: bindActionClient(actions, () => caller), close() { for (const store of opened) store.close(); } };
}

/** What one space holds, made through those handlers: they check, default and record every row as they do for a person pressing the button. */
async function fillSpace(client: BoundActionClient, { id, plan: size }: Space): Promise<void> {
  const random = seeded(id);
  for (let index = 0; index < size.todos; index += 1) {
    const offset = random.below(120) - 60, status = random.one(["open", "open", "open", "doing", "waiting", "done", "done", "cancelled"] as const);
    await client.invoke(todoActions.create, {
      title: title(random, index), request_id: `scale-${id}-todo-${index}`, status,
      ...(random.chance(0.6) ? { notes: paragraph(random, 1 + random.below(5)) } : {}), ...(random.chance(0.7) ? { due_date: dayFrom(anchor, offset) } : {}),
      ...(random.chance(0.3) ? { planned_date: dayFrom(anchor, offset - 2) } : {}), ...(random.chance(0.1) ? { important: true } : {}),
      ...(status === "waiting" ? { waiting: { who: person(random), what: "回信", follow_up_on: dayFrom(anchor, offset) } } : {}),
    });
  }
  for (let index = 0; index < size.events; index += 1) {
    const day = dayFrom(anchor, random.below(365) - 180), timed = random.chance(0.8), from = (8 + random.below(11)) * 60;
    await client.invoke(jellyActions.createItem, { item: { title: title(random, index), start_date: day, kind: random.chance(0.7) ? "event" : "task",
      ...(timed ? { start_time: from, end_time: from + 30 * (1 + random.below(4)) } : {}), ...(random.chance(0.4) ? { notes: `${place(random)}。${paragraph(random, 2)}` } : {}) } });
  }
  for (let index = 0; index < size.series; index += 1) {
    await client.invoke(jellyActions.createSeries, { series: { title: `例会 · ${title(random, index)}`, start_date: dayFrom(anchor, -random.below(180)), start_time: 540 + 30 * random.below(16), rule: random.one(REPEATS) } });
  }
  for (let index = 0; index < size.notes; index += 1) {
    await client.invoke(lingguangActions.create, { title: title(random, index), body: markdown(random, 1 + random.below(3)) });
  }
  for (let index = 0; index < size.pages; index += 1) {
    // One in a hundred is a long one.
    await client.invoke(pagesActions.create, { title: title(random, index), markdown: markdown(random, index % 100 === 0 ? 120 : 2 + random.below(8)), request_id: `scale-${id}-page-${index}` });
  }
}

/** Sources, and what fetching them would have brought: the product fetches public addresses only, and none of these exist. */
async function fillFeed(database: string, space: Space): Promise<void> {
  const random = seeded(`${space.id}-feed`), library = new LocalProjectDatabase(database);
  try {
    const service = createLocalFeedSourceService(library.db, space.id), { feed } = service, sources: FeedSourceRecord[] = [];
    for (let index = 0; index < space.plan.sources; index += 1) {
      // On manual, as every new source is: nothing in this Home goes to the network by itself.
      sources.push((await service.register({ kind: "configured", integration_id: "custom-rss", name: `来源 ${String(index + 1).padStart(2, "0")}`, values: { feed_url: `https://example.com/${space.id}/${index + 1}.xml` } })).source);
    }
    for (let index = 0; index < space.plan.feed_items; index += 1) {
      const at = new Date(Date.parse(`${dayFrom(anchor, -Math.floor(index / 40))}T00:00:00Z`) + random.below(86_400) * 1_000).toISOString();
      feed.ingestItem({ source: sources[index % sources.length]!, externalId: `scale-${index}`, title: title(random, index), summary: paragraph(random, 2), body: markdown(random, 1 + random.below(4)), author: person(random),
        url: `https://example.com/${space.id}/message/${index}`, occurredAt: at, attention: index < space.plan.inbox ? { reason: "manual" } : false });
    }
  } finally { library.close(); }
}

type Work = (stopped: () => boolean) => Promise<unknown>;
/** Runs the work a few at a time. After a failure the rest stops where it can and is waited for, so the Host can close and the failure is what is told. */
async function together(work: readonly Work[], width: number): Promise<void> {
  const failures: unknown[] = [], stopped = () => failures.length > 0;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, work.length) }, async () => {
    while (next < work.length && !stopped()) await work[next++]!(stopped).catch((error: unknown) => { failures.push(error); });
  }));
  if (failures.length) throw failures[0];
}

/** The Home as the web entry opens it, with its port for what only the page's own routes do. */
async function openHost(home: string) {
  const host: MolisWorkLocalHost = new MolisWorkLocalHost({ homeDirectory: home,
    workspacesFor: id => withCatalog({ homeDirectory: home }, catalog => catalog.listWorkspaceDirectory(id)),
    workspaceFor: id => withCatalog({ homeDirectory: home }, catalog => workspaceRefFor(catalog, id)),
    directoriesFor: id => withCatalog({ homeDirectory: home }, catalog => catalog.projectDirectories(id)) });
  const withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]> = host.configurePersonalPlanning(home, withMolisWorkProjectCatalog);
  const controlToken = randomUUID(), server = createDesktopWebCore({ ptyClientFilePath: () => "" })({ homeDirectory: home, localHost: host, controlToken });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const web = new LocalHostHttpClient({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, controlToken });
  const clientOf = async (id: string) => {
    const project = await withCatalog({ homeDirectory: home }, catalog => catalog.getProject(id));
    const reference = molisWorkHostProjectReference({ projectId: id, databasePath: project.database_path }), caller = await host.localPersonContext(reference);
    return bindActionClient(host.actionClient(reference), () => caller);
  };
  return { host, web, clientOf, async close() {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    // A caller is told after ten seconds that the Host has not closed yet; the close goes on, and asking again waits for the same one. A full Home
    // takes longer: its index is still being made.
    for (const until = performance.now() + 5 * 60_000; ;) {
      try { await host.close(); return; }
      catch (error) { if ((error as { code?: string }).code !== "host.close_timeout" || performance.now() > until) throw error; }
    }
  } };
}
type OpenHost = Awaited<ReturnType<typeof openHost>>;

/** Real rounds through Coding's own route and the product's runtime; only the model is a script. */
async function holdConversations(open: OpenHost, home: string, project: ProjectPlan, folders: { readonly output: string; readonly references: string }): Promise<void> {
  const at = `/projects/${projectIdOf(project)}`, directories = `${at}/api/project-settings/directories`;
  type Directories = { readonly directories: readonly { readonly workspace_id: string; readonly default: boolean }[]; readonly revision: string };
  const before = await open.web.get<Directories>(directories);
  const added = await open.web.post<Directories>(directories, { change: "add", input: { workspace_path: folders.references, access: "read", expected_revision: before.revision } });
  const set = await open.web.post<Directories>(directories, { change: "set_default", input: { workspace_path: folders.output, expected_revision: added.revision } });
  const workspace_id = set.directories.find(directory => directory.default)!.workspace_id;
  const sessions = `${at}/api/plugins/${builtinPluginUuid("coding")}/sessions`, system = ensureSystemAgentService(open.host, home);
  await system.ready;
  const adapter = system.agentHost.adapter("prologue");
  let first = 1, done = 0;
  const talks = project.coding.map((rounds, index): Work => {
    const from = first;
    first += rounds;
    return async stopped => {
      const { session } = await open.web.post<{ session: { session_id: string } }>(sessions, {});
      for (let round = from; round < from + rounds && !stopped(); round += 1) {
        const { run } = await open.web.post<{ run: { ref: AgentRunRef } }>(`${sessions}/${session.session_id}/runs`,
          { task: codingRound(round), intent: "execute", workspace_id, provider_id: PROVIDER, model_id: MODEL });
        const until = performance.now() + 120_000;
        for (;;) {
          const view = await adapter.read(run.ref);
          if (view.phase === "completed") {
            // A round that says it is done without its file work would leave a conversation that is long in words only.
            const worked = (name: string) => view.activity.some(item => item.name === name && item.state === "completed");
            if (!worked("read") || round % 3 === 0 && !worked("write")) throw new Error(`Round ${round} skipped its file work: ${JSON.stringify(view.activity.map(({ name, state, summary }) => ({ name, state, summary })))}`);
            break;
          }
          if (["failed", "cancelled", "stopped"].includes(view.phase) || view.awaiting_input.length) throw new Error(`Round ${round} did not complete: ${view.phase} ${view.stop_reason ?? ""}`);
          if (performance.now() > until) throw new Error(`Round ${round} did not end in two minutes: ${view.phase}`);
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        if (++done % 20 === 0) say(`  ${done} Coding rounds`);
      }
      if (index === 0) say(`the long conversation is done (${rounds} rounds)`);
    };
  });
  await together(talks, 4);
}

/** Every row of a paged list, counted page by page as a reader would. */
async function count(read: (cursor: string | null) => Promise<{ readonly items: readonly unknown[]; readonly next_cursor: string | null }>): Promise<number> {
  let total = 0;
  for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) { const page = await read(cursor); total += page.items.length; cursor = page.next_cursor; }
  return total;
}

installHostUiText();
await runWithLocale("zh", () => withIsolatedEvaluationHome({ requestedHome: join(out, "home"), keepHome: true }, async home => {
  const model = await startStandInModelServer(answer);
  try {
    const folders = { output: join(out, "repository"), references: join(out, "references") };
    mkdirSync(folders.output, { recursive: true }); mkdirSync(folders.references, { recursive: true });
    writeRepository(folders.output, plan.folder);
    writeReferences(folders.references, Math.ceil(plan.folder.files / 4));
    const catalog = await openMolisWorkProjectCatalog({ homeDirectory: home }), databases = new Map<string, string>();
    try {
      for (const project of plan.projects) await catalog.createProject({ project_id: projectIdOf(project), display_name: project.name, actor_id: LOCAL_PERSON_ACTOR_ID });
      for (const { id } of spaces) {
        const wanted = id === PERSONAL_SPACE_PROJECT_ID ? PERSONAL_PLUGINS : plan.projects.find(project => projectIdOf(project) === id)!.plugins;
        for (const name of wanted) if (!catalog.listProjectPlugins(id).includes(builtinPluginUuid(name))) catalog.addProjectPlugin({ project_id: id, plugin_id: builtinPluginUuid(name), actor_id: LOCAL_PERSON_ACTOR_ID });
        await recordProjectEnabledConsentAtHome(home, id, catalog.listProjectPlugins(id));
        databases.set(id, (await catalog.getProject(id)).database_path);
      }
    } finally { catalog.close(); }
    await configureIsolatedModelProvider({ home, withCatalog: withMolisWorkProjectCatalog, providerId: PROVIDER, displayName: "Scripted model (scale Home)", baseUrl: model.baseUrl,
      apiFormat: "openai-chat-completions", modelId: MODEL, apiKey: STAND_IN_DUMMY_TOKEN });
    say(`${spaces.length} spaces`);

    // The conversations come first, while the Home is still empty: in a full one each round reads again what the earlier ones were given to read, and costs more than the last (2027-01-01).
    const talking = await openHost(home);
    try {
      for (const project of plan.projects) if (project.coding.length) await holdConversations(talking, home, project, folders);
    } finally { await talking.close(); }

    for (const space of spaces) {
      const closed = closedSpace(home, space);
      try { await fillSpace(closed.client, space); } finally { closed.close(); }
      if (space.plan.sources) await fillFeed(databases.get(space.id)!, space);
      say(`filled ${space.name}`);
    }

    // Everything is read back through the actions a page uses, by a Host opened anew. A count that is off fails the run: numbers measured on
    // it would mean nothing.
    const reading = await openHost(home), held: Record<string, Record<string, number>> = {};
    try {
      for (const space of spaces) {
        const client = await reading.clientOf(space.id), rows: Partial<Record<keyof SpacePlan, number>> = {
          todos: await count(cursor => client.invoke(todoActions.list, { view: "all", ...(cursor ? { cursor } : {}) })) + await count(cursor => client.invoke(todoActions.list, { view: "closed", ...(cursor ? { cursor } : {}) })),
          pages: await count(cursor => client.invoke(pagesActions.list, cursor ? { cursor } : {})),
          ...(space.plan.notes ? { notes: await count(cursor => client.invoke(lingguangActions.list, cursor ? { cursor } : {})) } : {}),
          ...(space.plan.feed_items ? { feed_items: await count(cursor => client.invoke(feedQueryActions.snapshot, { page_size: 100, ...(cursor ? { cursor } : {}) })) } : {}),
        };
        for (const [kind, found] of Object.entries(rows)) if (found !== space.plan[kind as keyof SpacePlan]) throw new Error(`${space.name}: ${found} ${kind}, planned ${space.plan[kind as keyof SpacePlan]}`);
        held[space.id] = rows;
      }
      say("read back");
    } finally { await reading.close(); }
    writeFileSync(join(out, "scale-home.json"), `${JSON.stringify({ size: values.size, today: anchor, spaces: spaces.map(({ id, name, plan: planned }) => ({ id, name, planned, read_back: held[id] })) }, null, 2)}\n`);
    say(`done: ${out}`);
  } finally { await model.close(); }
}));
