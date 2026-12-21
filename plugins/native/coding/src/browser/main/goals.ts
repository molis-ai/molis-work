import { CODING_PLUGIN_ID } from "../../contract.js";
import { listArg, t as uiText, format, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle, el, showFailure } from "../dom.js";
import { codingGoalVersionLabel } from "../../words.js";
import type { Page } from "./page.js";
import { api, sessionPath, status, onShow, draftKey, controls } from "./helpers.js";
import type { GoalChoice, GoalSummary, ArtifactRow, ProgressPreview, Checkpoint, RecoveryReport, RecoveryRun } from "./shapes.js";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import type { ComposerMaterial } from "@molis-ai/molis-work-contracts/platform/composer";
import type { ComposerAttachmentState, ComposerHandle, ComposerNotice } from "@molis-ai/molis-work-plugin-sdk/page-globals";

type Choice = NonNullable<GoalChoice>;

/** The goal's fields the preview shows, labelled; an empty one is named at the end instead. */
function goalSections(_page: Page, goal: Choice["snapshot"]["goal"]): [string, string][] {
  return [
    [uiText.text("coding.goal.why"), goal.why], [uiText.text("coding.goal.logic"), goal.business_logic], [uiText.text("coding.goal.scope"), goal.in_scope.join("\n")],
    [uiText.text("coding.goal.out-of-scope"), goal.out_of_scope.join("\n")], [uiText.text("coding.goal.constraints"), goal.constraints.join("\n")],
    [uiText.text("coding.goal.inputs"), goal.required_inputs.join("\n")], [uiText.text("coding.goal.outputs"), goal.promised_outputs.join("\n")],
  ];
}

/** The goal version a session's next round is fixed to, as the dialog previews it. */
export function renderGoalPreview(page: Page) {
  const { readText, q } = page, { s } = page;
  const region = q("[data-coding-goal-preview]");
  region.replaceChildren();
  const choice = s.goalChoice;
  if (!choice) {
    region.textContent = uiText.text("coding.goal.none-next");
    return;
  }
  const goal = choice.snapshot.goal;
  region.append(el("h3", goal.title), el("p", choice.snapshot.state.agreement.outcome || goal.outcome),
    el("p", codingGoalVersionLabel({ agreement_version: choice.snapshot.state.agreement.version }, readText)));
  const sections = goalSections(page, goal);
  for (const [title, value] of sections.filter(item => item[1])) {
    const content = el("p", value);
    content.style.whiteSpace = "pre-wrap";
    region.append(el("strong", title), content);
  }
  const requirements = choice.snapshot.requirements ?? [];
  if (requirements.length) {
    const list = el("ul");
    for (const item of requirements) list.append(el("li", item.requires_person ? uiText.text("coding.goal.needs-person", { statement: item.statement }) : item.statement));
    region.append(el("strong", uiText.text("coding.goal.requirements")), list);
  }
  const missing = sections.filter(item => !item[1]).map(item => item[0]);
  if (missing.length) region.append(el("p", uiText.text("coding.goal.missing-fields", { fields: listArg(missing) })));
  const details = el("details");
  details.append(el("summary", uiText.text("coding.goal.fixed-context", { cursor: choice.snapshot.state.goal_event_cursor })), el("pre", JSON.stringify(choice.snapshot, null, 2)));
  region.append(details);
}

/** One goal of the picker's list. */
function goalRow(_page: Page, row: GoalSummary, selected: boolean): HTMLElement {
  const button = el("button", "", "mw-dir-row mw-dir-row--compact directory-list-row");
  button.type = "button";
  button.dataset.codingGoalId = row.goal_id;
  button.title = row.title;
  button.classList.toggle("is-selected", selected);
  button.setAttribute("aria-pressed", String(selected));
  const mark = el("span", "", "mw-dir-row__icon");
  mark.innerHTML = '<svg aria-hidden="true"><use href="#icon-target"></use></svg>';
  const copy = el("span", "", "mw-dir-row__copy"), headline = el("span", "", "mw-dir-row__headline");
  headline.append(el("strong", row.title));
  if (row.work_status === "completed" || row.work_status === "cancelled") {
    headline.append(el("span", row.work_status === "completed" ? uiText.text("coding.goal.completed") : uiText.text("coding.state.cancelled"), "mw-dir-row__status"));
  }
  copy.append(headline);
  button.append(mark, copy);
  return button;
}

