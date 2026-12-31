import { toggleMatterFolder } from "../matter-folders.js";
import { createDetailReader, readPosition, keepPosition } from "./details.js";
import { answersDecision, keepNote, shareNote } from "../decision-note.js";
import { format, icon, numberArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { MainlineResult, WorkLineEvent, WorkPath, WorkPathNow } from "@molis-ai/molis-work-contracts/services/mainline";
import {
  renderAwayFoot, renderAwayGroups, renderMatterCheck, renderMatterList, renderMatterEdit, renderMattersEmpty, renderMattersFailed, renderMattersHead, renderMattersLoading,
  renderMenuPath, renderPath, renderPathRail, renderPathStrip,
} from "../../matters-parts.js";
import { MATTER_CONTENT_STYLES } from "../../styles/matter-contents.js";
import { createMatterContents } from "./related.js";
import { MATTERS_STYLES } from "../../styles/matters.js";
import type { MainlineContentEntryView } from "../mainline-ui.js";
import type { Relation } from "@molis-ai/molis-work-contracts/services/relations";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { addNotificationStyles } from "../notifications/entry.js";
import { nextMorning, openChoices } from "../notifications/later.js";
import { fly, type Marks, marksOf, still } from "./fly.js";
import { arrangedWords, bindDragging, draftFor, editMatter, finishMatter, itemForm, newList, syncDraft, type ListPorts, type ListState, moveByKey, nameMatterForObject, openArrange, openGroupMenu, openMatterMenu, rememberDraft, tail } from "./list.js";
import {
  asSaid, buildPathView, isMatter, itemName, listGroups, pairing, matterInside, matterProgress, matterThings, placeOf, readPath, renderDayAsk, subjectId, titleOf,
  type Just, type SettledStep,
} from "./model.js";
import type { MattersHost } from "./ports.js";
import { createAway, isAway } from "./away.js";
import { createAwayScene, type AwayScene } from "./away-scene.js";
import { createMatterCheck } from "./check.js";
import { createLinkCards } from "./link-card.js";
import { createLinkScene, type LinkScene } from "./link-scene.js";
import { asksPerson, asleepWords, boardWait, createRelationReader, isAcross, type Linked, linkedNow, matterKin, namesIn, otherOf, type Passed, sceneView, stoppedFor, wantsOf } from "./relations.js";
import { hrefFor } from "../../arrival/project-line.js";
import { sentences } from "../../matters-words.js";

/** How long what was just answered stands there with what it set going, and how long the next one takes no press: a second Enter was meant for the first. */
const SETTLES_MS = 1500, CALM_MS = 450;

function addStyles(): void {
  addNotificationStyles();
  if (document.querySelector("style[data-matters-styles]")) return;
  const style = document.createElement("style");
  style.dataset.mattersStyles = ""; style.textContent = MATTERS_STYLES + MATTER_CONTENT_STYLES; document.head.append(style);
}

/** The line stands beside another page: what the column shows. */
interface Beside { side: "line" | "directory" }

/** The platform's own places that open beside a page, not in it. */
const STANDS_BESIDE: ReadonlySet<string> = new Set(["assistant", "discussion"]);

const focusKey = (node: HTMLElement) => {
  const key = [...node.attributes].find(one => one.name.startsWith("data-mt-") && one.name !== "data-mt-text");
  return key ? `[${key.name}="${CSS.escape(key.value)}"]` : "";
};
/** What says how two matters bear on each other is drawn at both of them, and shown at one. */
const focusOn = (root: ParentNode, selector: string) => { const all = [...root.querySelectorAll<HTMLElement>(selector)]; (all.find(one => one.checkVisibility()) ?? all[0])?.focus({ preventScroll: true }); };

interface MattersState {
  list: ListState;
  readonly things: Map<string, readonly MainlineContentEntryView[]>;
  readonly begun: Set<string>;
  readonly settled: SettledStep[];
  face: "line" | "all";
  open: string;
  starting: string;
  later: string;
  expanded: string;
  readonly failed: Set<string>;
  listTop: number;
  earlierOpen: boolean;
  restingOpen: boolean;
  page: HTMLElement | null;
  menu: HTMLElement | null;
  menuDrawn: string;
  readonly menuOrder: Map<string, number>;
  preview: WorkPathNow | undefined;
  just: Just | undefined;
  calm: number;
  calmTimer: number;
  beat: number;
  stood: WorkPathNow | undefined;
  answered: string;
  drawn: string;
  shown: boolean;
  beside: Beside | null;
  rail: HTMLElement | null;
  strip: HTMLElement | null;
  forgetting: string;
  /** The relation the person asked for, and whether its two matters are to come to the front once the page shows them; the one just put away, until they go on. */
  wanted: string;
  opens: boolean;
  passed: Passed | undefined;
  /** What the person just said of a conversation, by its line event, until the line that is read says it too: finished or left open again, it moves at once. */
  readonly said: Map<string, boolean>;
}

interface MattersControls {
  readonly host: MattersHost;
  readonly state: MattersState;
  path(): WorkPath;
  draw(focus?: string): void;
  park(): void;
  holdCalm(ms: number): void;
  ports(): ListPorts;
  goTo(step: WorkPathNow, move?: boolean): void;
  leave(): void;
  wide(): void;
  keep(): void;
  drawBeside(): void;
  load(id: string): Promise<void>;
  reloadDetails(): void;
  closeRelated(): void;
  openThing(id: string, entry: MainlineContentEntryView): void;
  unfold(key: string, id: string, choose?: boolean): Promise<void>;
  showItem(id: string, face: "all" | "line", pinContents?: boolean): void;
  chooseDay(node: HTMLElement, date: string): Promise<void>;
  finish(step: WorkPathNow, completed?: boolean): Promise<void>;
  /** One of the person's conversations stays with what they go on with, or is finished. */
  leaveOpen(event: WorkLineEvent, open: boolean): Promise<void>;
  note(name: string): Promise<string>;
  change(to: string, body: Record<string, unknown>, focus?: string): Promise<boolean>;
  /** The matters of other projects, in the personal space. */
  readonly away: ReturnType<typeof createAway>;
  chooseProjects(): void;
  /** Both matters of a relation come to the front of the page. */
  link(id: string): void;
  /** Takes back what was settled about two matters. */
  unlink(id: string): void;
  readRelations(): void;
  /** Has an assistant read and compare the matters, or stops it. */
  check(what: string): void;
}

/** While the rail follows an open page, browsing a different step only changes the menu. */
function showStep(state: MattersState, step: WorkPathNow) {
  if (state.menu && state.beside) state.preview = step;
  else state.stood = step;
}

function handleMatterPress(ctrl: MattersControls, event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>("button,a,input") : null;
  // The two at the front answer for themselves.
  if (!target || target.closest(".mt-links")) return;
  const { host, state, path, draw, park, holdCalm, ports, goTo, leave, wide, keep, drawBeside, load, openThing, unfold, showItem, chooseDay, finish, change } = ctrl;
  const { list, things, settled } = state;
  const menu = state.menu?.contains(target) ? state.menu : null, surface = menu ?? state.page;
  if (Date.now() < state.calm && target.closest('[data-stop="now"]')) { event.preventDefault(); event.stopImmediatePropagation(); return; }
  const read = path(), at = (key: string | undefined) => read.now.find(step => step.key === key), data = target.dataset;
  // One of another project stands first here and nowhere else: its project is not told.
  const lookAt = (step: WorkPathNow) => { state.stood = step; draw(); holdCalm(250); surface?.querySelector<HTMLElement>(".mt-title")?.focus({ preventScroll: true }); };
  const chooseFirst = (step: Omit<WorkPathNow, "reason">) => void change("/api/mainline/first", { subject: step.subject }).then(done => {
    if (!done) return;
    state.stood = { ...step, reason: { code: "chosen" } }; draw(); holdCalm(250); surface?.querySelector<HTMLElement>(".mt-title")?.focus({ preventScroll: true });
    if (!state.menu && state.beside) goTo(state.stood);
  });
  const question = target.closest("[data-task-decision]");
  if (question) {
    if (!menu && state.face === "all") return;
    if (answersDecision(target, question)) {
      if (!state.preview) state.stood = read.now[0];
      state.answered = read.now[0]?.key ?? "";
    }
    return;
  }
  if (data.mtLinkUndo || data.mtUnlink) { ctrl.unlink((data.mtLinkUndo ?? data.mtUnlink)!); return; }
  // Whatever else is pressed, what was put away a moment ago has been seen.
  state.passed = undefined;
  if (data.mtLink) { ctrl.link(data.mtLink); return; }
  if ("mtRelRetry" in data) { ctrl.readRelations(); return; }
  if ("mtCheck" in data) { ctrl.check(data.do!); return; }
  if (data.mtOther) { showItem(data.mtOther, "all"); return; }
  if ("mtRecords" in data) { document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { cancelable: true, detail: { href: "/settings/work-records" } })); return; }
  // Other projects own their upcoming steps, including the decision to resume one.
  const aheadKey = data.mtAhead ?? data.mtRevisit ?? data.mtResume;
  const ahead = aheadKey && read.ahead.find(one => one.key === aheadKey);
  if (aheadKey && ctrl.away.go(aheadKey)) return;
  // Reading another step in the menu is local. Only the page's explicit "do first" changes priority.
  if (data.mtCarry || data.mtOver) {
    const step = read.resting.find(one => one.key === (data.mtCarry ?? data.mtOver)), place = step && placeOf(step);
    if (step?.event && data.mtOver) void ctrl.leaveOpen(step.event, false);
    else if (place) host.openPlace(place);
    return;
  }
  if (data.mtBackOpen) { const event = read.done.find(one => one.id === data.mtBackOpen); if (event) void ctrl.leaveOpen(event, true); return; }
  if (menu && (data.mtPreview || data.mtStart || data.mtAhead)) {
    if (state.just) return;
    state.menuOrder.clear();
    menu.querySelectorAll<HTMLElement>(".mt-line > [data-mt-key]").forEach((row, i) => state.menuOrder.set(row.dataset.mtKey!, i));
    state.preview = undefined;
    state.later = "";
    if (data.mtPreview) {
      const step = at(data.mtPreview);
      if (!step) return;
      state.starting = state.expanded = "";
      showStep(state, step);
      draw('[data-stop="now"] .mt-title'); holdCalm(250);
      if (isMatter(step)) void load(step.subject.id);
      return;
    }
    if (data.mtStart) { showItem(data.mtStart, "line"); return; }
    if (ahead) {
      state.starting = ""; state.later = ahead.key; state.expanded = ahead.item_id ?? "";
      draw('[data-stop="now"] .mt-title');
      if (ahead.item_id) void load(ahead.item_id);
    }
    return;
  }
  if (data.mtFace) {
    ctrl.closeRelated();
    if (state.face === "all") state.listTop = state.page?.querySelector(".mt-scroll")?.scrollTop ?? 0;
    state.face = data.mtFace as typeof state.face;
    draw(`[data-mt-face="${state.face}"]`);
    if (state.face === "line") park();
    else state.page?.querySelector(".mt-scroll")?.scrollTo(0, state.listTop);
    ctrl.reloadDetails();
  }
  else if ("mtJot" in data) {
    const empty = state.page?.querySelector<HTMLInputElement>('[data-mt-name="item"] input');
    if (empty) empty.focus();
    else { list.jotting = list.jotting ? undefined : { text: "" }; draw(list.jotting ? '[data-mt-name="jot"] input' : "[data-mt-jot]"); }
  }
  else if ("mtCancelJot" in data) { list.jotting = undefined; draw("[data-mt-jot]"); }
  else if ("mtArrange" in data) openArrange(ports(), target);
  else if (data.mtOff) { const step = at(data.mtOff); if (step) host.line.putOff(step, target, menu ?? document.body); }
  else if ("mtAway" in data) ctrl.chooseProjects();
  else if (data.mtGo && ctrl.away.go(data.mtGo)) { /* it opens in its own project */ }
  else if (data.mtGo || data.mtBack) { const step = at(data.mtGo || data.mtBack); if (step) goTo(step); }
  else if (data.mtFinish) { const step = at(data.mtFinish); if (step) void finish(step); }
  else if (data.mtPass) { const step = at(data.mtPass); if (step && isAway(step)) { ctrl.away.pass(step); state.stood = undefined; lookAt(path().now[0]!); } else if (step) { if (isMatter(step)) host.line.passOver(step, nextMorning().toISOString()); else host.line.passOver(step); state.stood = undefined; } }
  else if (data.mtUndo) { const one = state.just?.step.key === data.mtUndo ? state.just : settled.find(row => row.key === data.mtUndo); one?.undo?.(); }
  else if (data.mtFirst) { const step = at(data.mtFirst); state.later = state.starting = ""; if (step && isAway(step)) lookAt(step); else if (step) chooseFirst(step); }
  else if (ahead) {
    const step = ahead;
    // A refresh must never turn a displayed “view” action into a resume, or the reverse.
    if (!data.mtAhead && Boolean(data.mtResume) !== (step.way.code === "put_off")) return;
    if (step.way.code === "put_off") {
      state.later = ""; state.stood = { ...step, reason: { code: "chosen" } }; host.line.takeBack(step.subject.id);
    } else if (data.mtAhead && step.item_id) void unfold("ahead:" + step.key, step.item_id, true);
    else { const place = placeOf(step); if (place) host.openPlace(place); }
  }
  else if (data.mtStart) showItem(data.mtStart, "line", !menu);
  else if (data.mtDetails) {
    state.expanded = state.expanded === data.mtDetails ? "" : data.mtDetails;
    if (state.expanded) void load(state.expanded);
    draw();
  }
  else if (data.mtReload) void load(data.mtReload);
  else if (data.mtProgress && data.mtOf) {
    const row = matterProgress(host.view.read(), host.line.read().events, data.mtOf).find(one => one.id === data.mtProgress);
    if (row?.open) host.openPlace(row.open);
  }
  else if ("mtDay" in data) void chooseDay(target, data.mtDay!);
  else if ("mtEarlier" in data) { state.earlierOpen = true; draw(); }
  else if ("mtRestingMore" in data) { state.restingOpen = true; draw(); }
  else if (data.mtThing) {
    const entry = matterThings(host.view.read(), things, data.mtOf!)?.find(one => subjectId(one.subject) === data.mtThing);
    if (entry?.state === "ok" && entry.subject.kind === "workspace_folder") {
      toggleMatterFolder(target, target.closest<HTMLElement>(".mt-thing")!, entry.subject.id,
        { icon, t, read: host.call, open: (subject, title) => host.openPlace({ kind: "item", surface: "materials", id: subject.id, title }) });
    } else if (entry?.state === "ok") openThing(data.mtOf!, entry);
  }
  else if (data.mtOut) {
    const id = data.mtOf!, entry = things.get(id)?.find(one => subjectId(one.subject) === data.mtOut), to = { subject: entry?.subject, target: { kind: "work_item", id } };
    if (entry) void change("/api/mainline/holds/release", to).then(done => {
      if (done) host.undoable(t.text("workbench.mainline.taken-out-toast"), () => void change("/api/mainline/holds/bind", to));
    });
  }
  else if (data.mtPut) host.putIn(data.mtPut, matterThings(host.view.read(), things, data.mtPut));
  else if (data.mtAsk) editMatter(ports(), { id: data.mtAsk, type: "ask" });
  else if (data.mtCancelEdit) {
    const key = target.closest<HTMLFormElement>("[data-mt-name]")?.dataset.mtName;
    if (key) list.edits.delete(key);
    draw(menu || state.face === "line" ? '[data-stop="now"] .mt-title' : tail(data.mtCancelEdit));
  }
  else if (data.mtOpen) void unfold(data.mtOpen, data.mtOpen);
  else if (data.mtDone) finishMatter(ports(), data.mtDone);
  else if (data.mtMenu) openMatterMenu(ports(), target, data.mtMenu);
  else if (data.mtGroupMenu) openGroupMenu(ports(), target, data.mtGroupMenu);
  else if (data.mtSelect && list.selected) { if (list.selected.has(data.mtSelect)) list.selected.delete(data.mtSelect); else list.selected.add(data.mtSelect); draw(`[data-mt-select="${CSS.escape(data.mtSelect)}"]`); }
  else if (data.mtSend && list.selected) { const ids = [...list.selected]; delete list.selected; void (async () => { for (const id of ids) if (!await change("/api/mainline/items/move", { item_id: id, group_id: data.mtSend, index: Number.MAX_SAFE_INTEGER })) break; })(); }
  else if ("mtSelectEnd" in data) { delete list.selected; draw("[data-mt-arrange]"); }
  else if ("mtEndedOpen" in data) { list.doneOpen = !list.doneOpen; draw("[data-mt-ended-open]"); }
  else if (data.mtRestore) void change("/api/mainline/items/complete", { item_id: data.mtRestore, completed: false });
  else if ("mtRetry" in data) {
    if (!host.view.read().mainline.revision) void host.view.refresh();
    if (host.line.read().state === "error") document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
  }
  else if (data.mtSide && state.beside) { state.beside.side = data.mtSide as "line" | "directory"; keep(); drawBeside(); }
  else if ("mtWide" in data) wide();
  else if ("mtLeave" in data) leave();
}

