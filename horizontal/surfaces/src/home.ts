import { actionReachesAudience, requireSynchronous, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PresentationOverview, PresentationOverviewDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HomeLayout, SurfaceGroup, SurfaceHomeEnable, SurfaceHomeStart, SurfaceInstallationRef, SurfaceLede, SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { actionReferenceOf, compareCodeUnits, sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { isPresentationOverviewReader, presentationOverviewProblems } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { tryOwnedTextRef, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ComposeRead } from "./composition.js";
import { composeObjects, groupState, readAttention, retainDisplayedOperations, type ObjectSource, type Projected } from "./objects.js";
import { directoryAction, ownsView } from "./operations.js";
import { isValidTimestamp, readFailureReason, subjectKey, viewKey, viewRef, viewRevision, type SurfaceHomePlugin, type SurfaceHomePorts, type SurfacePlugin } from "./ports.js";

type HomePlugin = SurfacePlugin & { home: SurfaceHomePlugin };
const isHomePlugin = (plugin: SurfacePlugin): plugin is HomePlugin => plugin.home !== undefined;

interface OverviewJob {
  plugin: HomePlugin;
  declaration: PresentationOverviewDeclaration;
  view: ActionView;
}

interface OverviewAnswer {
  job: OverviewJob;
  summary: OwnedTextRef;
  note?: OwnedTextRef;
  lede?: SurfaceLede;
  answer: PresentationOverview;
}

/** The overview's lede with its words bound to their owner; a lede whose label is not the owner's word is not shown, and a time
 *  that does not read as one is left out, so one plugin's odd answer never costs the whole surface. */
function ledeOf(answer: PresentationOverview, owner: TextOwner): SurfaceLede | undefined {
  const lede = answer.lede, label = lede && tryOwnedTextRef(lede.label, owner);
  if (!lede || !label) return undefined;
  const text = lede.invite && tryOwnedTextRef(lede.invite.text, owner), action = lede.invite && tryOwnedTextRef(lede.invite.action, owner);
  const { latest } = lede, newest = latest && isValidTimestamp(latest.at) && tryOwnedTextRef(latest.label, owner);
  return { label, ...(lede.subject ? { subject: { kind: lede.subject.kind, id: lede.subject.id } } : {}), ...(isValidTimestamp(lede.as_of) ? { as_of: lede.as_of } : {}), sentences: lede.sentences.map(({ text, sources, mark }) => ({ text, ...(sources?.length ? { sources: [...sources] } : {}), ...(mark ? { mark } : {}) })),
    ...(text && action ? { invite: { text, action } } : {}),
    ...(latest && newest ? { latest: { label: newest, at: latest.at, ...(latest.text?.trim() ? { text: latest.text } : {}), subject: { kind: latest.subject.kind, id: latest.subject.id } } } : {}) };
}

const installation = (plugin: HomePlugin): SurfaceInstallationRef => {
  const { scope, install_id, home: { installation_generation, manifest_digest } } = plugin;
  return { scope, install_id, installation_generation, manifest_digest };
};
const matchesReference = (target: ExactActionReference, view: ActionView) =>
  sameActionReference(target, actionReferenceOf(view));
const usable = (view: ActionView) => view.availability.available && actionReachesAudience(view.action, "user");

function scopedViews(views: readonly ActionView[], plugin: HomePlugin, ref: string): ActionView[] {
  return views.filter(view => viewRef(view) === ref && view.action.scope === plugin.scope && ownsView(plugin, view));
}

function authorizedView(matches: readonly ActionView[], considered: Set<ActionView>): ActionView | undefined {
  for (const view of matches) considered.add(view);
  return matches.length === 1 && usable(matches[0]!) ? matches[0] : undefined;
}

function groupInstallations(plugins: readonly SurfacePlugin[]) {
  const groups = new Map<string, HomePlugin[]>();
  for (const plugin of plugins) {
    if (!isHomePlugin(plugin)) continue;
    const group = groups.get(plugin.plugin_id);
    if (group) group.push(plugin);
    else groups.set(plugin.plugin_id, [plugin]);
  }
  return groups;
}

/** What the home reads of each plugin beyond the rows it opens with: what may have changed since the person was last here is found among these. */
const READ_AHEAD = 20;
/** How many objects of one plugin the home reads: the rows the person asked for, and one more for each they took off the page. */
function wantedOf(layout: HomeLayout | null | undefined, owner: string): number {
  const counts = layout?.blocks.flatMap(block => block.kind === "plugin" && block.plugin_id === owner ? [block.count ?? 0] : []) ?? [];
  return Math.max(READ_AHEAD, ...counts) + (layout?.row_overrides?.filter(entry => entry.hidden).length ?? 0);
}

async function readOverviews(read: ComposeRead, home: SurfaceHomePorts, groups: ReadonlyMap<string, HomePlugin[]>, considered: Set<ActionView>) {
  const jobs = [...groups.values()].flatMap(entries => {
    const matches: OverviewJob[] = [];
    for (const plugin of entries) {
      const declaration = plugin.presentation?.overview;
      if (plugin.state !== "running" || plugin.home.unavailable || !declaration) continue;
      for (const view of scopedViews(read.views, plugin, declaration.capability_id)) {
        considered.add(view);
        if (view.availability.available && actionReachesAudience(view.action, read.ports.caller.audience) && isPresentationOverviewReader(view)) matches.push({ plugin, declaration, view });
      }
    }
    return matches.length === 1 ? matches : [];
  });
  read.retain(jobs.map(job => job.view));
  const overviews = new Map<string, OverviewAnswer>(), layout = read.ports.homeLayout?.();
  const unanswered = await read.deadline.read(jobs, read.current, ({ view, plugin }, signal) => home.overview(view, signal, read.current, wantedOf(layout, plugin.plugin_id)), (job, result) => {
    const owner = job.plugin.plugin_id, words = job.plugin.text_owner;
    if ("value" in result) {
      const answer = result.value;
      const summary = tryOwnedTextRef(answer.summary, words);
      if (summary && !presentationOverviewProblems(job.declaration, answer).length) {
        const note = job.declaration.note && tryOwnedTextRef(job.declaration.note, words), lede = ledeOf(answer, words);
        overviews.set(owner, { job, answer, summary, ...(note ? { note } : {}), ...(lede ? { lede } : {}) });
        return;
      }
    }
    const reason = "error" in result
      ? readFailureReason(result.error)
      : `invalid:${presentationOverviewProblems(job.declaration, result.value).slice(0, 3).join(",") || "summary"}`;
    read.ports.diagnostic?.("overview_unavailable", { plugin_id: owner, provider_id: job.view.provider.provider_id, ref: viewRef(job.view), reason });
  });
  return { overviews, reading: new Set(read.deadline.progressive ? unanswered.map(job => job.plugin.plugin_id) : []) };
}

function openFor(entries: readonly HomePlugin[]): SurfacePluginCard["open"] {
  const selected = entries.filter(plugin => plugin.state === "running" && plugin.home.stage_view_id);
  if (selected.length !== 1) return undefined;
  const plugin = selected[0]!;
  return { kind: "stage", installation: installation(plugin), view_id: plugin.home.stage_view_id! };
}

function startsFor(overview: OverviewAnswer, read: ComposeRead, home: SurfaceHomePorts, considered: Set<ActionView>, used: ActionView[]): SurfaceHomeStart[] {
  const { job: { plugin, declaration }, answer } = overview;
  const starts: SurfaceHomeStart[] = [];
  for (const target of answer.start) {
    const ref = target.capability_id;
    if (!declaration.start?.some(item => item.capability_id === ref)) continue;
    const view = authorizedView(scopedViews(read.views, plugin, ref), considered);
    if (!view) continue;
    // The form to open is the start intake's own (contract-design §2.4), on the action as the catalog lists it.
    const intake = view.action.intake, form = intake && "start" in intake ? intake.start?.open : undefined;
    const base = { action: directoryAction(view, starts.length === 0), installation: installation(plugin) };
    if (form) {
      if (!plugin.home.forms?.some(actual => matchesReference(actual.action, view) && actual.view_id === form.view_id && actual.panel === form.panel)) continue;
      starts.push({ ...base, kind: "form", view_id: form.view_id, panel: form.panel });
    } else {
      if (!requireSynchronous(home.acceptsEmptyInput(view))) continue;
      starts.push({ ...base, kind: "invoke" });
    }
    used.push(view);
  }
  return starts;
}

function enableFor(entries: readonly HomePlugin[], read: ComposeRead, used: ActionView[], considered: Set<ActionView>): SurfaceHomeEnable | undefined {
  const candidates = entries.filter(plugin => plugin.home.enable);
  if (candidates.length !== 1) return undefined;
  const plugin = candidates[0]!, enable = plugin.home.enable!;
  const release = installation(plugin);
  if (enable.kind === "home_plugin_settings") {
    return release.scope === "home" ? { kind: enable.kind, installation: { ...release, scope: "home" } } : undefined;
  }
  if (release.scope !== "project") return undefined;
  const view = authorizedView(read.views.filter(view => matchesReference(enable.action, view) && view.provider.kind === "system"
    && view.action.scope === "project" && view.operation === "command"), considered);
  if (!view) return undefined;
  used.push(view);
  const base = { installation: { ...release, scope: "project" as const }, action: directoryAction(view, true) };
  return enable.kind === "project_membership" ? { ...base, kind: enable.kind, expected_revision: enable.expected_revision } : { ...base, kind: enable.kind };
}

interface CardPlan {
  owner: string;
  order: number;
  state: SurfaceGroup["state"];
  card: SurfacePluginCard;
}

function cardPlans(read: ComposeRead, home: SurfaceHomePorts, groups: ReadonlyMap<string, HomePlugin[]>, overviews: ReadonlyMap<string, OverviewAnswer>,
  reading: ReadonlySet<string>, considered: Set<ActionView>): CardPlan[] {
  const used: ActionView[] = [];
  const plans = [...groups].map(([owner, entries]): CardPlan => {
    const order = Math.min(...entries.map(plugin => plugin.home.order));
    const overview = overviews.get(owner);
    const open = openFor(entries);
    const card: SurfacePluginCard = open ? { open } : {};
    if (entries.every(plugin => plugin.state === "disabled" && !plugin.home.unavailable)) {
      const enable = enableFor(entries, read, used, considered);
      return { owner, order, state: "disabled", card: enable ? { enable } : entries.some(plugin => plugin.home.on_trial) ? { on_trial: true } : {} };
    }
    if (overview) {
      const start = startsFor(overview, read, home, considered, used);
      return { owner, order, state: "ok", card: { ...card, ...(overview.answer.revision === undefined ? {} : { revision: overview.answer.revision }), summary: overview.summary, ...(overview.note ? { note: overview.note } : {}), ...(start.length ? { start } : {}),
        ...(overview.answer.total === undefined ? {} : { rest: overview.answer.total - overview.answer.subjects.length }), ...(overview.lede ? { lede: overview.lede } : {}) } };
    }
    const undeclared = entries.some(plugin => plugin.state === "running" && !plugin.home.unavailable) && entries.every(plugin => !plugin.presentation?.overview);
    return { owner, order, state: undeclared ? "undeclared" : reading.has(owner) ? "reading" : "unreadable", card };
  });
  read.retain(used);
  return plans;
}

/**
 * A plugin's outline as its own group: the nodes the caller can read, in the owner's order, and as items the ones no other group shows. A child whose parent is not shown rises to
 * the top level, so nothing hangs under an object that is not there; an outline with nothing readable makes no group.
 */
function outlineGroup(owner: string, overview: OverviewAnswer | undefined, visible: readonly Projected[], displayed: Projected[]): SurfaceGroup[] {
  const outline = overview?.answer.outline, title = outline && tryOwnedTextRef(outline.title, overview.job.plugin.text_owner);
  if (!outline || !title) return [];
  const rows = new Map(visible.filter(row => row.inOutline && row.item.owner_plugin_id === owner).map(row => [subjectKey(row.item.subject), row]));
  let parentShown = false;
  const nodes = outline.nodes.flatMap(node => {
    const row = rows.get(subjectKey(node.subject));
    if (node.depth === 0) parentShown = Boolean(row);
    return row ? [{ row, node: { subject: node.subject, depth: node.depth === 1 && parentShown ? 1 as const : 0 as const, ...(node.progress ? { progress: node.progress } : {}) } }] : [];
  });
  if (!nodes.length) return [];
  // An object is on the surface once: a node already waiting above or among its plugin's objects stays there, and the outline names it.
  const placed = new Set(displayed), own = nodes.map(entry => entry.row).filter(row => !placed.has(row));
  displayed.push(...own);
  return [{ kind: "outline", owner_plugin_id: owner, ...groupState(nodes.map(entry => entry.row), false), title,
    items: own.map(row => row.item), outline: nodes.map(entry => entry.node) }];
}

export async function composeHome(read: ComposeRead, home: SurfaceHomePorts) {
  const attention = readAttention(read);
  const groups = groupInstallations(read.plugins);
  const considered = new Set<ActionView>();
  const { overviews, reading } = await readOverviews(read, home, groups, considered);
  const cards = cardPlans(read, home, groups, overviews, reading, considered);
  // The completion order of parallel overview reads must not order objects or revisions.
  const sources = [...groups.keys()].flatMap(owner => {
    const overview = overviews.get(owner);
    return overview ? [...overview.answer.subjects.map(subject => ({ subject, kind: "overview", plugin: overview.job.plugin } satisfies ObjectSource)),
      ...(overview.answer.outline?.nodes ?? []).map(node => ({ subject: node.subject, kind: "outline", plugin: overview.job.plugin } satisfies ObjectSource))] : [];
  });
  const objects = await composeObjects(read, [...attention.sources, ...sources]);
  const attentionRows = objects.visible.filter(row => row.attention);
  const above = new Set(attentionRows.flatMap(({ item }) => [subjectKey(item.subject), ...(item.merged ?? []).map(entry => subjectKey(entry.subject))]));
  const attended = new Set(objects.readable.filter(row => row.attention).map(row => row.item.owner_plugin_id));
  cards.sort((a, b) => Number(attended.has(b.owner)) - Number(attended.has(a.owner))
    || a.order - b.order || compareCodeUnits(a.owner, b.owner));
  const attentionGroup: SurfaceGroup = { kind: "attention", ...groupState(attentionRows, attention.unreadable || objects.unreadableAttention, objects.readingAttention),
    items: attentionRows.map(row => row.item), ...(objects.excluded ? { excluded: objects.excluded } : {}) };
  const displayed = [...attentionRows];
  const pluginGroups = cards.map(({ owner, state, card }): SurfaceGroup => {
    const rows = objects.visible.filter(row => !row.attention && row.inOverview && row.item.owner_plugin_id === owner);
    displayed.push(...rows);
    const count = objects.readable.filter(row => row.inOverview && row.item.owner_plugin_id === owner && above.has(subjectKey(row.item.subject))).length;
    return { kind: "plugin", owner_plugin_id: owner, ...(state === "ok" ? groupState(rows, objects.unreadableOwners.has(owner), objects.readingOwners.has(owner)) : { state }),
      items: rows.map(row => row.item), plugin_card: card, ...(count ? { hidden_above: { count, label: home.hiddenAboveLabel(count) } } : {}) };
  });
  const catalog = read.plugins.map(plugin => [plugin.plugin_id, plugin.scope, plugin.install_id, plugin.state, plugin.revision, plugin.home])
    .sort((a, b) => compareCodeUnits(JSON.stringify(a), JSON.stringify(b)));
  const cardAuthority = [...considered].sort((a, b) => compareCodeUnits(viewKey(a), viewKey(b))).map(viewRevision);
  const outlineGroups = cards.flatMap(({ owner }) => outlineGroup(owner, overviews.get(owner), objects.visible, displayed));
  return { groups: [attentionGroup, ...pluginGroups, ...outlineGroups], simpler: displayed.some(row => row.simpler), adjusted: displayed.some(row => row.adjusted),
    facts: { ...objects.facts, catalog, cardAuthority, operations: retainDisplayedOperations(read, displayed) } };
}