export function renderGoalRows(page: Page) {
  const { q } = page, { s } = page;
  const list = q("[data-coding-goal-list]"), search = q<HTMLInputElement>("[data-coding-goal-search]").value.trim().toLowerCase();
  const selectedId = s.goalChoice?.snapshot?.goal?.goal_id || "";
  list.replaceChildren();
  for (const row of s.goalRows.filter(item => item.title.toLowerCase().includes(search))) list.append(goalRow(page, row, row.goal_id === selectedId));
  if (!list.children.length) list.textContent = s.goalRows.length ? uiText.text("coding.goal.no-match") : uiText.text("coding.goal.none-yet");
  q("[data-coding-goal-more]").hidden = !s.goalCursor;
}

export async function loadGoals(page: Page, ticket: number) {
  const { s } = page;
  const data = await api<{ goals: GoalSummary[]; next_cursor: string | null }>(page, "/goals" + (s.goalCursor ? "?after_cursor=" + encodeURIComponent(s.goalCursor) : ""));
  if (ticket !== s.goalTicket) return;
  const known = new Set(s.goalRows.map(item => item.goal_id));
  s.goalRows.push(...data.goals.filter(item => !known.has(item.goal_id)));
  s.goalCursor = data.next_cursor;
  renderGoalRows(page);
}

/** Opens the goal dialog: the session's saved goal first, then the list to choose another from. */
export async function openGoals(page: Page) {
  const { lifetime, q } = page, { s } = page;
  if (!s.current) {
    status(page, uiText.text("coding.session.choose-first"));
    return;
  }
  const id = s.current, ticket = ++s.goalTicket;
  s.goalReading++;
  s.goalChoice = null;
  s.goalRows = [];
  s.goalCursor = null;
  q<HTMLDialogElement>("[data-coding-goal-dialog]").showModal();
  q<HTMLButtonElement>("[data-coding-goal-save]").disabled = true;
  q("[data-coding-goal-error]").textContent = "";
  q<HTMLInputElement>("[data-coding-goal-search]").value = "";
  q("[data-coding-goal-list]").textContent = uiText.text("coding.goal.loading");
  q("[data-coding-goal-preview]").textContent = uiText.text("coding.goal.loading-version");
  try {
    const saved = await api<{ selected: GoalChoice | null; goal_id?: string; error?: string }>(page, sessionPath(id) + "/goal");
    if (ticket !== s.goalTicket || s.current !== id) return;
    s.goalChoice = saved.selected;
    renderGoalPreview(page);
    if (saved.error || saved.goal_id && !saved.selected) q("[data-coding-goal-error]").textContent = saved.error || uiText.text("coding.goal.not-fixed");
    q<HTMLButtonElement>("[data-coding-goal-save]").disabled = Boolean(saved.goal_id && !saved.selected);
    await loadGoals(page, ticket);
  } catch (error) {
    if (!lifetime.alive) return;
    if (ticket === s.goalTicket) showFailure(q("[data-coding-goal-error]"), error);
  }
}

export function returnFromChange(page: Page) {
  const { host } = page, { s } = page;
  const fromArtifact = s.changeItem;
  s.changeItem = "";
  renderArtifacts(page);
  if (fromArtifact) host.openItem(CODING_PLUGIN_ID, s.current, sessionTitle(s.state.sessions.find(item => item.session_id === s.current)));
}

/** The Goal face: the open session's Goal for the next round, with the way to change it and the way to it. */
export function renderGoalFace(page: Page) {
  const { directory } = page, { s } = page;
  const box = directory.querySelector<HTMLElement>("[data-coding-goal-face-current]"), open = directory.querySelector<HTMLButtonElement>("[data-coding-goal-face-open]");
  const visit = directory.querySelector<HTMLElement>("[data-coding-goal-face-visit]");
  if (!box || !open || !visit) return;
  // The session list may still be on its way when the open session has already been read; the read's own record serves.
  const session = s.current && onShow(page) ? s.state.sessions.find(item => item.session_id === s.current) || (s.lastData?.session?.session_id === s.current ? s.lastData.session : null) : null;
  box.replaceChildren();
  const line = (tag: "strong" | "span", text: string) => box.append(el(tag, text));
  const label = open.querySelector("[data-slot=button-label]");
  if (!session) {
    line("span", uiText.text("coding.goal-face.open-session-first"));
    open.disabled = true;
    visit.hidden = true;
    return;
  }
  open.disabled = false;
  if (session.goal_id) {
    line("strong", session.goal_title || uiText.text("coding.goal-face.unavailable"));
    line("span", uiText.text("coding.goal-face.next", { session: sessionTitle(session) }));
    if (label) label.textContent = uiText.text("coding.goal-face.change");
    visit.hidden = false;
    visit.dataset.goalId = session.goal_id;
    visit.dataset.goalTitle = session.goal_title || "";
  } else {
    line("strong", uiText.text("coding.goal-face.none"));
    line("span", uiText.text("coding.goal-face.session", { session: sessionTitle(session) }));
    if (label) label.textContent = uiText.text("coding.goal.link");
    visit.hidden = true;
  }
}

