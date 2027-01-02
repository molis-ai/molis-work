import type { BlueprintAdoptionPreviewResult, BlueprintApplyStep, BlueprintPreviewPart, UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { chip, editable, errorLine, esc, layer, layerHead, layerRow, miniWorkbench, opens, primary, say, secondary, sideCard, spoken, ticks, token, type Attributes, type Step, type Tick } from "./parts.js";
import { folderName, stateCard, type AskHost } from "./ask.js";
import { historyOf } from "./talk.js";
import { codeRootFile } from "@molis-ai/molis-work-contracts/services/materials";
import { statusOf, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { failureText, type Choices } from "./state.js";
import { skillName } from "../../setup-parts.js";

/** How far the person's yes has come: the scene part by part, then what they brought, then ready to go in. */
export interface Adopting {
  /** `stopped`: its project is made and the scene is not all there; `failed`: the scene is, and the materials are not. */
  state: "idle" | "scene" | "unconfirmed" | "stopped" | "materials" | "done" | "failed" | "undone";
  steps: ReadonlyMap<string, BlueprintApplyStep>;
  /** The person did not want to wait, and goes in as soon as what was started can go on by itself. */
  leaving?: true;
  /** What an undo left as it was. */
  stayed?: readonly UndoStep[];
}
export interface PlanHost extends AskHost {
  choices: Choices;
  preview(): BlueprintAdoptionPreviewResult | null;
  adopting(): Adopting;
  firstTask(): string;
  /** The plan opens a plugin that works in a code folder. */
  usesFolder(): boolean;
  /** A new space goes into the person's own one. */
  personal(): boolean;
  title(): string;
}

type Kind = BlueprintPreviewPart["proposal"]["kind"];
type Part<K extends Kind> = BlueprintPreviewPart & { proposal: Extract<BlueprintPreviewPart["proposal"], { kind: K }> };
const partsOf = <K extends Kind>(preview: BlueprintAdoptionPreviewResult, kind: K) => preview.parts.filter((part): part is Part<K> => part.proposal.kind === kind);
/** A part that can be carried out. One this computer has no plugin for, or whose owner will not take it, is said and left out. */
export const possible = (part: BlueprintPreviewPart) => part.decision !== "skip" && part.decision !== "needs_install";
export const chosenParts = (preview: BlueprintAdoptionPreviewResult, choices: Choices) => preview.parts.filter(part => possible(part) && !choices.left.has(part.part_id)).map(part => part.part_id);
const named = (host: AskHost, part: BlueprintPreviewPart, own: TextRef | OwnedTextRef | undefined) => host.words((part.title ?? own ?? { literal: part.part_id }) as Parameters<AskHost["words"]>[0]);
/** Its name, and for a Skill what it is set to: one a scene turns off is never said as if it came along. */
const setAs = (host: AskHost, part: BlueprintPreviewPart) => part.proposal.kind === "skill" ? skillName(named(host, part, part.proposal.name), part.proposal.state, say) : named(host, part, undefined);

/** The to-dos found in what the person brought. Each says where it came from; the ones they leave out are not kept anywhere. */
export const draftsOf = ({ selection }: AskHost) => (selection.journey!.drafts?.batches ?? []).flatMap(batch => batch.snapshot?.candidates ?? []).filter(one => !one.decision);
export const keptDrafts = (host: PlanHost) => draftsOf(host).filter(one => host.choices.drafts ? host.choices.drafts.has(one.candidate_id) : one.selected).map(one => one.candidate_id);

/** The person's own code folder, when a plugin on this computer works in one: the one they chose for the code, or one they brought that is plainly code. */
const codeFolder = ({ selection }: AskHost) => {
  const { code_folder } = selection.journey!, takers = selection.config.folder_takers ?? [], source = selection.source("custom");
  if (selection.existing() || !takers.length) return null;
  if (code_folder) return { takers, name: code_folder.split(/[\\/]/u).filter(Boolean).pop() ?? code_folder };
  return source?.selected && source.path && source.metadata?.files.some(file => codeRootFile(file.path)) ? { takers, name: folderName(selection, source) } : null;
};
/** The part of the plan that opens this plugin. */
export const partOpening = (host: PlanHost, plugin: string) => partsOf(host.preview()!, "plugin").find(part => part.proposal.plugin_uuid === plugin && possible(part));
/** Who takes the folder: whom the person said, or else a plugin the plan opens. One they took out of the plan takes nothing. */
export function folderTaker(host: PlanHost): string {
  const folder = codeFolder(host), stays = (plugin: string) => { const part = partOpening(host, plugin); return part && !host.choices.left.has(part.part_id); };
  if (!folder || !host.preview()) return "";
  const said = host.choices.take;
  if (said !== null) return !partOpening(host, said) || stays(said) ? said : "";
  return folder.takers.find(taker => stays(taker.plugin_id))?.plugin_id ?? "";
}
/** Where the code goes: the folder that is handed over and to whom, or the default one, with a press to choose another. */
function codeLine(host: PlanHost): string {
  const { code_folder, take_result } = host.selection.journey!, to = folderTaker(host);
  // What was planned for the folder did not come about: only what happened is said (`notTaken`).
  if (take_result?.not_taken === "not_default") return "";
  const folder = code_folder && !to && !host.usesFolder() ? null : codeFolder(host), taker = folder?.takers.find(one => one.plugin_id === to), pick = { "data-code-folder": true, title: say("workbench.arrange.press-to-change") };
  const handed = folder ? sentence(say("workbench.arrange.plan.folder", { folder: FIRST, plugin: SECOND }), token(folder.name, pick),
    token(taker ? say("workbench.arrange.plan.folder-to", { name: taker.name }) : say("workbench.arrange.plan.folder-none"), { "data-take-next": true, title: say("workbench.arrange.press-to-change") }))
    + (taker && host.personal() ? " " + esc(say("workbench.arrange.plan.folder-personal")) : "") : "";
  const usual = !taker && host.usesFolder() && host.adopting().state === "idle" ? sentence(say("workbench.arrange.plan.code-folder", { folder: FIRST }), token(say("workbench.arrange.talk.folder-pick"), pick)) : "";
  return [handed, usual].filter(Boolean).map(line => `<p>${line}</p>`).join("");
}

/** Who keeps the materials: the one the plan names, until the person presses it for the next. */
export const documentsKeeper = ({ selection: { config: { document_takers: all = [] } }, choices }: PlanHost) => all.find(one => one.plugin_id === choices.documents) ?? all[0];

function materialsLine(host: PlanHost): string {
  const { selection } = host, journey = selection.journey!, used = selection.picked();
  if (!used.length) return "";
  const drafts = draftsOf(host), kept = keptDrafts(host).length, issues = used.flatMap(source => source.issues ?? []);
  const press = (attributes: Attributes) => ({ title: say("workbench.arrange.press-to-change"), ...attributes });
  const documents = selection.config.document_takers ?? [], keeper = documentsKeeper(host);
  return `<p>${esc(say("workbench.arrange.plan.materials"))} ${drafts.length ? sentence(say("workbench.arrange.plan.found", { todos: FIRST }), token(kept ? say("workbench.arrange.plan.todos", { n: kept }) : say("workbench.arrange.plan.todos-none"), opens("ob-todos", "dialog")))
    : journey.drafts?.status === "pending" ? `<span class="ob-quiet">${esc(say("workbench.arrange.plan.looking"))}</span>` : ""}${
    documents.length > 1 && keeper ? " " + sentence(say("workbench.arrange.plan.kept-by", { plugin: FIRST }), token(keeper.name, press({ "data-documents-next": true }))) : ""}${
    issues.length ? ` ${sentence(say("workbench.arrange.plan.unread", { count: FIRST }), token(say("workbench.arrange.plan.unread-n", { n: issues.length }), opens("ob-unread", "dialog")))}` : ""}</p>`;
}
/** Puts drawn parts where a sentence of the word list has its slots, so each language keeps its own order. */
const FIRST = "\u00010\u0001", SECOND = "\u00011\u0001";
const sentence = (text: string, ...slots: string[]) => esc(text).replace(/\u0001(\d)\u0001/g, (_whole, at) => slots[Number(at)] ?? "");

/** What each account still to be connected is for. Everything else is set up without it. */
const accountLines = (host: PlanHost, preview: BlueprintAdoptionPreviewResult) => partsOf(preview, "connection").filter(part => part.decision === "needs_connection" || host.adopting().steps.get(part.part_id)?.state === "needs_connection")
  .map(part => say("workbench.arrange.plan.connection", { name: named(host, part, part.proposal.purpose) }));

function planText(host: PlanHost, preview: BlueprintAdoptionPreviewResult): string {
  const { choices, selection } = host, plugins = partsOf(preview, "plugin").filter(part => !part.proposal.put_away && possible(part) && !choices.left.has(part.part_id)), roles = partsOf(preview, "role").filter(part => possible(part) && !choices.left.has(part.part_id));
  const hasWhat = partsOf(preview, "plugin").some(part => possible(part) && !part.proposal.put_away)
    || partsOf(preview, "role").some(possible)
    || partsOf(preview, "content").some(possible);
  const absent = (reason: string) => preview.parts.filter(part => part.decision === "skip" && part.reason === reason), missing = [...preview.parts.filter(part => part.decision === "needs_install"), ...absent("not_installed")], accounts = accountLines(host, preview), others = preview.parts.filter(part => possible(part) && !choices.left.has(part.part_id) && ["setting", "skill", "content"].includes(part.proposal.kind));
  const gaps = selection.journey!.pick ? [] : selection.journey!.arrangement?.proposal?.gaps ?? [], list = (items: readonly string[]) => globalThis.format.list([...items]);
  // The person's own space has its name already, so only a new project is given one.
  const place = token(host.personal() ? say("workbench.arrange.plan.personal") : say("workbench.arrange.plan.new-project"), { "data-where": true, title: say("workbench.arrange.press-to-change") });
  const where = selection.existing() ? esc(say("workbench.arrange.plan.into", { name: selection.journey!.project_title ?? "" }))
    : host.personal() ? sentence(say("workbench.arrange.plan.goes", { where: FIRST }), place)
    : sentence(say("workbench.arrange.plan.called", { name: FIRST, where: SECOND }), editable("ob-title-word", host.title(), say("workbench.arrange.plan.name")), place);
  return `<div class="ob-plan"${host.adopting().state === "idle" ? "" : " inert"}><p>${where}</p><p>${plugins.length ? `${esc(say("workbench.arrange.plan.plugins", { n: plugins.length }))} ${plugins.map(part => chip({ label: named(host, part, part.proposal.name) })).join(" ")}` : esc(say("workbench.arrange.plan.no-plugins"))}${hasWhat ? ` ${
    token(say("workbench.arrange.plan.what"), opens("ob-what", "dialog"))}` : ""}</p>${roles.length ? `<p>${esc(say("workbench.arrange.plan.roles", { roles: list(roles.map(part => named(host, part, part.proposal.template.title))) }))}</p>` : ""}${
    others.length ? `<p>${esc(say("workbench.arrange.plan.others", { items: list(others.map(part => setAs(host, part))) }))}</p>` : ""}${materialsLine(host)}${codeLine(host)}${savedPick(host) ? leftBehind(preview) : `<p>${sentence(say("workbench.arrange.plan.first", { task: FIRST }), editable("ob-first-word", host.firstTask(), say("workbench.arrange.plan.first-name")))}</p>`}${
    accounts.length || missing.length || absent("owner_disabled").length || gaps.length ? `<p class="ob-quiet">${[...accounts,
      ...missing.map(part => say("workbench.arrange.plan.missing", { name: named(host, part, part.proposal.kind === "plugin" ? part.proposal.name : undefined) })), ...absent("owner_disabled").map(part => say("workbench.arrange.plan.switched-off", { name: named(host, part, part.proposal.kind === "plugin" ? part.proposal.name : undefined) })), ...gaps].map(esc).join("<br>")}</p>` : ""}</div>`;
}

/** What comes with this, each to be left out by itself. Content says what is in it in its owner's words: what has to be picked again, and what stays off until the person turns it on. */
function whatLayer(host: PlanHost, preview: BlueprintAdoptionPreviewResult): string {
  const row = (part: BlueprintPreviewPart, own: TextRef | undefined, note: string | undefined) => layerRow({ label: named(host, part, own), note, checked: !host.choices.left.has(part.part_id), attrs: { "data-part": part.part_id, id: "ob-part-" + part.part_id } });
  const words = (ref: TextRef | OwnedTextRef | undefined) => ref && host.words(ref as Parameters<AskHost["words"]>[0]);
  return layer("ob-what", say("workbench.arrange.plan.what-title"), layerHead(say("workbench.arrange.plan.what-title")) + [
    ...partsOf(preview, "plugin").filter(part => possible(part) && !part.proposal.put_away).map(part => row(part, part.proposal.name, words(part.summary))),
    ...partsOf(preview, "role").filter(possible).map(part => row(part, part.proposal.template.title, say("workbench.arrange.plan.role"))),
    ...partsOf(preview, "content").filter(possible).map(part => row(part, part.proposal.name, [words(part.proposal.kind_name), ...part.proposal.lines ?? []].filter(Boolean).join("\n"))),
  ].join(""));
}
function todosLayer(host: PlanHost): string {
  const kept = new Set(keptDrafts(host));
  return layer("ob-todos", say("workbench.arrange.plan.todos-title"), layerHead(say("workbench.arrange.plan.todos-title")) + draftsOf(host).map(one => layerRow({ label: one.title, note: one.evidence,
    checked: kept.has(one.candidate_id), attrs: { "data-draft": one.candidate_id, id: "ob-draft-" + one.candidate_id } })).join(""), "is-wide");
}
const unreadLayer = (host: PlanHost) => layer("ob-unread", say("workbench.arrange.plan.unread-title"), layerHead(say("workbench.arrange.plan.unread-title")) + host.selection.picked().flatMap(source => source.issues ?? []).map(issue => `<p class="ob-layer__text"><strong>${esc(issue.path)}</strong><small>${esc(issue.reason)}</small></p>`).join(""), "is-wide");

function ticksOf(host: PlanHost, preview: BlueprintAdoptionPreviewResult): Tick[] {
  const { state, steps } = host.adopting(), chosen = new Set(chosenParts(preview, host.choices)), words = { waiting: say("workbench.arrange.adopt.waiting"), running: say("workbench.arrange.adopt.running"), done: say("workbench.arrange.adopt.done"), failed: say("workbench.arrange.adopt.failed") };
  const groups: [string, readonly Kind[]][] = [[say("workbench.arrange.adopt.plugins"), ["plugin"]], [say("workbench.arrange.adopt.roles"), ["role"]], [say("workbench.arrange.adopt.others"), ["skill", "setting", "content"]], [say("workbench.arrange.adopt.accounts"), ["connection"]]];
  let running = state === "scene";
  const rows = groups.flatMap(([label, kinds]): Tick[] => {
    // An account that is not connected is nothing to carry out here: the plan says it can wait.
    const mine = preview.parts.filter(part => chosen.has(part.part_id) && kinds.includes(part.proposal.kind) && part.decision !== "needs_connection" && steps.get(part.part_id)?.state !== "needs_connection");
    if (!mine.length) return [];
    const states = mine.map(part => steps.get(part.part_id)?.state), over = state !== "scene" || states.every(one => one && one !== "not_started" && one !== "pending_verification");
    const now: Tick["state"] = over ? states.every(one => one === "applied") ? "done" : "failed" : running ? "running" : "waiting";
    if (!over) running = false;
    return [{ label, state: now, words: words[now] }];
  });
  if (host.selection.picked().length || state === "failed") {
    const now: Tick["state"] = state === "done" ? "done" : state === "failed" ? "failed" : state === "materials" ? "running" : "waiting";
    rows.push({ label: say("workbench.arrange.adopt.materials"), state: now, words: words[now] });
  }
  return rows;
}

/** The saved setup the plan is of: it brought no first task, so none is asked for, and what its content was set to work on stayed behind. */
const savedPick = ({ packs, selection }: AskHost) => packs().some(pack => pack.source.kind === "saved" && pack.source.setup_id === selection.journey!.pick?.scene_id);
const leftBehind = (preview: BlueprintAdoptionPreviewResult) => partsOf(preview, "content").some(possible) ? `<p class="ob-quiet">${esc(say("workbench.setups.left-behind"))}</p>` : "";
const nameOf = (host: PlanHost, part: BlueprintPreviewPart) => named(host, part, part.proposal.kind === "plugin" ? part.proposal.name : part.proposal.kind === "role" ? part.proposal.template.title : part.proposal.kind === "connection" ? part.proposal.purpose : undefined);
/** What did not come out, in the owner's words, and what can be done about it from here. An account still to be connected did not fail. */
function shortfalls(host: PlanHost, preview: BlueprintAdoptionPreviewResult): string[] {
  return preview.parts.flatMap(part => {
    const step = host.adopting().steps.get(part.part_id);
    if (!step || step.state === "applied" || step.state === "needs_connection" || !possible(part) || host.choices.left.has(part.part_id)) return [];
    return [say("workbench.arrange.adopt.part-failed", { name: nameOf(host, part) })];
  }).concat(notTaken(host));
}
/** The plugin that was to take the folder did not. Mostly the folder is the space's default one all the same, so it can be handed over from inside. */
function notTaken({ selection }: PlanHost): string[] {
  const { take_result, adoption } = selection.journey!, taker = selection.config.folder_takers?.find(one => one.plugin_id === adoption?.take?.plugin_id);
  if (take_result?.not_taken === "not_default") return [say("workbench.arrange.adopt.folder-not-default")];
  return take_result?.not_taken ? [say("workbench.arrange.adopt.not-taken", { name: taker?.name ?? say("workbench.arrange.adopt.plugins") })] : [];
}

export function planView(host: PlanHost): Step {
  const { page, selection } = host, journey = selection.journey!, preview = host.preview(), { state, leaving } = host.adopting(), before = state === "idle" ? historyOf(host) : "";
  const failure = page.error && !(state === "unconfirmed" && stepOf(page.error) === "check_result" && !statusOf(page.error)) ? errorLine(failureText(page.error)) : "";
  if (!preview && state !== "idle") {
    const stopped = journey.adoption?.blank ? "workbench.context-onboarding.saving-didn-t-finish-try-again" : "workbench.arrange.adopt.stopped";
    return { id: "plan", view: "adopting", left: spoken(esc(say(state === "failed" ? stopped : "workbench.arrange.adopt.setting")),
      state === "failed" ? journey.error ?? "" : say(leaving ? "workbench.arrange.adopt.leaving" : "workbench.arrange.adopt.leave"), failure),
      actions: state === "failed" ? primary(say("workbench.arrange.talk.again"), "adopt") : "" };
  }
  if (!preview) return { id: "plan", view: "plan-loading", back: !!page.error, left: before + spoken(esc(say(page.error ? "workbench.arrange.plan.failed" : "workbench.arrange.plan.preparing")), "", failure), actions: page.error ? primary(say("workbench.arrange.talk.again"), "plan-again") : "" };
  if (state === "undone") {
    const stayed = host.adopting().stayed ?? [], names = stayed.flatMap(step => { const part = preview.parts.find(one => one.part_id === step.part_id); return part ? [nameOf(host, part)] : []; });
    const unsettled = stayed.some(step => step.state !== "skipped");
    return { id: "plan", view: "undone", left: spoken(esc(names.length ? say("workbench.arrange.adopt.undone-except", { names: globalThis.format.list(names) }) : say("workbench.arrange.adopt.undone")), names.length ? say(unsettled ? "workbench.arrange.adopt.undone-again" : "workbench.arrange.adopt.undone-why") : "", failure),
      actions: (unsettled ? secondary(say("workbench.arrange.talk.again"), "undo-tidy") : "") + primary(say("workbench.arrange.adopt.back"), "land") };
  }
  const tidy = page.tidy, short = state === "done" ? shortfalls(host, preview) : [], busy = state === "scene" || state === "materials";
  const interrupted = state === "stopped" || state === "unconfirmed";
  const heading = state === "idle" ? say(tidy ? "workbench.arrange.plan.tidy" : "workbench.arrange.plan.here") : state === "failed" ? say("workbench.arrange.adopt.stopped") : interrupted ? say("workbench.arrange.adopt.part-way") : busy ? say(tidy ? "workbench.arrange.adopt.changing" : "workbench.arrange.adopt.setting")
    : tidy ? say(short.length ? "workbench.arrange.adopt.tidied-mostly" : "workbench.arrange.adopt.tidied") : say(short.length ? "workbench.arrange.adopt.mostly" : "workbench.arrange.adopt.ready-plain");
  const sub = state === "idle" ? say(tidy ? "workbench.arrange.plan.tidy-sub" : "workbench.arrange.plan.press") : state === "failed" ? journey.error ?? "" : state === "unconfirmed" ? say("workbench.arrange.adopt.unconfirmed") : state === "stopped" ? say("workbench.arrange.adopt.part-way-sub") : busy ? say(leaving ? "workbench.arrange.adopt.leaving" : "workbench.arrange.adopt.leave")
    : tidy ? say("workbench.arrange.adopt.tidied-sub") : !short.length && host.firstTask().trim() ? say("workbench.arrange.adopt.ready") : "";
  const progress = state === "idle" || state === "unconfirmed" ? null : ticksOf(host, preview);
  const body = (tidy ? tidyText(host, preview) : planText(host, preview)) + (progress ? ticks(progress) : "") + (short.length ? `<p class="ob-quiet">${short.map(esc).join("<br>")}</p>` : "") + failure
    + (state === "idle" ? whatLayer(host, preview) + (draftsOf(host).length ? todosLayer(host) : "") + (selection.picked().some(source => source.issues?.length) ? unreadLayer(host) : "") : "");
  const names = partsOf(preview, "plugin").filter(part => possible(part) && !part.proposal.put_away && !host.choices.left.has(part.part_id)).map(part => named(host, part, part.proposal.name)), roles = partsOf(preview, "role").filter(part => possible(part) && !host.choices.left.has(part.part_id)).map(part => named(host, part, part.proposal.template.title));
  const lit = !progress ? undefined : progress.filter(tick => tick.state === "done").length + (state === "done" ? 4 : 0);
  const actions = state === "done" ? (tidy ? secondary(say("workbench.arrange.adopt.undo"), "undo-tidy") : "") + primary(say(tidy ? "workbench.arrange.adopt.back" : short.length ? "workbench.arrange.adopt.enter-anyway" : "workbench.arrange.adopt.enter"), "land")
    : state === "failed" || interrupted ? primary(say("workbench.arrange.talk.again"), "adopt") : primary(say(tidy ? "workbench.arrange.plan.tidy-go" : "workbench.arrange.plan.go"), "adopt", { disabled: busy || !chosenParts(preview, host.choices).length && !selection.picked().length });
  return { id: "plan", view: state === "idle" ? "plan" : "adopting", back: state === "idle", deco: !tidy, left: before + spoken(esc(heading), sub, body),
    right: tidy ? beforeAndAfter(host, preview) : miniWorkbench({ tabs: names, title: host.personal() ? say("workbench.arrange.plan.personal") : host.title(), roles, input: host.firstTask(), ...(lit === undefined ? {} : { lit }), ready: state === "done" && !short.length }), actions };
}

/* ───────── Tidying a project the person has: what is added, what is put away, what stays ───────── */
function tidyText(host: PlanHost, preview: BlueprintAdoptionPreviewResult): string {
  const { choices } = host, list = (items: readonly string[]) => globalThis.format.list([...items]), space = host.space();
  const away = partsOf(preview, "plugin").filter(part => part.proposal.put_away && possible(part)), added = preview.parts.filter(part => possible(part) && part.proposal.kind !== "connection" && !(part.proposal.kind === "plugin" && part.proposal.put_away));
  const gone = new Set(away.map(part => part.proposal.plugin_uuid)), stay = [...(space?.plugins ?? []).filter(plugin => !gone.has(plugin.plugin_uuid)).map(plugin => plugin.name), ...(space?.roles ?? [])];
  const name = (part: BlueprintPreviewPart) => part.proposal.kind === "plugin" ? named(host, part, part.proposal.name) : part.proposal.kind === "role" ? named(host, part, part.proposal.template.title) : setAs(host, part);
  const change = (part: BlueprintPreviewPart, off: string) => token(choices.left.has(part.part_id) ? off : name(part), { "data-part": part.part_id, id: "ob-part-" + part.part_id, title: say("workbench.arrange.press-to-change") });
  const gaps = [...accountLines(host, preview), ...host.selection.journey!.arrangement?.proposal?.gaps ?? []];
  return `<div class="ob-plan"${host.adopting().state === "idle" ? "" : " inert"}>${added.length ? `<p><b>${esc(say("workbench.arrange.tidy.add"))}</b> ${added.map(part => change(part, say("workbench.arrange.tidy.not-adding", { name: name(part) }))).join(" · ")}</p>` : ""}${
    away.length ? `<p><b>${esc(say("workbench.arrange.tidy.away"))}</b> ${away.map(part => change(part, say("workbench.arrange.tidy.keep", { name: name(part) }))).join(" · ")}</p>` : ""}${
    stay.length ? `<p><b>${esc(say("workbench.arrange.tidy.stay"))}</b> ${esc(list(stay))}</p>` : ""}${gaps.length ? `<p class="ob-quiet">${gaps.map(esc).join("<br>")}</p>` : ""}</div>`;
}

function beforeAndAfter(host: PlanHost, preview: BlueprintAdoptionPreviewResult): string {
  const space = host.space();
  if (!space) return host.adopting().state === "idle" ? stateCard(host) : "";
  const { left } = host.choices, open = space.plugins, parts = partsOf(preview, "plugin").filter(part => possible(part) && !left.has(part.part_id));
  const gone = new Set(parts.filter(part => part.proposal.put_away).map(part => part.proposal.plugin_uuid)), have = new Set(open.map(plugin => plugin.plugin_uuid));
  const added = [...parts.filter(part => !part.proposal.put_away && !have.has(part.proposal.plugin_uuid)).map(part => named(host, part, part.proposal.name)), ...partsOf(preview, "role").filter(part => possible(part) && !left.has(part.part_id)).map(part => named(host, part, part.proposal.template.title))];
  const row = (heading: string, chips: string) => `<section><h3>${esc(heading)}</h3><div class="ob-brought">${chips}</div></section>`;
  return sideCard(say("workbench.arrange.tidy.compare"), `<div class="ob-compare">${row(say("workbench.arrange.tidy.before"), open.map(plugin => chip({ label: plugin.name })).join(""))}${
    row(say("workbench.arrange.tidy.after"), open.map(plugin => chip({ label: plugin.name, cls: gone.has(plugin.plugin_uuid) ? "is-gone" : "" })).join("") + added.map(label => chip({ label, icon: "plus", cls: "is-new" })).join(""))}</div>`);
}