async function handleMatterSubmit(ctrl: MattersControls, event: SubmitEvent): Promise<void> {
  const form = (event.target as Element).closest<HTMLFormElement>("[data-mt-name]");
  if (!form) return;
  event.preventDefault();
  const key = form.dataset.mtName!, input = form.querySelector("input")!, name = input.value.trim();
  if (!name) return;
  const { list } = ctrl.state, [what, id] = key.split(/:(.*)/su);
  const field = `[data-mt-name="${CSS.escape(key)}"] input`;
  if (what === "group") {
    list.editing = ""; list.adding = false;
    input.blur();
    const saved = await ctrl.change("/api/mainline/groups/edit", id ? { op: "rename", group_id: id, name } : { op: "add", name });
    if (!saved && list === ctrl.state.list) {
      if (id) list.editing = id; else list.adding = true;
      ctrl.draw(field);
      const again = ctrl.state.page?.querySelector<HTMLInputElement>(field);
      if (again) again.value = name;
    }
    return;
  }
  if (what === "item" && !list.jotting) list.jotting = {};
  const draft = draftFor(list, key);
  if (!draft || draft.saving) return;
  draft.text = input.value; draft.saving = true;
  syncDraft(form, draft); input.blur();
  let created: string | undefined, saved = false;
  try {
    if (!id) { created = await ctrl.note(name); saved = true; }
    else if (what === "ask") saved = await ctrl.host.ask(name, id);
    else saved = await ctrl.change("/api/mainline/items/rename", { item_id: id, name });
  } catch (error) { ctrl.host.toast(error, true); }
  if (draftFor(list, key) !== draft) return;
  draft.saving = false;
  if (saved) {
    if (id) list.edits.delete(key); else list.jotting = undefined;
    if (what === "ask" && list === ctrl.state.list) {
      if (id === ctrl.state.starting) ctrl.state.starting = "";
      if (id === ctrl.state.expanded) ctrl.state.expanded = "";
    }
  }
  if (list !== ctrl.state.list) {
    if (id) ctrl.draw(saved ? undefined : field);
    return;
  }
  if (created) ctrl.showItem(created, ctrl.state.face);
  else ctrl.draw(!saved ? field : what === "rename" && id ? tail(id) : undefined);
}