// Merged from browser/main/artifacts.ts
const stamp = (value: string) => {
  const at = new Date(value), now = new Date();
  if (Number.isNaN(at.getTime())) return "";
  return format.date(value, at.toDateString() === now.toDateString() ? "time" : "month-day");
};

/** One saved result: what it is by its icon, the title, when it was saved, and its version. */
function artifactRow(page: Page, item: ArtifactRow): HTMLElement {
  const { s } = page;
  const row = el("button", "", "mw-dir-row mw-dir-row--meta coding-artifact-row");
  row.type = "button";
  row.title = item.title;
  row.dataset.codingArtifact = item.reference.version_uuid;
  const open = (s.reportItem || s.changeItem) === item.reference.version_uuid;
  row.setAttribute("aria-current", String(open));
  row.classList.toggle("is-selected", open);
  const icon = el("span", "", "mw-dir-row__icon");
  icon.innerHTML = '<svg aria-hidden="true"><use href="#icon-' + (item.kind === "changeset" ? "git-compare" : "file") + '"></use></svg>';
  const copy = el("span", "", "mw-dir-row__copy"), headline = el("span", "", "mw-dir-row__headline"), when = el("span", stamp(item.saved_at), "mw-dir-row__count");
  when.title = format.date(item.saved_at, "datetime-with-seconds");
  const kind = item.kind === "changeset" ? uiText.text("coding.artifacts.changeset", { count: item.file_count ?? 0 }) : uiText.text("coding.report.label");
  headline.append(el("strong", item.title), when);
  copy.append(headline, el("small", kind + " · v" + item.version + (item.archived ? " · " + uiText.text("coding.artifacts.archived") : "")));
  row.append(icon, copy);
  return row;
}

/** Saved results read like the session rows. */
export function renderArtifacts(page: Page) {
  const { directory } = page, { s } = page;
  const list = directory.querySelector("[data-coding-artifact-list]"), search = directory.querySelector<HTMLInputElement>("[data-coding-artifact-search]");
  if (!list || !search) return;
  const needle = search.value.trim().toLocaleLowerCase();
  list.replaceChildren(...s.artifactRows.filter(item => item.title.toLocaleLowerCase().includes(needle)).map(item => artifactRow(page, item)));
  if (!list.children.length) {
    const empty = el("div", "", "mw-empty");
    empty.append(el("p", s.artifactRows.length ? uiText.text("coding.artifacts.no-match") : uiText.text("coding.artifacts.none-yet")));
    list.append(empty);
  }
}

export async function loadArtifacts(page: Page) {
  const { directory, lifetime } = page, { s } = page;
  const ticket = ++s.artifactTicket, notice = directory.querySelector("[data-coding-artifact-status]");
  if (notice) notice.textContent = uiText.text("coding.artifacts.loading");
  try {
    const value = await api<{ artifacts: ArtifactRow[] }>(page, "/artifacts");
    if (ticket !== s.artifactTicket) return;
    s.artifactRows = value.artifacts;
    renderArtifacts(page);
    if (notice) notice.textContent = uiText.text("coding.artifacts.note");
  } catch (error) {
    if (!lifetime.alive) return;
    if (ticket === s.artifactTicket && notice) showFailure(notice, error, uiText.text("coding.artifacts.failed"));
  }
}

// Merged from browser/main/images.ts
/**
 * Pictures in Coding's composer (A3, docs/design/coding-daily-basics scheme A): pasted, dropped or picked, each is kept by the platform
 * as this session's attachment (`POST …/attachments`) and shows on the composer's row of thumbnails with its size and 「已存一份」. A
 * picture over 5 MB is not sent: its row says so and the line above the box offers to shrink it, which puts the smaller copy in its
 * place. When the chosen model is marked as not seeing pictures, the send waits for the person to switch model or send the words
 * alone; nothing is dropped silently. A model with no mark is sent the pictures, and the line says it may not see them (decision 51).
 */

const IMAGE_TYPES = CONVERSATION_ATTACHMENT_IMAGE_TYPES;
const { image_bytes: LIMIT } = CONVERSATION_ATTACHMENT_LIMITS;

/** What the Host kept for one picture: the round names it by `material_id` and the platform reads it again from `attachment`. */
export interface KeptImage { readonly material_id: string; readonly title: string; readonly media_type: string; readonly byte_length: number; readonly attachment: unknown }

export interface CodingImages {
  readonly accept: string;
  upload(file: File, signal: AbortSignal): Promise<ComposerAttachmentState>;
  /** The pictures among what a send carries, in the strip's order; refs this page did not keep are not pictures. */
  take(materials: readonly ComposerMaterial[]): KeptImage[];
  /** The line above the box about pictures, when there is one: too large, or the chosen model and pictures. */
  notice(composer: ComposerHandle): ComposerNotice | null;
  /** Why a send that carries pictures waits, when it must. */
  waiting(composer: ComposerHandle): string | null;
}

const readBase64 = (file: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/** A copy under the limit: encoded again at the same size first, then smaller, a few times at most. */
async function shrink(file: File): Promise<File | null> {
  const bitmap = await createImageBitmap(file);
  try {
    let scale = 1;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = width; canvas.height = height;
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
      const type = file.type === "image/png" ? "image/webp" : "image/jpeg";
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.86));
      if (blob && blob.size <= LIMIT && /^image\/(webp|jpeg)$/.test(blob.type)) {
        const name = file.name.replace(/\.[^.]+$/, "") + (blob.type === "image/webp" ? ".webp" : ".jpg");
        return new File([blob], name, { type: blob.type });
      }
      scale *= Math.min(0.9, Math.sqrt(LIMIT / Math.max(blob?.size ?? LIMIT * 2, 1)) * 0.95);
    }
    return null;
  } finally { bitmap.close(); }
}

export function codingImages(page: Page, sessionId: () => string, model: () => { readonly label: string; readonly vision?: boolean } | null,
  sighted: () => { readonly label: string; choose(): void } | null): CodingImages {
  const { readText } = page;
  const kept = new Map<string, KeptImage>(), oversize = new Set<File>();
  let textOnly: ReadonlySet<string> | null = null;
  const size = (bytes: number) => bytes >= 1024 * 1024 ? readText("coding.images.size-mb", { n: Math.round(bytes / 104857.6) / 10 }) : readText("coding.images.size-kb", { n: Math.max(1, Math.round(bytes / 1024)) });
  // A pasted picture comes without a name of its own.
  const named = (file: File) => file.name && file.name !== "image.png" ? file
    : new File([file], readText("coding.images.pasted") + "." + (file.type.split("/")[1] || "png").replace("jpeg", "jpg"), { type: file.type });
  const pictures = (composer: ComposerHandle) => composer.materials().flatMap(item => item.kind === "attachment" && kept.has(item.ref) ? [item.ref] : []);
  // The strip's files cross the frame as facts, so a refused picture is still there when one with its name, size, type and time is.
  const tooLarge = (composer: ComposerHandle) => { const on = composer.files(); return [...oversize].filter(file => on.some(one => one.name === file.name && one.size === file.size && one.type === file.type && one.lastModified === file.lastModified)); };
  const choiceFor = (refs: readonly string[]) => textOnly && refs.every(ref => textOnly!.has(ref));
  return {
    accept: IMAGE_TYPES.join(","),
    async upload(given, signal) {
      const file = named(given);
      if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) return { state: "failed", reason: readText("coding.images.only-types") };
      if (file.size > LIMIT) { oversize.add(given); return { state: "failed", reason: readText("coding.images.over-limit", { size: size(file.size) }) }; }
      const { image } = await api<{ image: Omit<KeptImage, "material_id"> }>(page, sessionPath(sessionId()) + "/attachments", "POST", { name: file.name, data: await readBase64(file) }, signal);
      const ref = "image-" + crypto.randomUUID();
      kept.set(ref, { material_id: ref, ...image });
      return { state: "attached", ref, title: image.title, meta: readText("coding.images.kept", { size: size(image.byte_length) }) };
    },
    take(materials) {
      // 「不带图发」 holds for the send it was chosen for: the composer takes the pictures off with the words it sent.
      const chosen = textOnly;
      textOnly = null;
      return materials.flatMap(item => item.kind === "attachment" && kept.has(item.ref) && !chosen?.has(item.ref) ? [kept.get(item.ref)!] : []);
    },
    notice(composer) {
      const large = tooLarge(composer);
      if (large.length) {
        const first = large[0]!;
        return { tone: "info", icon: "circle-alert", text: readText("coding.images.too-large", { name: first.name, size: size(first.size) }),
          action: { label: readText("coding.images.shrink"), run: () => void (async () => {
            const smaller = await Promise.all(large.map(file => shrink(file).catch(() => null)));
            const done = large.filter((_, index) => smaller[index]);
            done.forEach(file => oversize.delete(file));
            composer.attach(smaller.filter((file): file is File => Boolean(file)), done);
            if (done.length < large.length) page.refs.composer.refresh();
          })() } };
      }
      const carried = pictures(composer);
      if (!carried.length) return null;
      const chosen = model();
      if (!chosen || choiceFor(carried)) return null;
      if (chosen.vision === false) {
        const other = sighted();
        const withoutImages = { label: readText("coding.images.text-only"), run: () => {
          textOnly = new Set(carried);
          page.refs.composer.refresh();
        } };
        return { tone: "info", icon: "eye-off", text: readText("coding.images.no-vision", { model: chosen.label }),
          ...(other ? { action: { label: readText("coding.images.use-sighted"), run: () => other.choose() }, also: withoutImages } : { action: withoutImages }) };
      }
      if (chosen.vision === undefined) return { tone: "info", icon: "image", text: readText("coding.images.unmarked", { model: chosen.label }) };
      return null;
    },
    waiting(composer) {
      if (tooLarge(composer).length) return readText("coding.images.shrink-first");
      const carried = pictures(composer);
      if (carried.length && model()?.vision === false && !choiceFor(carried)) return readText("coding.images.choose-first");
      return null;
    },
  };
}