function handleMatterKeys(ctrl: MattersControls, event: KeyboardEvent): void {
  const { state } = ctrl, row = (event.target as Element).closest<HTMLElement>("[data-mt-item]");
  const list = state.list;
  if (event.altKey && row && event.currentTarget === state.page && state.face === "all" && list.by === "group" && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
    event.preventDefault(); moveByKey(ctrl.ports(), row.dataset.mtItem!, event.key === "ArrowDown");
  } else if (event.key === "Escape" && !event.isComposing) {
    const target = event.target as Element;
    const key = target.closest<HTMLFormElement>("[data-mt-name]")?.dataset.mtName;
    const day = target.closest(".mt-day")?.querySelector<HTMLElement>("[data-mt-of]")?.dataset.mtOf;
    if (day) list.edits.delete("date:" + day);
    else if (key === "jot" || key === "item") list.jotting = undefined;
    else if (key && list.edits.has(key)) list.edits.delete(key);
    else if (event.currentTarget === state.menu) return;
    else if (list.adding || list.editing) { list.adding = false; list.editing = ""; }
    else if (list.selected) delete list.selected;
    else return;
    event.preventDefault(); event.stopPropagation();
    (document.activeElement as HTMLElement | null)?.blur(); ctrl.draw();
  }
}

function detailFor(host: MattersHost, state: MattersState, id: string, hasStep: boolean, foldable: boolean, kin: string): string {
  const view = host.view.read(), form = itemForm(state.list, id);
  if (form) return form.type === "date" ? renderDayAsk(view, form, id) : renderMatterEdit(form.type, id, form.text ?? itemName(view, id));
  return matterInside(view, state.things, host.pluginTitle, id, host.line.read().events, {
    ...(foldable ? { expanded: state.expanded === id } : {}), failed: state.failed.has(id), hasStep, kin,
  });
}

function parkLine(box: HTMLElement | null, inset: number): void {
  const stage = box?.querySelector<HTMLElement>('[data-stop="now"],[data-stop="just"],[data-stop="clear"]');
  if (box && stage) box.scrollTop = Math.max(0, stage.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - inset);
}

const kinOf = (relations: ReturnType<typeof createRelationReader>, id: string): string => { const { found, failed } = relations.read(); return matterKin(found, failed, id); };