// Merged from browser/main/progress.ts
/** The words the person wrote for the progress record, kept in this browser until it is saved. */
export const progressDraftKey = (page: Page, id: string, runId: string) => draftKey(page, id) + ":report-progress:" + runId;

export function rememberProgressDraft(page: Page) {
  const { q } = page, view = page.s.progressView;
  if (!view || view.preview?.recorded) return;
  try {
    sessionStorage.setItem(progressDraftKey(page, view.id, view.runId), JSON.stringify({ summary: q<HTMLTextAreaElement>("[data-coding-progress-summary]").value, next_step: q<HTMLTextAreaElement>("[data-coding-progress-next]").value }));
  } catch {
    // The browser keeps no session storage here: the words are kept in the dialog only.
  }
}

type ProgressGoal = NonNullable<ProgressPreview["current"]>["goal"];

/** The Goal as it stands now, field by field, so the person can check the record against it. */
function drawCurrentGoal(_page: Page, add: (tag: "h3" | "p", text: string) => void, value: ProgressPreview) {
  const current = value.current;
  if (!current) return;
  const goal = current.goal, state = current.state;
  if (goal.title !== value.report_goal.title) add("p", uiText.text("coding.progress.goal-now", { title: goal.title }));
  add("p", state.agreement.outcome || goal.outcome || uiText.text("coding.progress.no-outcome"));
  const texts: [keyof ProgressGoal, string][] = [["why", uiText.text("coding.goal.why")], ["business_logic", uiText.text("coding.goal.logic")]];
  for (const [key, label] of texts) {
    const text = goal[key];
    if (typeof text === "string" && text) add("p", uiText.text("coding.goal.field", { label, value: text }));
  }
  const lists: [keyof ProgressGoal, string][] = [["in_scope", uiText.text("coding.goal.scope")], ["out_of_scope", uiText.text("coding.goal.not-doing")], ["constraints", uiText.text("coding.goal.constraints")], ["required_inputs", uiText.text("coding.goal.inputs")], ["promised_outputs", uiText.text("coding.goal.expected")]];
  for (const [key, label] of lists) {
    const items = goal[key];
    if (Array.isArray(items) && items.length) add("p", uiText.text("coding.goal.field", { label, value: listArg(items) }));
  }
  for (const item of goal.acceptance_criteria) {
    add("p", uiText.text("coding.goal.field", { label: uiText.text("coding.goal.acceptance"), value: uiText.text("coding.goal.criterion", { statement: item.statement, pass: item.pass_condition, method: item.decision_method }) }));
  }
  for (const requirement of current.requirements) add("p", requirement.requires_person ? uiText.text("coding.goal.needs-person", { statement: requirement.statement }) : requirement.statement);
  if (state.progress_summary) add("p", uiText.text("coding.progress.existing", { summary: state.progress_summary.summary }));
  if (state.goal_event_cursor !== value.report_goal.goal_event_cursor) add("p", uiText.text("coding.progress.goal-updated"));
}

/** The facts the progress record rests on: the report's Goal, and the Goal now. */
function drawFacts(page: Page, value: ProgressPreview) {
  const { readText, q } = page, region = q("[data-coding-progress-facts]");
  const add = (tag: "h3" | "p", text: string) => region.append(el(tag, text));
  add("h3", uiText.text("coding.progress.goal-title", { title: value.report_goal.title }));
  add("p", uiText.text("coding.progress.artifact", { title: value.title, version: value.version }));
  drawCurrentGoal(page, add, value);
  const now = value.current ? "\n" + uiText.text("coding.progress.source-now", { version: codingGoalVersionLabel({ agreement_version: value.current.state.agreement.version }, readText), cursor: value.current.state.goal_event_cursor }) : "";
  q("[data-coding-progress-source]").textContent = uiText.text("coding.progress.source-goal", { goal: value.report_goal.goal_id }) + "\n"
    + uiText.text("coding.progress.source-basis", { version: codingGoalVersionLabel(value.report_goal, readText), cursor: value.report_goal.goal_event_cursor }) + now;
}

export function renderProgress(page: Page) {
  const { q } = page, { s } = page;
  const value = s.progressView?.preview, recorded = value?.recorded;
  q("[data-coding-progress-facts]").replaceChildren();
  if (value) drawFacts(page, value);
  const summary = q<HTMLTextAreaElement>("[data-coding-progress-summary]"), next = q<HTMLTextAreaElement>("[data-coding-progress-next]");
  summary.readOnly = Boolean(recorded);
  next.readOnly = Boolean(recorded);
  q<HTMLButtonElement>("[data-coding-progress-save]").disabled = !value || Boolean(recorded) || s.progressSaving || !summary.value.trim();
  q<HTMLButtonElement>("[data-coding-progress-refresh]").disabled = s.progressSaving;
  q<HTMLButtonElement>("[data-coding-progress-close]").disabled = s.progressSaving;
  q("[data-coding-progress-goal]").hidden = !value;
  q<HTMLButtonElement>("[data-coding-progress-goal]").disabled = s.progressSaving;
  if (recorded) {
    summary.value = recorded.progress_summary.summary;
    next.value = recorded.progress_summary.next_step || "";
    q("[data-coding-progress-status]").textContent = uiText.text("coding.progress.recorded", { at: recorded.progress_summary.recorded_at });
  }
}

/** The saved words for the record, when the person wrote some before. */
function savedDraft(page: Page, id: string, runId: string): { summary?: string; next_step?: string } | null {
  try {
    return JSON.parse(sessionStorage.getItem(progressDraftKey(page, id, runId)) || "null");
  } catch {
    // Nothing readable was kept: the dialog starts empty.
    return null;
  }
}

/** Opens the progress dialog for the report on show: the person's own words first, then the preview of what the record rests on. */
export async function openProgress(page: Page) {
  const { lifetime, q } = page, { s } = page;
  if (!s.current || !s.reportRun || s.progressSaving) return;
  rememberProgressDraft(page);
  const view = { id: s.current, runId: s.reportRun, preview: null as ProgressPreview | null, ticket: ++s.progressTicket };
  s.progressView = view;
  const dialog = q<HTMLDialogElement>("[data-coding-progress-dialog]");
  if (!dialog.open) dialog.showModal();
  const draft = savedDraft(page, view.id, view.runId);
  q<HTMLTextAreaElement>("[data-coding-progress-summary]").value = draft?.summary || "";
  q<HTMLTextAreaElement>("[data-coding-progress-next]").value = draft?.next_step || "";
  q("[data-coding-progress-source]").textContent = "";
  q("[data-coding-progress-status]").textContent = uiText.text("coding.progress.loading");
  renderProgress(page);
  try {
    const preview = await api<ProgressPreview>(page, sessionPath(view.id, view.runId) + "/report/progress");
    if (s.progressView !== view || view.ticket !== s.progressTicket) return;
    view.preview = preview;
    q("[data-coding-progress-status]").textContent = uiText.text("coding.progress.check");
    renderProgress(page);
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.progressView === view) showFailure(q("[data-coding-progress-status]"), error);
  }
}