/** What the person can answer about two matters. A refusal is said, and what stands now is read again either way. */
function relationAnswers(host: MattersHost, state: MattersState, relations: ReturnType<typeof createRelationReader>, path: () => WorkPath, draw: () => void) {
  /** `once`: with the answer, before what stands now is read. */
  const send = async (how: "decide" | "undo", body: Record<string, unknown>, once?: (refused?: unknown) => void) => {
    let taken = true;
    try { await host.call(`/api/mainline/relations/${how}`, body); once?.(); } catch (error) { host.toast(error, true); taken = false; once?.(error); }
    await Promise.all([host.view.refresh(), relations.fresh()]); draw();
    return taken;
  };
  let undoing: symbol | undefined;
  const undo = async (relation_id: string) => {
    if (undoing) return false;
    const mine = undoing = Symbol(relation_id);
    try {
      return await send("undo", { relation_id }, refused => {
        // Not taken, it can be tried again at once where it says so; unless nothing is settled any more, taken back somewhere else.
        const over = refused === undefined || (refused as { code?: unknown }).code === "mainline.relation_changed";
        if (over && state.passed?.relation.relation_id === relation_id) state.passed = undefined;
        if (refused !== undefined) undoing = undefined;
      });
    } finally { if (undoing === mine) undoing = undefined; }
  };
  const goOn = async (work: string, words: string) => { try { await host.goOn(work, words); return true; } catch (error) { host.toast(error, true); return false; } };
  /** Whoever stopped for it goes on now, wherever the person said so. When it cannot, the question is asked again. */
  const letGo = async (relation: Relation) => {
    const work = stoppedFor(relation);
    if (work === undefined || await goOn(work, t.text("workbench.matters.card-go-on-words"))) return true;
    await undo(relation.relation_id);
    return false;
  };
  return {
    undo,
    unset: ({ relation }: Linked) => undo(relation.relation_id),
    async order(linked: Linked, first: string) {
      const { relation_id } = linked.relation, then = otherOf(linked, first);
      if (!await send("decide", { relation_id, choice: "first", first })) return false;
      if (wantsOf(linked.relation)?.item_id === first && !await letGo(linked.relation)) return false;
      // What they had passed over in the later one until something changes would hide that its turn has come.
      for (const step of path().ahead) if (step.item_id === then && step.way.code === "put_off" && step.way.at === null) host.line.takeBack(step.subject.id);
      return true;
    },
    async pass({ relation }: Linked) {
      // It goes at once, and its two rows say that it did until the person goes on.
      state.passed = { relation };
      if (await send("decide", { relation_id: relation.relation_id, choice: "dismiss" }) && await letGo(relation)) return true;
      state.passed = undefined; draw();
      return false;
    },
    /** What the other one has is in this matter as well, once it is taken. */
    async join({ relation }: Linked, on: string) {
      if (!await send("decide", { relation_id: relation.relation_id, choice: "join", into: on })) return false;
      state.passed = { relation, joined: on }; draw();
      return true;
    },
    goOn,
    thing({ relation: { a, b, reason, read, habit } }: Linked, on: string) {
      const project = [a, b].find(one => one.item_id === on)?.project, part = read?.parts.find(one => one.item_id === on);
      // What is done about one of another project is done there.
      if (project) { location.assign(hrefFor(project.project_id, part?.open ? { ...part.open, title: part.subject.title } : null)); return; }
      const subject = reason.subject ?? habit?.things[1].subject ?? read?.parts.find(part => part.item_id === on)?.subject; if (subject) void host.openObject({ kind: subject.kind, id: subject.id }, true);
    },
  };
}

function restoreDrafts(root: HTMLElement, list: ListState): void {
  for (const form of root.querySelectorAll<HTMLFormElement>("[data-mt-name]")) {
    const draft = draftFor(list, form.dataset.mtName!);
    if (draft) {
      syncDraft(form, draft);
      if (draft.selection) form.querySelector("input")?.setSelectionRange(...draft.selection);
    }
  }
  window.molisEnhanceDateInputs?.(root);
}

/** Both places take the very same line, including its owner's questions. Only their frame, scrolling and focus differ. */
function paintMatters(
  host: MattersHost,
  state: MattersState,
  path: () => WorkPath,
  pathView: (read: WorkPath) => ReturnType<typeof buildPathView>,
  holds: (root: HTMLElement) => boolean,
  scroller: () => HTMLElement | null,
  park: () => void,
  relations: ReturnType<typeof createRelationReader>,
  front: () => LinkScene,
  linked: () => Linked | undefined,
  drawn: () => Linked | undefined,
  away: ReturnType<typeof createAway>,
  chooser: () => AwayScene,
  check: ReturnType<typeof createMatterCheck>,
  focus?: string,
): void {
  const { page, list, menu } = state;
  if (!page && !menu) return;
  const all = host.view.read(), read = path(), loadState = host.view.state();
  const lineState = host.line.read().state, ready = all.mainline.revision && lineState === "ready";
  const waiting = () => lineState === "error" ? renderMattersFailed() : renderMattersLoading();
  let projected: ReturnType<typeof pathView> | undefined;
  const line = () => projected ??= pathView(read);
  if (menu) {
    // The switcher owns failures of the project list. The timeline can fail independently.
    const label = menu.parentElement?.querySelector("[data-ml-index-open] span");
    const count = ready && read.now.length ? t.text("workbench.project-menu.pending", { n: numberArg(read.now.length) }) : t.text("workbench.matters.all-matters");
    if (label && label.textContent !== count) {
      label.textContent = count;
      label.parentElement!.ariaDescription = read.now.length ? count : null;
    }
    const html = ready ? renderMenuPath(line(), state.menuOrder, away.personal) : !all.mainline.revision ? "" : waiting();
    if (html !== state.menuDrawn && (focus || !holds(menu))) {
      const from = marksOf(menu), at = document.activeElement instanceof HTMLElement && menu.contains(document.activeElement) ? focusKey(document.activeElement) : "";
      const before = menu.querySelector<HTMLElement>("[data-stop=now]")?.dataset.mtKey, top = menu.scrollTop;
      state.menuDrawn = html; keepNote(menu, () => { menu.innerHTML = html; });
      restoreDrafts(menu, list);
      if (before && before === menu.querySelector<HTMLElement>("[data-stop=now]")?.dataset.mtKey) menu.scrollTop = top;
      else parkLine(menu, 68);
      fly(from, menu, 380);
      if (at && !focus) focusOn(menu, at);
    }
    if (focus && !menu.hidden) {
      focusOn(menu, focus);
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && field.closest(".mt-inline")) field.select();
      focus = undefined;
    }
  }
  if (!page) return;
  /** Whose matters are here, at the end of either face; with nothing on it yet, too. */
  const foot = () => (all.mainline.revision && check.any() ? renderMatterCheck(check.view()) : "") + (away.any() ? renderAwayFoot(away.joinedWords(), [...state.face === "line" ? away.notes() : [], ...asleepWords(relations.read().found)]) : "");
  const empty = !all.mainline.items.length && !read.now.length && !read.ahead.length && !read.resting.length && !read.done.length && !state.just && !state.settled.length && !away.joinedWords();
  const faceHtml = () => {
    if (loadState === "error" && !all.mainline.revision) return renderMattersFailed();
    if (!ready) return waiting();
    if (empty) return renderMattersEmpty(list.jotting?.text, foot());
    if (state.face === "line") return `<div class="mt-face">${renderPath(line())}${foot()}</div>`;
    const under = (id: string) => {
      if (state.open !== id) return undefined;
      const step = read.now.find(one => one.item_id === id);
      const asks = step?.asks.some(task => task.decisions.length) && !itemForm(list, id) ? host.line.questions(step.asks) : "";
      return (asks ? `<div class="mt-questions">${asks}</div>` : "") + detailFor(host, state, id, Boolean(step), false, kinOf(relations, id));
    };
    const { found } = relations.read(), pressed = list.selected || list.editing || itemForm(list, state.open) ? undefined : drawn();
    away.tell(pressed?.relation, "all");
    const others = away.groups(), after = others.flatMap(group => group.rows.map(({ key }) => away.matterOf(key)));
    const own = listGroups(all, read, list.by, { open: state.open, plugin: host.pluginTitle, editing: list.editing, ...(list.selected ? { selected: list.selected } : {}), under, waits: id => boardWait(found, id), linked: pressed, after }), pair = pairing(pressed, all, [...own.flatMap(group => group.rows.map(({ id }) => id)), ...after]);
    for (const group of own) for (const { id } of group.rows) pair(id);
    const beyond = others.map(group => ({ ...group, rows: group.rows.map(one => ({ ...one, ...pair(away.matterOf(one.key)) })) }));
    return `<div class="mt-face">${renderMatterList(own,
      { count: all.mainline.completed_total, open: list.doneOpen, rows: all.mainline.completed.map(id => ({ id, title: itemName(all, id) })) }, { movable: list.by === "group" && !list.selected, adding: list.adding, ...(list.selected ? { selected: list.selected.size } : {}) })}${renderAwayGroups(beyond)}${foot()}</div>`;
  };
  const loaded = Boolean(all.mainline.revision);
  const html = renderMattersHead(state.face, format.date(new Date().toISOString(), "date"), state.face === "all" && loaded && !empty ? arrangedWords(list.by) : null, empty ? undefined : list.jotting?.text) + `<div class="mt-scroll">${faceHtml()}</div>`;
  const links = front(), projects = chooser(), comes = () => { if (state.opens && ready && linked()?.relation.relation_id === state.wanted) { state.opens = false; links.open(); } };
  links.reads(check.at());
  if (html === state.drawn && !focus) { if (links.isOpen()) links.painted(page); if (projects.isOpen()) projects.painted(page); comes(); return; }
  // What is being typed is the person's: a read that lands meanwhile waits for them.
  if (!focus && holds(page)) return;
  const stop = () => page.querySelector<HTMLElement>('[data-stop="now"],[data-stop="just"]')?.dataset.mtKey;
  const previous = stop();
  const box = scroller(), top = box?.scrollTop ?? 0, at = document.activeElement instanceof HTMLElement && page.contains(document.activeElement) ? focusKey(document.activeElement) : "", from = marksOf(page), first = !state.drawn;
  let canvas = page.querySelector<HTMLElement>(":scope > .mt-canvas");
  if (!canvas) { canvas = document.createElement("div"); canvas.className = "mt-canvas"; page.prepend(canvas); }
  state.drawn = html; keepNote(canvas, () => { canvas.innerHTML = html; });
  restoreDrafts(page, list);
  const now = scroller(); if (now) now.scrollTop = first && state.face === "all" ? state.listTop : top;
  // Move the line between steps. An expanding detail must never have the next row slide over its controls.
  // With two of them at the front the rest is out of sight, and goes where it belongs with them.
  if (state.face === "line" && !first && stop() !== previous && !links.isOpen() && !projects.isOpen()) { park(); fly(from, page, 380); }
  const wanted = focus ?? at; if (wanted) focusOn(page, wanted);
  const field = document.activeElement;
  if (focus && field instanceof HTMLInputElement && field.closest(".mt-inline")) field.select();
  links.painted(page); projects.painted(page); comes();
}