export function closeProgress(page: Page) {
  const { s } = page;
  if (s.progressSaving) return;
  rememberProgressDraft(page);
  s.progressTicket++;
  s.progressView = null;
  page.q<HTMLDialogElement>("[data-coding-progress-dialog]").close();
}

// Merged from browser/main/recovery.ts
/** One interrupted round: what it did, what is still open, and the button that ends it. */
function recoverySection(page: Page, run: RecoveryRun, index: number): HTMLElement {
  const { s } = page, section = el("section");
  const labels = { completed: uiText.text("coding.recovery.done"), failed: uiText.text("coding.recovery.failed"), "not-dispatched": uiText.text("coding.recovery.not-dispatched"), unknown: uiText.text("coding.recovery.unknown") };
  // A subtask's interrupted round is named after the subtask, so the person knows what closing it settles.
  const child = run.subagent ? s.subagentGroups.flatMap(group => group.children || []).find(entry => entry.subagent_id === run.subagent?.subagent_id) : null;
  // Subtasks of one role read alike; the directory each one worked in tells them apart.
  const where = child?.workspace_path ? child.workspace_path.split("/").at(-1) || "" : "", role = child?.role_name || uiText.text("coding.results.subagents");
  const title = !run.subagent ? uiText.text("coding.recovery.turn", { number: index + 1 }) : where ? uiText.text("coding.recovery.subtask-where", { role, where }) : uiText.text("coding.recovery.subtask", { role, where });
  section.append(el("h4", title));

  // 1. 停在哪
  const stoppedBox = el("div");
  stoppedBox.dataset.codingRecoveryGroup = "where";
  stoppedBox.append(el("strong", uiText.text("coding.recovery.where-stopped")), el("p", run.subagent ? uiText.text("coding.recovery.subtask-note") : uiText.text("coding.recovery.stopped-turn")));
  if (run.waiting) stoppedBox.append(el("p", uiText.text("coding.recovery.waiting", { count: run.waiting })));
  section.append(stoppedBox);

  // 2. 哪些已保留
  const knownOps = run.operations.filter(op => op.outcome !== "unknown");
  const unknownOps = run.operations.filter(op => op.outcome === "unknown");
  const keptBox = el("div");
  keptBox.dataset.codingRecoveryGroup = "kept";
  keptBox.append(el("strong", uiText.text("coding.recovery.kept-label")));
  if (knownOps.length) {
    for (const operation of knownOps) keptBox.append(el("p", uiText.text("coding.goal.field", { label: labels[operation.outcome], value: operation.summary })));
  } else if (!unknownOps.length) {
    keptBox.append(el("p", uiText.text("coding.recovery.no-operations")));
  } else {
    keptBox.append(el("p", uiText.text("coding.recovery.none-confirmed")));
  }
  section.append(keptBox);

  // 3. 不确定的是什么
  const uncertainBox = el("div");
  uncertainBox.dataset.codingRecoveryGroup = "uncertain";
  uncertainBox.append(el("strong", uiText.text("coding.recovery.uncertain-label")));
  if (unknownOps.length || run.blockers.length || !run.can_close) {
    uncertainBox.append(el("p", uiText.text("coding.recovery.check-first")));
    for (const operation of unknownOps) uncertainBox.append(el("p", uiText.text("coding.goal.field", { label: labels.unknown, value: operation.summary })));
    for (const message of run.blockers) uncertainBox.append(el("p", message));
  } else {
    uncertainBox.append(el("p", uiText.text("coding.recovery.none-uncertain")));
  }
  section.append(uncertainBox);

  const button = el("button", uiText.text("coding.recovery.end"), "mw-btn");
  button.type = "button";
  button.dataset.codingRecover = run.run_id;
  button.dataset.version = String(run.version);
  button.disabled = !run.can_close;
  section.append(button);
  return section;
}

/** Reads what closing the session's interrupted rounds would settle, and lists it. */
export async function readRecovery(page: Page) {
  const { lifetime, q, s } = page;
  if (!s.current || s.recoveryLoading || s.recoveryBusy) return;
  const id = s.current, ticket = s.generation;
  s.recoveryLoading = true;
  q("[data-coding-recovery]").hidden = false;
  q("[data-coding-recovery-status]").textContent = uiText.text("coding.recovery.loading");
  q<HTMLButtonElement>("[data-coding-recovery-refresh]").disabled = true;
  try {
    const report = await api<RecoveryReport>(page, sessionPath(id) + "/recovery");
    if (s.current !== id || ticket !== s.generation) return;
    const list = q("[data-coding-recovery-list]");
    list.replaceChildren(...report.runs.map((run, index) => recoverySection(page, run, index)));
    // What waits in the session goes with the next round; the runtime's input record says what it is.
    if (report.inputs?.length) list.append(el("p", uiText.text("coding.recovery.inputs", { count: report.inputs.length })),
      ...report.inputs.map(input => el("p", input.text, "coding-recovery-input")));
    q("[data-coding-recovery-status]").textContent = report.blockers.length ? format.list.text(report.blockers) : report.runs.length ? uiText.text("coding.recovery.checked") : uiText.text("coding.recovery.none");
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.current === id && ticket === s.generation) {
      s.recoveryKey = "";
      q("[data-coding-recovery-list]").replaceChildren();
      showFailure(q("[data-coding-recovery-status]"), error, uiText.text("coding.recovery.check-failed"));
    }
  } finally {
    if (ticket === s.generation) {
      s.recoveryLoading = false;
      q<HTMLButtonElement>("[data-coding-recovery-refresh]").disabled = false;
    }
  }
}

/** Where a checkpoint was made, in the round's number when the round is loaded. */
function checkpointMeta(page: Page, item: Checkpoint): HTMLElement {
  const { s } = page, round = s.allRuns.findIndex(run => run.ref.run_id === item.origin_run_id);
  const meta = el("small"), time = el("time", uiText.text("common.generated.formatted", { value: dateArg(item.created_at, "datetime-with-seconds") }));
  time.dateTime = item.created_at;
  meta.append(time);
  if (item.origin_run_id) meta.append(" · ", el("span", round >= 0 ? uiText.text("coding.turn.number", { number: round + 1 }) : uiText.text("coding.checkpoints.origin", { run: item.origin_run_id })));
  if (item.directory) {
    const path = el("span", item.directory.canonical_path); path.translate = false;
    meta.append(" · ", path);
  }
  return meta;
}

/** One checkpoint: its label, where it was made, and the button that previews rewinding to it. */
function checkpointRow(page: Page, item: Checkpoint): HTMLElement {
  const row = el("section"), button = el("button", "", "mw-btn");
  const word = el("span", item.rewound_at ? uiText.text("coding.checkpoints.preview-again") : uiText.text("coding.checkpoints.preview"));
  const label = el("p", item.paths ? format.list.text(item.paths) : item.label), id = el("span", item.checkpoint_id), name = "coding-checkpoint-" + crypto.randomUUID();
  word.id = name + "-action"; label.id = name + "-label"; id.id = name + "-id";
  label.translate = false; id.translate = false; id.hidden = true;
  button.type = "button";
  button.dataset.codingRewind = item.checkpoint_id;
  button.setAttribute("aria-labelledby", [word.id, label.id, id.id].join(" "));
  button.append(word);
  row.append(label, id, checkpointMeta(page, item));
  // Already rewound here: say when, so the list does not read as untouched; the files may have changed since.
  if (item.rewound_at) row.append(el("small", uiText.text("coding.checkpoints.rewound", { at: dateArg(item.rewound_at, "datetime-with-seconds") }), "coding-checkpoint-done"));
  row.append(button);
  return row;
}

/** Reads the points the session can be rewound to. */
export async function readCheckpoints(page: Page) {
  const { lifetime, q, s } = page;
  if (!s.current || s.checkpointLoading) return;
  const id = s.current, ticket = s.generation;
  s.checkpointLoading = true;
  controls(page);
  try {
    const data = await api<{ checkpoints: readonly Checkpoint[] }>(page, sessionPath(id) + "/checkpoints");
    if (s.current !== id || s.generation !== ticket) return;
    q("[data-coding-checkpoints-list]").replaceChildren(...data.checkpoints.map(item => checkpointRow(page, item)));
    q("[data-coding-checkpoints-status]").textContent = s.checkpointBusy ? uiText.text("coding.checkpoints.busy-below") : data.checkpoints.length ? uiText.text("coding.checkpoints.preview-first") : uiText.text("coding.checkpoints.none");
  } catch (error) {
    if (!lifetime.alive) return;
    if (s.current === id && s.generation === ticket) {
      s.checkpointKey = "";
      showFailure(q("[data-coding-checkpoints-status]"), error, uiText.text("coding.checkpoints.unreadable"));
    }
  } finally {
    if (s.generation === ticket) {
      s.checkpointLoading = false;
      controls(page);
    }
  }
}