async function makeInMatter(host: MattersHost, state: MattersState, id: string, station: string): Promise<void> {
  if (state.begun.has(id)) return;
  state.begun.add(id);
  try {
    const made = await host.call<{ open: { surface: string; id: string; title: string } | null }>("/api/placement/create", {
      station, project_id: host.projectId, title: itemName(host.view.read(), id), attach_to: { kind: "work_item", id }, request_id: crypto.randomUUID(),
    });
    await host.view.refresh();
    if (made.open) host.openPlace({ kind: "item", ...made.open });
  } catch (error) { host.toast(error, true); } finally { state.begun.delete(id); }
}

type MatterDestination = { readonly item_id: string } | { readonly name: string; readonly request_id: string };

async function putSubjectIntoMatter(
  host: MattersHost,
  change: MattersControls["change"],
  draw: MattersControls["draw"],
  subject: ActionSubject,
  to: MatterDestination,
): Promise<boolean> {
  const made = "name" in to, name = made ? to.name : itemName(host.view.read(), to.item_id);
  let target: ActionSubject;
  try {
    target = made ? (await host.call<{ targets: ActionSubject[] }>("/api/mainline/holds/create", { subject, ...to })).targets[0]! : { kind: "work_item", id: to.item_id };
    if (!made) await host.call("/api/mainline/holds/bind", { subject, target });
  } catch (error) { host.toast(error, true); return false; }
  host.undoable(t.text("workbench.discussion.put-in-named", { name }), () => void (made ? change("/api/mainline/items/remove", { item_id: target.id }) : change("/api/mainline/holds/release", { subject, target })));
  void host.view.refresh().then(() => draw(), error => host.toast(error, true));
  return true;
}

function paintMattersBeside(
  host: MattersHost,
  state: MattersState,
  path: () => WorkPath,
  pathView: (read: WorkPath) => ReturnType<typeof buildPathView>,
  isHere: (step: WorkPathNow | undefined) => boolean,
  press: (event: MouseEvent) => void,
  syncCalm: () => void,
): void {
  const { list: column } = host.column, lent = () => column?.closest(".workbench-directory")?.toggleAttribute("data-lent-to-line", state.rail !== null);
  if (!state.beside) { state.rail?.remove(); state.strip?.remove(); state.rail = state.strip = null; lent(); return; }
  const read = path(), said = pathView(read), here = isHere(read.now[0]), wide = Boolean(column && host.column.isOpen() && column.parentElement!.getClientRects().length);
  if (wide) {
    state.strip?.remove(); state.strip = null;
    if (!state.rail) { state.rail = document.createElement("div"); state.rail.dataset.mattersRail = ""; state.rail.addEventListener("click", press); column!.before(state.rail); }
    const from = marksOf(state.rail), html = renderPathRail(said, here, state.beside.side), at = document.activeElement instanceof HTMLElement && state.rail.contains(document.activeElement) ? focusKey(document.activeElement) : "";
    state.rail.dataset.side = state.beside.side;
    if (state.rail.dataset.drawn !== html) { state.rail.innerHTML = html; state.rail.dataset.drawn = html; fly(from, state.rail, 380); if (at) state.rail.querySelector<HTMLElement>(at)?.focus({ preventScroll: true }); }
  } else {
    state.rail?.remove(); state.rail = null;
    if (!state.strip) { state.strip = document.createElement("div"); state.strip.dataset.mattersStrip = ""; state.strip.addEventListener("click", press); document.querySelector("[data-tab-panes]")?.before(state.strip); }
    const html = renderPathStrip(said.now, here), at = document.activeElement instanceof HTMLElement && state.strip.contains(document.activeElement) ? focusKey(document.activeElement) : "";
    if (state.strip.dataset.drawn !== html) { state.strip.innerHTML = html; state.strip.dataset.drawn = html; if (at) state.strip.querySelector<HTMLElement>(at)?.focus({ preventScroll: true }); }
  }
  syncCalm();
  lent();
}

export function createMatters(host: MattersHost) {
  addStyles();
  const RIDE = `molis.matters.beside:${host.projectId}`;
  // Only a new matter belongs to the tab. An edit already has a matter, even before the first tab opens.
  const drafts = new Map<string, ListState>();
  const edits: ListState["edits"] = new Map();
  const state: MattersState = {
    list: newList(edits),
    things: new Map(), begun: new Set(), said: new Map(), settled: [],
    face: "line", open: "", starting: "", later: "", expanded: "", failed: new Set(), listTop: 0, earlierOpen: false, restingOpen: false,
    page: null, menu: null, menuDrawn: "", menuOrder: new Map(), preview: undefined, just: undefined, calm: 0, calmTimer: 0, beat: 0, stood: undefined, answered: "", drawn: "",
    shown: false, beside: null, rail: null, strip: null, forgetting: "", wanted: "", opens: false, passed: undefined,
  };
  let projects: AwayScene | undefined;
  /** Whoever draws a relation outside of the page: they hear of every change, too. */
  const relationsChanged = new Set<() => void>();
  const relations = createRelationReader(host, () => state.shown || state.menu !== null || cards.any(), () => { cards.changed(); for (const run of relationsChanged) run(); unpressed(() => draw()); }, () => cards.ids(), () => away.which(), () => state.shown && !state.beside);
  const active = () => state.menu ?? state.page;
  const viewing = () => Boolean(state.shown || state.beside || state.menu);
  const syncCalm = () => {
    const left = state.calm - Date.now(), on = left > 0;
    for (const part of [state.page, state.menu, state.rail, state.strip]) part?.toggleAttribute("data-calm", on);
    clearTimeout(state.calmTimer);
    if (on) state.calmTimer = window.setTimeout(syncCalm, left);
  };
  const holdCalm = (ms: number) => { state.calm = Math.max(state.calm, Date.now() + ms); syncCalm(); };
  const view = () => host.view.read(), asksOf = (step: WorkPathNow) => JSON.stringify(step.asks.map(task => task.decisions.map(one => one.id)));
  /** The pair as the rows show it. While an assistant reads them all, the threads are at the one it is at; what stands at the front, or was asked for, stays. */
  const drawn = () => check.going() && !links?.isOpen() && !state.opens ? undefined : linked();
  const away = createAway(host, () => viewing() && !state.beside, () => projects?.isOpen() ?? false, () => { relations.later(); unpressed(stand); });
  /**
   * The line as it is worked: what stands before the person stays there for as long as it waits, and whatever has come since is behind it. In the
   * personal space the joined projects' matters are on it, but for the line beside another page: that one leads on from step to step within its space.
   */
  const path = (key = state.stood?.key) => {
    const own = readPath(view(), asSaid(host.line.read(), state.said)), read = state.beside ? own : away.into(own), at = read.now.findIndex(step => step.key === key);
    return at > 0 ? { ...read, now: [read.now[at]!, ...read.now.filter((_, other) => other !== at)] } : read;
  };
  const viewedPath = () => path(state.preview?.key);
  /**
   * What is first stands before the person from the moment both lines are known, their own and what the joined projects have: which of the two was
   * read first does not tell which goes first. What they chose themselves stands at once.
   */
  let leads: WorkPathNow | undefined;
  const look = () => { leads = path().now[0]; if (state.stood || state.beside || host.line.read().state === "ready" && away.ready()) state.stood = leads; };
  const isHere = (step: WorkPathNow | undefined) => { const at = step && placeOf(step), front = host.front(); return Boolean(at && front && at.surface === front.surface && (!at.id || at.id === front.id)); };
  // Only a current step can be acted on in the rail beside a page. An upcoming or idle preview belongs to the menu and its expanded page.
  const pathView = (read: WorkPath, beside = false) => buildPathView({ view: view(), path: read, just: state.just, starting: beside ? "" : state.starting, later: beside ? "" : state.later, detail: (id, step, foldable) => detailFor(host, state, id, step, foldable, kinOf(relations, id)), earlierOpen: state.earlierOpen, restingOpen: state.restingOpen, open: state.open, settled: state.settled, pluginTitle: host.pluginTitle, questions: asks => host.line.questions(asks),
    linked: drawn(), ...(away.personal ? { away } : {}) });
  const linked = () => linkedNow(relations.read().found, view(), state.wanted, state.passed);
  const answers = relationAnswers(host, state, relations, path, () => draw());
  const cards = createLinkCards({ relations, next: () => { const one = linkedNow(relations.read().found, view(), "", undefined)?.relation; return one && asksPerson(one) && !isAcross(one) ? one : undefined; }, goOn: answers.goOn, order: (relation, first) => answers.order({ relation, a: relation.a.item_id, b: relation.b.item_id }, first), pass: relation => answers.pass({ relation, a: relation.a.item_id, b: relation.b.item_id }),
    undo: answers.undo, open: subject => void host.openObject({ kind: subject.kind, id: subject.id }, true), page: id => ctrl.link(id) });
  const over = () => {
    // That it cannot be looked at now is not that it is over.
    const { found } = relations.read(), asleep = asleepWords(found);
    host.toast(asleep.length ? sentences(asleep) : t.text(found?.missing.some(({ code }) => code === "unread") ? "workbench.matters.rel-unread" : "workbench.matters.link-over"));
  };
  /** Only the page has them, from when it is first drawn. */
  let links: LinkScene | undefined;
  const front = () => links ??= createLinkScene({ linked, view: (one, on) => sceneView(one, on, namesIn(one.relation, id => itemName(view(), id))), order: answers.order, unset: answers.unset, pass: answers.pass, join: answers.join, thing: answers.thing,
    asked: () => state.opens, over,
    gone: was => { if (state.wanted && state.wanted === was?.relation.relation_id) { state.wanted = ""; draw(); } } });

  const chooser = () => projects ??= createAwayScene({ view: on => away.scene(on), join: away.join,
    settings: () => document.dispatchEvent(new CustomEvent("molis-work:open-settings-path", { cancelable: true, detail: { href: `/projects/${host.projectId}/settings` } })) });

  const holds = (root: HTMLElement) => { const at = document.activeElement; return at instanceof HTMLElement && root.contains(at) && at.matches("input:not([type=checkbox]),textarea"); };
  const scroller = () => state.page?.querySelector<HTMLElement>(".mt-scroll") ?? null;
  /** What stands before the person stays at one height; what is done goes up past it. */
  const park = () => {
    if (state.face === "line") parkLine(scroller(), 96);
    parkLine(state.menu, 68);
  };
  const related = createMatterContents(host), check = createMatterCheck(host, relations, away, () => unpressed(() => draw()));
  const drawPage = (focus?: string) => { paintMatters(host, state, viewedPath, pathView, holds, scroller, park, relations, front, linked, drawn, away, chooser, check, focus); related.draw(); };
  const press = (event: MouseEvent) => handleMatterPress(ctrl, event);
  const drawBeside = () => paintMattersBeside(host, state, path, read => pathView(read, true), isHere, press, syncCalm);
  const draw = (focus?: string) => { drawPage(focus); drawBeside(); };
  /** What comes by itself waits for a press under way: a button drawn anew between its press and its release gets no click. */
  const unpressed = afterPress(target => [state.page, state.menu, state.rail, state.strip].some(part => part?.contains(target)));

  const withLine = () => { const at = document.activeElement; return !at || at === document.body || Boolean(active()?.contains(at) && !at.matches("input,textarea") || state.rail?.contains(at) || state.strip?.contains(at)); };
  const settle = () => {
    clearTimeout(state.beat);
    if (!state.just) return;
    state.settled.push({ key: state.just.step.key, ...(state.just.step.item_id ? { itemId: state.just.step.item_id } : {}), title: state.just.title, ...(state.just.undo ? { undo: state.just.undo } : {}) });
    state.just = undefined; holdCalm(CALM_MS); state.stood = path().now[0]; draw();
    // The keyboard goes on with the line only when it was there: whoever has begun to write somewhere else is not taken away from it.
    const here = withLine();
    if (here) active()?.querySelector<HTMLElement>('[data-stop="now"] .mw-btn--primary, [data-stop="clear"] .mt-title')?.focus({ preventScroll: true });
    if (!state.menu && state.beside && state.stood && !isHere(state.stood)) goTo(state.stood, here);
  };
  const showJust = (step: WorkPathNow, title: string, undo?: () => void) => { clearTimeout(state.beat); state.just = { step, title, ...(undo ? { undo } : {}) }; state.starting = ""; draw(); state.beat = window.setTimeout(() => unpressed(settle), still() ? 900 : SETTLES_MS); };
  const forgetFirst = (now: readonly WorkPathNow[]) => {
    const { first, revision } = view().mainline;
    if (!first || !state.shown || host.line.read().state !== "ready" || state.forgetting === revision || now.some(step => step.subject.kind === first.kind && step.subject.id === first.id)) return;
    state.forgetting = revision;
    void host.call("/api/mainline/first", { subject: null }).then(() => host.view.refresh(), () => { /* it is tried again after the next change */ });
  };
  const changed = () => { if (viewing() || cards.any()) relations.later(); stand(); };
  const stand = () => {
    if (!viewing()) return;
    if (host.line.read().state !== "ready") { draw(); return; }
    // While they choose whose matters are on it nobody looks at the line: it is in its own order when they come back to it.
    if (projects?.isOpen()) state.stood = leads = undefined;
    const { now, ahead } = path(), was = state.stood ?? leads, preview = state.preview;
    if (preview) {
      state.preview = now.find(step => step.key === preview.key);
      if (!state.preview || asksOf(state.preview) !== asksOf(preview)) holdCalm(CALM_MS);
    }
    if (state.later && !ahead.some(step => step.key === state.later)) state.later = "";
    const answered = preview ?? was;
    if (!state.just && answered && state.answered === answered.key && !now.some(step => step.key === answered.key && asksOf(step) === asksOf(answered))) { state.answered = ""; showJust(answered, titleOf(answered)); return; }
    if (!state.just) {
      // Something else came up in its place, or it asks something else now: a press on its way was not meant for that.
      if (was && now[0] && (now[0].key !== was.key || asksOf(now[0]) !== asksOf(was))) holdCalm(CALM_MS);
      look(); forgetFirst(now);
    }
    // A matter that came up by itself shows what is in it.
    const { stood } = state; if (stood && isMatter(stood) && !state.things.has(stood.subject.id) && !state.failed.has(stood.subject.id)) void load(stood.subject.id);
    if (state.starting && view().mainline.revision) {
      const first = now.find(step => step.item_id === state.starting);
      if (first) showStep(state, first);
      if (first || !view().mainline.groups.some(group => group.items.some(entry => entry.item_id === state.starting))) state.starting = "";
    }
    draw();
  };
  const change = async (to: string, body: Record<string, unknown>, focus?: string): Promise<boolean> => {
    try {
      let applied = true;
      if (to === "/api/mainline/items/complete") {
        const { mainline } = await host.call<MainlineResult>(to, body);
        applied = mainline.items.some(item => item.item_id === body.item_id);
        if (!applied) host.toast(t.text("workbench.mainline.error.item-missing"), true);
      } else await host.call(to, body);
      await host.view.refresh();
      unpressed(() => draw(focus));
      return applied;
    }
    catch (error) { host.toast(error, true); unpressed(() => draw(focus)); return false; }
  };
  const ports = (): ListPorts => ({
    host, state: state.list, line: !!state.menu || state.face === "line", draw, change,
    inside(id) { if (state.open !== id) showItem(id, "all"); },
    make: (id, station) => void makeInMatter(host, state, id, station),
  });
  const keep = () => { try { if (state.beside) sessionStorage.setItem(RIDE, JSON.stringify(state.beside)); else sessionStorage.removeItem(RIDE); } catch { /* this window only */ } };
  const goTo = (step: WorkPathNow, move = true) => {
    const place = placeOf(step), from: Marks = marksOf(state.menu ?? state.rail ?? state.page);
    // A conversation or a message opens beside the page and covers none of it: the line stays where it is.
    if (place && STANDS_BESIDE.has(place.surface)) { host.openPlace(place); return; }
    if (state.preview?.key === step.key) state.stood = step;
    // A matter that came up by itself has no page but this one.
    if (!place && isMatter(step)) { if (state.beside) wide(); return; }
    if (!state.beside) { state.beside = { side: "line" }; keep(); host.line.whole(true); host.column.lend(true); }
    if (place) host.openPlace(place); else void host.openObject(step.subject);
    if (path().now[0]?.key !== step.key) { state.stood = step; void change("/api/mainline/first", { subject: step.subject }); }
    requestAnimationFrame(() => { drawBeside(); if (move) (state.rail ?? state.strip)?.querySelector<HTMLElement>(".mt-title")?.focus({ preventScroll: true }); if (state.rail) fly(from, state.rail, 720); });
  };
  const leave = () => { if (!state.beside) return; state.beside = null; keep(); drawBeside(); host.column.lend(false); host.line.whole(viewing()); };
  let openingLine = false;
  const wide = (face: MattersState["face"] = "line") => {
    const from = marksOf(state.menu ?? state.rail);
    if (state.preview) state.stood = viewedPath().now[0];
    leave(); state.face = face;
    // Opening a tab can close the menu before the page attaches. Carry the line across that handoff.
    openingLine = true;
    if (!host.openPage()) { openingLine = false; return; }
    requestAnimationFrame(() => { draw(); park(); if (state.page) fly(from, state.page, 720); });
  };
  const { load, clear } = createDetailReader({ read: related.read, toast: host.toast }, state, () => unpressed(draw));
  const reloadDetails = () => {
    if (!state.shown && !state.menu) return;
    const read = viewedPath(), current = state.later ? read.ahead.find(step => step.key === state.later)?.item_id : state.starting || read.now[0]?.item_id;
    const visible = state.menu || state.face === "line" ? [
      current === state.expanded || state.starting || read.now[0] && isMatter(read.now[0]) ? current : undefined,
      read.ahead.find(step => "ahead:" + step.key === state.open)?.item_id,
    ] : [];
    if (state.shown && state.face === "all") visible.push(state.open);
    for (const id of new Set(visible)) if (id && view().resolved[id]) void load(id);
    if (related.itemId && !visible.includes(related.itemId)) related.load();
  };
  const openThing = (id: string, { subject, open }: MainlineContentEntryView) => {
    if (!open) return void host.openObject(subject);
    const step = path().now.find(one => {
      if (one.item_id !== id || one.subject.kind !== subject.kind || one.subject.id !== subject.id) return false;
      const place = placeOf(one);
      return place?.surface === open.surface && place.id === open.id;
    });
    if (step) goTo(step);
    else host.openPlace({ kind: "item", ...open });
  };
  /** Whether there is more to a matter than the things in it, from what is known now: opening one waits for nobody. */
  const bears = (id: string) => view().mainline.orders.some(({ first, then }) => first === id || then === id) || Boolean(relations.read().found?.relations.some(({ a, b }) => a.item_id === id || b.item_id === id));
  const unfold = async (key: string, id: string, choose = false) => { state.open = state.open === key ? "" : key; draw(); if (!state.open) return; await load(id); const only = choose && state.shown && state.face === "line" && state.open === key && !bears(id) ? matterThings(view(), state.things, id) : undefined; if (only?.length === 1 && only[0]!.state === "ok" && only[0]!.subject.kind !== "workspace_folder") { state.open = ""; draw(); openThing(id, only[0]!); } };
  const showItem = (id: string, face: "all" | "line", pinContents = false) => {
    if (!state.page && !state.menu) return;
    if (!state.menu || face === "all") state.face = face;
    if (face === "line") {
      const step = path().now.find(one => one.item_id === id);
      state.later = ""; state.starting = step ? "" : id;
      if (step) showStep(state, step);
      state.expanded = id;
      draw('[data-stop="now"] .mt-title'); park();
      if (pinContents) related.pinStarted(id);
    } else {
      state.open = id; draw(tail(id));
      state.page?.querySelector(tail(id))?.scrollIntoView({ block: "nearest" });
    }
    void load(id);
  };
  const chooseDay = async (node: HTMLElement, date: string) => {
    const id = node.dataset.mtOf!, kind = node.dataset.mtKind!; state.list.edits.delete("date:" + id);
    if (await change("/api/mainline/items/convert", { item_id: id, kind, request_id: crypto.randomUUID(), ...(date ? { date } : {}) }, node.closest("[data-mt-item]") ? tail(id) : '[data-stop="now"] .mt-title') && state.starting === id) { state.starting = ""; draw(); }
  };
  const finish = async (step: WorkPathNow, completed = true) => {
    try { await host.call("/api/mainline/objects/complete", { subject: step.subject, completed }); }
    catch (error) { host.toast(error, true); return; }
    void host.view.refresh();
    if (completed) { state.stood = undefined; showJust(step, titleOf(step), () => { void finish(step, false); }); document.dispatchEvent(new CustomEvent("molis-work:attention-refresh")); }
    else { state.just = undefined; clearTimeout(state.beat); const at = state.settled.findIndex(one => one.key === step.key); if (at >= 0) state.settled.splice(at, 1); state.stood = step; document.dispatchEvent(new CustomEvent("molis-work:attention-refresh")); }
  };
  const leaveOpen = async (event: WorkLineEvent, open: boolean, taken = false): Promise<void> => {
    try { await host.call("/api/mainline/conversations/finish", { work_id: event.subject.id, finished: !open }); }
    catch (error) { host.toast(error, true); return; }
    state.said.set(event.id, open); draw();
    document.dispatchEvent(new CustomEvent("molis-work:attention-refresh"));
    if (!taken) host.undoable(t.text(open ? "workbench.matters.put-back-toast" : "workbench.mainline.completed-toast", { name: event.title }), () => void leaveOpen(event, !open, true));
  };
  const note = async (name: string) => {
    const { item } = await host.call<{ item: { item_id: string } }>("/api/mainline/items/create", { name });
    await host.view.refresh();
    host.toast(t.text("workbench.mainline.created-toast", { name }));
    return item.item_id;
  };
  const putInto = (subject: ActionSubject, to: MatterDestination) => putSubjectIntoMatter(host, change, draw, subject, to);
  const choose = async (subject: ActionSubject, from: HTMLElement) => {
    if (host.view.state() !== "ready") await host.view.refresh();
    if (!from.isConnected) return;
    openChoices({ from, within: document.body, title: t.text("workbench.discussion.which-matter"), groups: [
      view().mainline.groups.flatMap(group => group.items).map(({ item_id }) => ({ label: itemName(view(), item_id), note: "", pick: () => void putInto(subject, { item_id }) })),
      [{ label: t.text("workbench.discussion.new-matter"), note: "", pick: () => nameMatterForObject(from, (name, request_id) => putInto(subject, { name, request_id })) }]].filter(group => group.length) });
  };
  const ctrl: MattersControls = { host, state, path: viewedPath, draw, park, holdCalm, ports, goTo, leave, wide, keep, drawBeside, load, reloadDetails, closeRelated: () => related.close(), openThing, unfold, showItem, chooseDay, finish, leaveOpen, note, change,
    link(id) {
      state.wanted = id; state.opens = true; state.later = state.starting = "";
      related.close();
      // Seen from the project's panel, they come to the front of the page.
      if (state.menu || !state.shown) wide(); else draw();
      // Read again, it may be over: then it is not to come to the front any more, whenever it would be there.
      void relations.now().then(() => {
        if (!state.opens || state.wanted !== id || host.view.state() !== "ready" || linked()?.relation.relation_id === id) return;
        state.opens = false; state.wanted = ""; over(); draw();
      });
    },
    unlink: id => void answers.undo(id), readRelations: () => void relations.fresh(), check: what => { if (what === "stop") check.stop(); else void check.run(); }, away,
    // The names are on the page the moment it steps back, so they are read first.
    chooseProjects: () => void away.open().then(read => { if (!read || !state.shown) return; related.close(); chooser().open(); }) };

  host.line.changed(() => unpressed(changed));
  host.view.changed(() => unpressed(() => { changed(); reloadDetails(); }));
  document.addEventListener("molis-work:work-item-holds-changed", reloadDetails);
  addEventListener("pagehide", () => keepPosition(state));
  // Any plugin's object may have changed for two matters at once: the page that is looked at asks again.
  host.heard(relations.later);
  document.addEventListener("visibilitychange", relations.later); document.addEventListener("visibilitychange", away.again);
  document.addEventListener("molis-work:place-changed", () => { if (state.beside) requestAnimationFrame(drawBeside); });
  addEventListener("resize", () => { if (state.beside) drawBeside(); });
  host.column.changed(() => { if (state.beside) drawBeside(); });
  try { const kept = JSON.parse(sessionStorage.getItem(RIDE) ?? "null") as Beside | null; if (kept?.side) { state.beside = kept; host.line.whole(true); host.column.lend(true); } } catch { /* starts closed */ }

  const bind = (root: HTMLElement) => {
    root.dataset.mattersBound = "";
    root.addEventListener("click", press, true);
    root.addEventListener("keydown", event => handleMatterKeys(ctrl, event));
    root.addEventListener("submit", event => void handleMatterSubmit(ctrl, event));
    root.addEventListener("focusout", event => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      const draft = draftFor(state.list, input.form?.dataset.mtName ?? "");
      if (draft && input.selectionStart !== null) draft.selection = [input.selectionStart, input.selectionEnd!, input.selectionDirection ?? "none"];
    });
    root.addEventListener("input", ({ target }) => {
      rememberDraft(state.list, target);
      if (target instanceof HTMLTextAreaElement && target.matches("[data-decision-note]")) shareNote(target, root === state.menu ? state.page : state.menu);
    });
    root.addEventListener("change", event => { const input = event.target as HTMLInputElement;
      // While a year is typed the field already gives whole dates, of the year 2, then 20.
      if ("mtDayOther" in input.dataset && Number(input.value.slice(0, 4)) >= 1000) void chooseDay(input, input.value); });
  };
  return {
    wide,
    menu(root: HTMLElement | null) {
      if (root === state.menu) return;
      if (!root && state.menu) { const old = state.menu; keepNote(old, () => old.replaceChildren()); old.removeAttribute("data-calm"); }
      if (!root && state.beside) state.later = state.starting = "";
      if (root && !viewing()) { state.stood = undefined; state.later = ""; }
      state.menu = root; state.menuDrawn = ""; state.menuOrder.clear(); state.preview = undefined;
      host.line.whole(viewing()); away.watch(viewing());
      if (!root) return;
      if (!("mattersBound" in root.dataset)) bind(root);
      state.passed = undefined; void relations.now(); void away.now();
      look(); draw(); syncCalm(); reloadDetails();
    },
    /** The page's own tab is open: `root` is where it is drawn, null once it is closed; `inView`: it is in one of the panes now. */
    show(root: HTMLElement | null, inView = false): void {
      related.mount(inView ? root : null);
      const came = inView && !state.shown, expanding = openingLine && root;
      if (root) openingLine = false;
      state.shown = inView; host.line.whole(viewing()); away.watch(viewing());
      // Coming back to it is a new look: what stands first now stands before the person.
      if (came && !state.beside && !state.menu && !expanding) state.stood = undefined;
      if (came) { state.passed = undefined; void relations.now(); void away.now(); }
      if (root === state.page) { if (came) { look(); reloadDetails(); } draw(); return; }
      keepPosition(state);
      if (!expanding) {
        clear(); clearTimeout(state.beat); state.just = state.stood = undefined; state.settled.length = 0; state.answered = "";
      }
      const previous = state.page?.dataset.systemTab, next = root?.dataset.systemTab;
      if (previous && state.list.jotting) drafts.set(previous, state.list);
      if (!expanding) state.list = (next && drafts.get(next)) || newList(edits);
      if (next) drafts.delete(next);
      state.list.editing = ""; state.list.adding = false; delete state.list.selected;
      state.page = root; state.drawn = "";
      if (!expanding) { state.later = ""; Object.assign(state, readPosition(root)); }
      if (!root) { links?.left(); projects?.left(); return; }
      if (!("mattersBound" in root.dataset)) {
        bind(root); bindDragging(ports, root);
      }
      if (host.view.state() !== "loading") void host.view.refresh();
      look(); draw(); syncCalm(); park();
      if (document.activeElement === document.body) root.querySelector<HTMLElement>('[data-stop="now"] .mw-btn--primary')?.focus({ preventScroll: true });
    },
    /** The page came to the front: the line beside another page is over. */
    front(): void { if (state.beside) leave(); },
    beside: () => { if (state.beside) drawBeside(); },
    choose,
    relations: { next: cards.next, read: relations.now, mount: cards.mount, changed(run: () => void) { relationsChanged.add(run); } },
    openItem: showItem,
  };
}
export type Matters = ReturnType<typeof createMatters>;
