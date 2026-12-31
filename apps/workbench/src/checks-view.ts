import type { AgentCheckFolder, AgentCheckInput, AgentHeldCheck, AgentCheckLast, AgentCheckMoment, AgentCheckProblemCode, AgentCheckRow, AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { checkName } from "@molis-ai/molis-work-contracts/services/agent-host";
import { checkReasonText, escapeHtml, format, icon, renderButton, renderCheckbox, renderChoice, renderEmpty, renderInput, renderNote, renderObjectRow, renderSelect, renderSettingRow, renderSettingsSection, renderSwitch, renderTextarea, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The person's checks and hooks as they read them (115-3): the list in a plugin's settings, and the same card asking about a repository's checks
 * there and in a conversation. Pure markup from the state; the programs that hold it are `browser/checks/`.
 */

const word = (key: string, args?: Parameters<typeof uiText.text>[1]) => uiText.text(key as Parameters<typeof uiText.text>[0], args);
const text = (key: string, args?: Parameters<typeof uiText.text>[1]) => escapeHtml(word(key, args));

/** Every sentence by the code it is for. */
const WORDS = {
  moment: { "before-step": "workbench.checks.moment.before-step", "after-changes": "workbench.checks.moment.after-changes", "step-failed": "workbench.checks.moment.step-failed", conversation: "workbench.checks.moment.conversation", stopped: "workbench.checks.moment.stopped" },
  moment_note: { "before-step": "workbench.checks.moment-note.before-step", "after-changes": "workbench.checks.moment-note.after-changes", "step-failed": "workbench.checks.moment-note.only-runs", conversation: "workbench.checks.moment-note.only-runs", stopped: "workbench.checks.moment-note.only-runs" },
  pace: { batch: "workbench.checks.pace.batch", file: "workbench.checks.pace.file" },
  edge: { start: "workbench.checks.edge.start", end: "workbench.checks.edge.end" },
  steps: { edit: "workbench.checks.steps.edit", command: "workbench.checks.steps.command", all: "workbench.checks.steps.all" },
  suggest: { types: "workbench.checks.suggest.types", lint: "workbench.checks.suggest.lint", test: "workbench.checks.suggest.test" },
  problem: { stop: "workbench.checks.problem.stop", event: "workbench.checks.problem.event", kind: "workbench.checks.problem.kind", "no-command": "workbench.checks.problem.no-command", condition: "workbench.checks.problem.condition", matcher: "workbench.checks.problem.matcher", start: "workbench.checks.problem.start", tools: "workbench.checks.problem.tools", "only-files": "workbench.checks.problem.only-files", "file-in-code": "workbench.checks.problem.file-in-code" },
} as const satisfies Record<string, Record<string, string>> & { readonly moment: Record<AgentCheckMoment, string>; readonly problem: Record<AgentCheckProblemCode, string> };

export const checkMomentWords = (when: AgentCheckMoment): string => word(WORDS.moment[when]);
const whenWords = (check: AgentCheckInput): string => check.when === "after-changes" ? word("workbench.checks.moment-pace", { moment: checkMomentWords(check.when), pace: word(WORDS.pace[check.pace ?? "batch"]) })
  : check.edge ? word(WORDS.edge[check.edge]) : checkMomentWords(check.when);

/** The tools each kind of step is, by the names a matcher knows them by. */
const TOOLS_OF = { edit: ["Write", "Edit"], command: ["Bash"], all: ["Write", "Edit", "Bash"] } as const;
/** What steps it looks at, and which of them alone where a file names fewer: 「改文件」 would promise more than one that only knows `Write`. */
const stepsWords = ({ steps = "all", matcher }: Pick<AgentCheckInput, "steps" | "matcher">): string => {
  const said = word(WORDS.steps[steps]);
  if (!matcher) return said;
  let match: RegExp;
  try { match = new RegExp(`^(?:${matcher})$`, "u"); } catch { return said; }
  return TOOLS_OF[steps].every(tool => match.test(tool)) ? said : word("workbench.checks.detail.only", { steps: said, matcher });
};
/** The names a hook of a file is written for, as they stand there. */
const matcherWords = ({ matcher }: Pick<AgentCheckInput, "matcher">) => matcher ?? word("workbench.checks.detail.any");
const filesWords = ({ files }: Pick<AgentCheckInput, "files">) => files?.length ? files.join(" ") : word("workbench.checks.detail.all-files");
const limitWords = ({ timeout_ms }: Pick<AgentCheckInput, "timeout_ms">) => timeout_ms === undefined ? word("workbench.checks.detail.no-limit") : word("workbench.checks.detail.seconds", { seconds: format.number(timeout_ms / 1000) });

type Tone = "neutral" | "success" | "warning" | "danger";
/** What the last run came to, in one line. The words for a run that did not happen say why. */
export function checkLastWords(row: Pick<AgentCheckRow, "on" | "when" | "last" | "was" | "problem" | "unread">): { readonly label: string; readonly tone: Tone } {
  if (row.unread) return { label: word(row.when === "before-step" ? "workbench.checks.last.holding" : "workbench.checks.last.unread"), tone: "warning" };
  if (row.problem) return { label: word("workbench.checks.last.unusable"), tone: "neutral" };
  if (row.was) return { label: word("workbench.checks.last.changed"), tone: "warning" };
  if (!row.on) return { label: word("workbench.checks.last.off"), tone: "neutral" };
  if (!row.last) return { label: word("workbench.checks.last.never"), tone: "neutral" };
  const { state, reason, changed, at } = row.last, time = format.date(at, "datetime");
  if (state === "running") return { label: word("workbench.checks.last.running"), tone: "neutral" };
  if (state === "not-run") return { label: word("workbench.checks.last.when", { result: checkReasonText(reason), time }), tone: "warning" };
  // A script before a step that broke by itself judged nothing: the step went on, and 「没过」 would read as if it had been stopped.
  if (state === "failed" && row.when === "before-step") return { label: word("workbench.checks.last.when", { result: word("workbench.checks.last.let-by"), time }), tone: "warning" };
  const result = state === "failed" ? "workbench.checks.last.failed" : state === "stopped-step" ? "workbench.checks.last.stopped" : changed?.length ? "workbench.checks.last.rewrote" : "workbench.checks.last.passed";
  return { label: word("workbench.checks.last.when", { result: word(result, { count: changed?.length ?? 0 }), time }), tone: state === "failed" ? "danger" : state === "passed" ? "success" : "neutral" };
}

export type CheckForm = { display_name: string; when: AgentCheckMoment; command: string; pace: "batch" | "file"; files: string; steps: "edit" | "command" | "all"; shared: boolean; timeout_ms?: number; matcher?: string; /** The moment and steps the matcher was written for. */ matches?: string; edge?: "start" | "end" };
const matchedBy = ({ when, steps }: Pick<CheckForm, "when" | "steps">) => when === "before-step" ? `${when}/${steps}` : when;
/** It was given no name, and goes by its command. */
const unnamed = (row: Pick<AgentCheckRow, "display_name" | "command">) => row.display_name === checkName(row.command);
export const blankForm = (): CheckForm => ({ display_name: "", when: "after-changes", command: "", pace: "batch", files: "", steps: "edit", shared: false });
export const formOf = (row: AgentCheckRow): CheckForm => ({ display_name: unnamed(row) ? "" : row.display_name, when: row.when, command: row.command, pace: row.pace ?? "batch", files: (row.files ?? []).join(" "), steps: row.steps ?? "edit",
  shared: row.origin === "repository", ...(row.timeout_ms === undefined ? {} : { timeout_ms: row.timeout_ms }), ...(row.matcher ? { matcher: row.matcher, matches: matchedBy({ when: row.when, steps: row.steps ?? "edit" }) } : {}), ...(row.edge ? { edge: row.edge } : {}) });
/** What the form asks to keep. An ending typed without its dot gets one, and a whole file name is left to be refused; what a moment has no use for is left out. */
export function checkFromForm(form: CheckForm): AgentCheckInput {
  const files = [...new Set(form.files.split(/[\s,，、]+/u).filter(Boolean).map(ending => ending.replace(/^\*/u, "")).map(ending => ending.includes(".") ? ending : `.${ending}`))];
  return { display_name: form.display_name.trim(), when: form.when, command: form.command.trim(), ...(form.when === "after-changes" ? { pace: form.pace, ...(files.length ? { files } : {}) } : {}), ...(form.when === "before-step" ? { steps: form.steps } : {}),
    ...(form.timeout_ms === undefined ? {} : { timeout_ms: form.timeout_ms }), ...(form.edge && form.when === "conversation" ? { edge: form.edge } : {}),
    // A hook taken from a file keeps the tools it names for as long as it is about the same steps: kept past that, it could match none of the new ones and never run.
    ...(form.matcher && form.matches === matchedBy(form) ? { matcher: form.matcher } : {}) };
}

export interface ChecksScreen {
  readonly view: AgentChecksView;
  readonly open?: string;
  /** The check being changed, or `new`. */
  readonly editing?: string;
  readonly form?: CheckForm;
  /** The check whose scripts are shown. */
  readonly scripts?: string;
  /** What a run by hand is doing or came to: of a row by its id, or of the form. While it goes on the rest of the list can be used. */
  readonly tried?: { readonly of: string; readonly when: AgentCheckMoment; readonly last?: AgentCheckLast };
  readonly picked: ReadonlySet<string>;
  readonly busy: boolean;
  /** A refusal of what was just asked, said where it was asked. */
  readonly refused?: string;
}

const act = (name: string, value = "") => ({ "data-checks-act": name, ...(value ? { "data-checks-of": value } : {}) });
const command = (value: string, attrs = "") => `<code class="checks-code" translate="no"${attrs}>${escapeHtml(value)}</code>`;
/** What the AI may change though the check runs it, and what it may not touch for the check's sake. */
const looseOf = (row: AgentCheckRow) => [row.loose?.length ? text("workbench.checks.loose", { files: format.list.text([...row.loose]) }) : "", row.whole?.length ? text("workbench.checks.whole", { files: format.list.text([...row.whole]) }) : ""].map(said => said && `<p class="checks-loose">${said}</p>`).join("");
const scriptsOf = (row: AgentCheckRow) => (row.scripts ?? []).map(script => `<figure class="checks-script"><figcaption translate="no">${escapeHtml(script.path)}</figcaption><pre translate="no">${escapeHtml(script.text)}</pre>${script.omitted ? `<p>${text("workbench.checks.script-omitted", { count: script.omitted })}</p>` : ""}</figure>`).join("");
const seeScripts = (row: AgentCheckRow, shown: boolean) => row.scripts?.length ? renderButton({ label: word(shown ? "workbench.checks.hide-script" : "workbench.checks.see-script"), variant: "ghost", attrs: { ...act("scripts", row.check_id), "data-framed-control": `scripts:${row.check_id}`, "aria-expanded": shown } }) : "";

function triedWords(tried: ChecksScreen["tried"], of: string): string {
  if (tried?.of !== of) return "";
  const { last } = tried;
  if (!last) return `<span class="checks-said" role="status">${text("workbench.checks.last.running")}</span>${renderButton({ label: word("workbench.checks.stop-try"), variant: "secondary", attrs: act("stop-try") })}`;
  const seconds = format.number(Math.round((last.ms ?? 0) / 100) / 10);
  const said = last.state === "passed" ? word("workbench.checks.tried.passed", { seconds }) : last.state === "stopped-step" ? word("workbench.checks.tried.stops") : last.state === "not-run" ? checkReasonText(last.reason)
    : last.exit_code === undefined ? word("workbench.checks.last.failed") : word(tried.when === "before-step" ? "workbench.checks.tried.let-by" : "workbench.checks.tried.failed", { code: last.exit_code });
  return `<span class="checks-said" role="status" data-checks-tried data-tone="${last.state === "passed" || last.state === "stopped-step" ? "success" : "danger"}">${escapeHtml(said)}</span>`;
}
const tryButton = (screen: ChecksScreen, of: string) => screen.view.folder.read_only || screen.tried?.of === of && !screen.tried.last ? "" : renderButton({ label: word("workbench.checks.try"), variant: "secondary", disabled: screen.busy || Boolean(screen.tried && !screen.tried.last), attrs: act("try", of) });

const choices = (name: string, label: string, items: readonly (readonly [value: string, label: string])[], chosen: string) =>
  `<div class="checks-choices" role="radiogroup" aria-label="${escapeHtml(label)}">${items.map(([value, said]) => renderChoice({ role: "radio", label: said, selected: value === chosen, attrs: { ...act("choose", `${name}=${value}`), tabindex: value === chosen ? 0 : -1 } })).join("")}</div>`;

/** One form for a new check and for changing one: a command is enough, the rest has its defaults. */
function renderForm(screen: ChecksScreen): string {
  const form = screen.form!, isNew = screen.editing === "new", { read_only } = screen.view.folder;
  const line = (label: string, body: string, note: string | readonly string[], forId = "") => `<div class="checks-field">${forId ? `<label for="${forId}">${escapeHtml(label)}</label>` : `<span>${escapeHtml(label)}</span>`}<div>${body}${[note].flat().filter(Boolean).map(said => `<p>${escapeHtml(said)}</p>`).join("")}</div></div>`;
  const input = (name: keyof CheckForm, placeholder: string, mono = false) => renderInput({ id: `checks-${name}`, value: String(form[name] ?? ""), placeholder, attrs: { "data-checks-field": name, autocomplete: "off", spellcheck: "false", ...(mono ? { translate: "no", class: "mw-input checks-mono" } : {}) } });
  const said = screen.tried?.of === "form" && screen.tried.last?.output && screen.tried.last.state !== "passed" ? command(screen.tried.last.output, " data-checks-tried") : "";
  return `<form class="checks-form" data-checks-form novalidate>
    ${line(word("workbench.checks.form.command"), renderTextarea({ id: "checks-command", value: form.command, placeholder: word("workbench.checks.form.command-example"), rows: Math.min(8, form.command.split("\n").length), className: "checks-mono checks-lines", attrs: { "data-checks-field": "command", autocomplete: "off", spellcheck: "false", translate: "no" } }), form.when === "after-changes" && form.pace === "file" ? word("workbench.checks.form.file-note", { file: "{file}" }) : "", "checks-command")}
    ${line(word("workbench.checks.form.name"), input("display_name", word("workbench.checks.form.name-blank")), "", "checks-display_name")}
    ${line(word("workbench.checks.form.when"), choices("when", word("workbench.checks.form.when"), (["before-step", "after-changes", "step-failed", "conversation", "stopped"] as const).map(when => [when, checkMomentWords(when)] as const), form.when), word(WORDS.moment_note[form.when]))}
    ${form.when === "after-changes" ? line(word("workbench.checks.form.files"), input("files", word("workbench.checks.form.files-blank"), true), "", "checks-files")
      + line(word("workbench.checks.form.pace"), choices("pace", word("workbench.checks.form.pace"), [["batch", word("workbench.checks.pace.batch")], ["file", word("workbench.checks.pace.file")]], form.pace), form.pace === "batch" ? word("workbench.checks.form.batch-note") : "") : ""}
    ${form.when === "conversation" ? line(word("workbench.checks.form.edge"), choices("edge", word("workbench.checks.form.edge"), [["", word("workbench.checks.edge.both")], ["start", word("workbench.checks.edge.start")], ["end", word("workbench.checks.edge.end")]], form.edge ?? ""), "") : ""}
    ${form.when === "before-step" ? line(word("workbench.checks.form.steps"), choices("steps", word("workbench.checks.form.steps"), (["edit", "command", "all"] as const).map(steps => [steps, word(WORDS.steps[steps])] as const), form.steps), [form.matcher && form.matches === matchedBy(form) && stepsWords(form) !== word(WORDS.steps[form.steps]) ? stepsWords(form) : "", word("workbench.checks.form.steps-note")]) : ""}
    ${line(word("workbench.checks.form.who"), read_only ? "" : choices("shared", word("workbench.checks.form.who"), [["", word("workbench.checks.form.only-me")], ["yes", word("workbench.checks.form.team")]], form.shared ? "yes" : ""), read_only ? word("workbench.checks.form.read-only-note") : form.shared ? word("workbench.checks.form.team-note") : word("workbench.checks.form.only-me-note"))}
    ${said}
    ${screen.refused ? `<p class="mw-field__error" role="alert">${escapeHtml(screen.refused)}</p>` : ""}
    <div class="checks-actions">${renderButton({ label: word(isNew ? "workbench.checks.add" : "common.control.save"), type: "submit", variant: "primary", disabled: screen.busy })}
      ${tryButton(screen, "form")}${triedWords(screen.tried, "form")}
      <span class="checks-gap"></span>${renderButton({ label: word("common.control.cancel"), variant: "ghost", attrs: act("cancel") })}</div>
  </form>`;
}

function renderDetail(row: AgentCheckRow, screen: ChecksScreen): string {
  const { last } = row, shown = screen.scripts === row.check_id, changeable = !row.unread && (row.origin === "own" || !screen.view.folder.read_only);
  const facts: (readonly [string, string])[] = [
    ...(row.when === "after-changes" ? [[word("workbench.checks.detail.files"), filesWords(row)] as const] : []),
    ...(row.when === "before-step" ? [[word("workbench.checks.detail.steps"), stepsWords(row)] as const] : []),
    ...(row.when === "step-failed" && row.matcher ? [[word("workbench.checks.detail.matcher"), row.matcher] as const] : []),
    [word("workbench.checks.detail.where"), word(screen.view.sandboxed ? "workbench.checks.detail.sandboxed" : "workbench.checks.detail.unsandboxed", { folder: screen.view.folder.name })],
    ...(row.timeout_ms === undefined ? [] : [[word("workbench.checks.detail.limit"), limitWords(row)] as const]),
    ...(last ? [[word("workbench.checks.detail.last"), [checkLastWords({ when: row.when, last, on: true }).label, last.ms === undefined ? "" : word("workbench.checks.detail.took", { seconds: format.number(Math.round(last.ms / 100) / 10) })].filter(Boolean).join(" · ")] as const] : []),
  ];
  return `<div class="checks-detail">${command(row.command)}${row.problem ? renderNote({ text: word(WORDS.problem[row.problem.code], row.problem.args), tone: "warning" }) : ""}
    ${last?.output && last.state !== "passed" ? command(last.output, " data-tone=\"danger\"") : ""}
    <dl>${facts.map(([name, value]) => `<dt>${escapeHtml(name)}</dt><dd>${escapeHtml(value)}</dd>`).join("")}</dl>${looseOf(row)}${shown ? scriptsOf(row) : ""}
    ${screen.refused ? `<p class="mw-field__error" role="alert">${escapeHtml(screen.refused)}</p>` : ""}
    <div class="checks-actions">${row.problem || !changeable ? "" : renderButton({ label: word("workbench.checks.change"), variant: "secondary", attrs: act("edit", row.check_id) })}
      ${row.problem ? "" : tryButton(screen, row.check_id)}${seeScripts(row, shown)}${triedWords(screen.tried, row.check_id)}
      <span class="checks-gap"></span>${changeable ? renderButton({ label: word("common.control.delete"), variant: "ghost", disabled: screen.busy, attrs: act("remove", row.check_id) }) : ""}</div></div>`;
}

function renderRow(row: AgentCheckRow, screen: ChecksScreen): string {
  const last = checkLastWords(row), editing = screen.editing === row.check_id;
  return renderObjectRow({ name: row.display_name, hint: whenWords(row), state: { label: last.label, tone: last.tone }, open: screen.open === row.check_id || editing, attrs: { "data-check": row.check_id }, className: "checks-row",
    action: row.problem || row.was ? "" : renderSwitch({ checked: row.on, disabled: screen.busy, attrs: { "data-checks-switch": row.check_id, "aria-label": row.display_name } }), body: editing ? renderForm(screen) : renderDetail(row, screen) });
}

/** A check that was given no name goes by its command, which stands in full right under it: it is not said twice. */
const named = (row: AgentCheckRow) => unnamed(row) ? "" : `<b>${escapeHtml(row.display_name)}</b>`;
const asked = (row: AgentCheckRow, scripts: string | undefined, head = `${named(row)}<span>${escapeHtml(whenWords(row))}</span>`, after = "") => `<li>${head || row.scripts?.length ? `<div class="checks-asked">${head}<i class="checks-gap"></i>${seeScripts(row, scripts === row.check_id)}</div>` : ""}${command(row.command)}${looseOf(row)}${scripts === row.check_id ? scriptsOf(row) : ""}${after}</li>`;

/** What of a check is another than it was, besides its command: each as it was and as it is now. */
function changesOf(was: AgentCheckInput, now: AgentCheckRow): readonly (readonly [name: string, was: string, now: string])[] {
  const steps = now.when === "before-step" && stepsWords(was) !== stepsWords(now);
  return ([
    [word("workbench.checks.form.when"), whenWords(was), whenWords(now)],
    ...(now.when === "after-changes" ? [[word("workbench.checks.detail.files"), filesWords(was), filesWords(now)] as const] : []),
    ...(steps ? [[word("workbench.checks.detail.steps"), stepsWords(was), stepsWords(now)] as const] : [[word("workbench.checks.detail.matcher"), matcherWords(was), matcherWords(now)] as const]),
    [word("workbench.checks.detail.limit"), limitWords(was), limitWords(now)],
  ] as const).filter(([, before, after]) => before !== after);
}

/**
 * The one question about a repository's checks, in the settings and in a conversation: every command in full, and nothing runs until it is answered.
 * `look`: there is a list to go through them one by one.
 */
export function renderRepositoryAsk(input: { readonly rows: readonly AgentCheckRow[]; readonly scripts?: string; readonly busy: boolean; readonly look: boolean; readonly sandboxed?: boolean; readonly refused?: string }): string {
  const { rows, scripts, busy } = input, changed = rows.filter(row => row.was !== undefined), fresh = rows.filter(row => row.was === undefined), only = !fresh.length;
  const title = only ? changed.length === 1 ? word(changed[0]!.was!.command === changed[0]!.command ? "workbench.checks.ask.changed-one-set" : "workbench.checks.ask.changed-one", { name: changed[0]!.display_name }) : word("workbench.checks.ask.changed", { count: changed.length }) : word("workbench.checks.ask.new", { count: rows.length });
  const difference = (row: AgentCheckRow) => row.was === undefined ? asked(row, scripts) : `<li><div class="checks-asked">${named(row)}<span>${escapeHtml(whenWords(row))}</span><i class="checks-gap"></i>${seeScripts(row, scripts === row.check_id)}</div>
    ${row.was.command === row.command ? command(row.command) : `<div class="checks-code" translate="no"><del>${escapeHtml(row.was.command)}</del><ins>${escapeHtml(row.command)}</ins></div>`}
    ${changesOf(row.was, row).length ? `<dl class="checks-changes">${changesOf(row.was, row).map(([name, before, after]) => `<dt>${escapeHtml(name)}</dt><dd><del>${escapeHtml(before)}</del> <ins>${escapeHtml(after)}</ins></dd>`).join("")}</dl>` : ""}${looseOf(row)}${scripts === row.check_id ? scriptsOf(row) : ""}</li>`;
  return `<section class="checks-ask" data-checks-ask aria-labelledby="checks-ask-title"><header data-framed-area-head><h3 id="checks-ask-title">${escapeHtml(title)}</h3><p>${text(only ? "workbench.checks.ask.changed-note" : "workbench.checks.ask.new-note")}</p>${input.sandboxed === false ? renderNote({ text: word("workbench.checks.no-sandbox"), tone: "warning" }) : ""}</header>
    <ul data-framed-scroll tabindex="-1">${[...changed, ...fresh].map(difference).join("")}</ul>${input.refused ? `<p class="mw-field__error" role="alert">${escapeHtml(input.refused)}</p>` : ""}
    <div class="checks-actions" data-framed-area-foot>${renderButton({ label: word(only ? "workbench.checks.ask.run-new" : rows.length === 1 ? "workbench.checks.ask.on-one" : "workbench.checks.ask.on-all"), variant: "primary", disabled: busy, attrs: { ...act("decide", "all"), "data-framed-control": "decide:all" } })}
      ${only || rows.length === 1 || !input.look ? "" : renderButton({ label: word("workbench.checks.ask.look"), variant: "secondary", disabled: busy, attrs: { ...act("decide", "some"), "data-framed-control": "decide:some" } })}
      <span class="checks-gap"></span>${renderButton({ label: word(only ? "workbench.checks.ask.stay-off" : "workbench.checks.ask.not-now"), variant: "ghost", disabled: busy, attrs: { ...act("decide", "none"), "data-framed-control": "decide:none" } })}</div></section>`;
}

/** A step one of the person's own checks could not judge, in a conversation: it stays undone until they say how to go on. */
export function renderHeldStep(row: AgentHeldCheck, { busy, refused }: { readonly busy: boolean; readonly refused?: string }): string {
  return `<section class="checks-ask" aria-labelledby="checks-ask-title"><header data-framed-area-head><h3 id="checks-ask-title">${text("workbench.checks.held.title", { name: row.display_name })}</h3><p>${text("workbench.checks.held.note", { reason: checkReasonText(row.reason) })}</p></header>
    <div data-framed-scroll>${command(row.output ?? row.command)}</div>${refused ? `<p class="mw-field__error" role="alert">${escapeHtml(refused)}</p>` : ""}
    <div class="checks-actions" data-framed-area-foot>${renderButton({ label: word("workbench.checks.held.again"), variant: "primary", disabled: busy, attrs: { "data-framed-control": "again" } })}${renderButton({ label: word("workbench.checks.held.turn-off"), variant: "secondary", disabled: busy, attrs: { "data-framed-control": "skip" } })}</div></section>`;
}

/** Said in place of the card while what the round had changed is checked. */
export const renderCatchingUp = (): string => `<section class="checks-ask"><p role="status">${text("workbench.checks.ask.catching-up")}</p></section>`;

function renderImport(screen: ChecksScreen): string {
  const rows = screen.view.importable!, usable = rows.filter(row => !row.problem), chosen = usable.filter(row => screen.picked.has(row.check_id)).length;
  // One that cannot be used says why instead of when: the moment it was written for is not one of ours.
  const head = (row: AgentCheckRow) => row.problem ? named(row) : `${renderCheckbox({ label: unnamed(row) ? whenWords(row) : row.display_name, checked: screen.picked.has(row.check_id), attrs: { "data-checks-pick": row.check_id } })}${unnamed(row) ? "" : `<span>${escapeHtml(whenWords(row))}</span>`}`;
  return `<section class="checks-ask" aria-labelledby="checks-import-title"><header><h3 id="checks-import-title">${text("workbench.checks.import.title")}</h3><p>${text("workbench.checks.import.note")}</p></header>
    <ul>${rows.map(row => asked(row, screen.scripts, head(row), row.problem ? renderNote({ text: word(WORDS.problem[row.problem.code], row.problem.args), tone: "warning" }) : "")).join("")}</ul>
    <div class="checks-actions">${usable.length ? renderButton({ label: chosen ? word("workbench.checks.import.bring", { count: chosen }) : word("workbench.checks.import.pick"), variant: "primary", disabled: screen.busy || !chosen, attrs: act("take", "picked") }) : ""}<span class="checks-gap"></span>${renderButton({ label: word("workbench.checks.import.leave"), variant: "ghost", disabled: screen.busy, attrs: act("take", "none") })}</div></section>`;
}

/** Which of the project's folders the list is of: a choice where there are several. */
const renderFolder = (folders: readonly AgentCheckFolder[], chosen: string | undefined): string => folders.length > 1 ? `<div class="checks-folder">${renderSelect({ id: "checks-folder", attrs: { "data-checks-folder": true, "aria-label": word("workbench.checks.folder") },
  optionsHtml: folders.map(folder => `<option value="${escapeHtml(folder.workspace_id)}"${folder.workspace_id === chosen ? " selected" : ""}>${escapeHtml(folder.read_only ? word("workbench.checks.folder-read-only", { name: folder.name }) : folder.name)}</option>`).join("") })}</div>`
  : folders[0] ? `<p class="checks-folder">${text("workbench.checks.folder")} · ${escapeHtml(folders[0].read_only ? word("workbench.checks.folder-read-only", { name: folders[0].name }) : folders[0].name)}</p>` : "";

/** A folder whose list could not be read: the others can still be gone to, and this one asked for again. */
export const renderChecksUnread = (folders: readonly AgentCheckFolder[], chosen: string | undefined, why: string): string =>
  `${renderFolder(folders, chosen)}<p role="alert">${escapeHtml(why)}</p><div class="checks-actions">${renderButton({ label: word("common.control.retry"), variant: "secondary", attrs: act("retry") })}</div>`;

/** The whole list of one folder. */
export function renderChecksList(screen: ChecksScreen): string {
  const { view } = screen, own = view.checks.filter(row => row.origin === "own"), theirs = view.checks.filter(row => row.origin === "repository"), unseen = theirs.filter(row => row.unseen), settled = theirs.filter(row => !row.unseen);
  const group = (label: string, rows: readonly AgentCheckRow[]) => rows.length ? `<h3 class="mw-settings-subhead">${escapeHtml(label)}</h3>${rows.map(row => renderRow(row, screen)).join("")}` : "";
  const nothing = !view.checks.length && screen.editing !== "new", { broken } = view, holds = view.checks.some(row => row.unread && row.when === "before-step");
  return `${renderFolder(view.folders, view.folder.workspace_id)}
    ${view.sandboxed ? "" : `${renderNote({ text: word("workbench.checks.no-sandbox"), tone: "warning" })}<div class="checks-actions">${renderButton({ label: word("workbench.checks.command-settings"), variant: "secondary", href: COMMAND_SETTINGS })}</div>`}
    ${broken ? `${renderNote({ text: broken.line === undefined ? word(holds ? "workbench.checks.broken-holds" : "workbench.checks.broken") : word(holds ? "workbench.checks.broken-line-holds" : "workbench.checks.broken-line", { line: broken.line }), tone: "warning" })}${broken.text === undefined ? "" : command(broken.text)}` : ""}
    ${unseen.length ? renderRepositoryAsk({ rows: unseen, busy: screen.busy, look: true, ...(screen.scripts ? { scripts: screen.scripts } : {}) }) : ""}${view.importable?.length ? renderImport(screen) : ""}
    ${screen.editing === "new" ? renderForm(screen) : ""}
    ${nothing ? renderEmpty({ title: word("workbench.checks.empty"), body: word("workbench.checks.empty-note") }) : group(word("workbench.checks.mine"), own) + group(word("workbench.checks.repository"), settled)}
    ${view.suggested?.length && screen.editing !== "new" ? `<h3 class="mw-settings-subhead">${text("workbench.checks.suggested")}</h3>${view.suggested.map(one => renderSettingRow({ name: word(WORDS.suggest[one.kind]), detail: `<span class="checks-mono" translate="no">${escapeHtml(one.command)}</span> · ${escapeHtml(whenWords({ display_name: "", when: "after-changes", command: one.command }))}`, control: renderButton({ label: word("workbench.checks.add"), variant: "secondary", disabled: screen.busy, attrs: act("suggest", one.command) }) })).join("")}` : ""}`;
}
/** Where the person says how commands may run on this computer, and may let them run without a sandbox. */
const COMMAND_SETTINGS = "/settings/authorizations";

/** The button beside the title, which is not there while a new one is written. */
export const checksAddButton = (hidden: boolean) => hidden ? "" : `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-checks-act="new">${icon("plus")}<span data-slot="button-label">${text("workbench.checks.new")}</span></button>`;

/** What the settings page holds until the list is read; the program fills it. */
export function renderChecksSection(projectPrefix: string, at: { readonly folder?: string; /** The check to open. */ readonly open?: string } = {}): string {
  return renderSettingsSection({
    title: word("workbench.checks.title"), id: "checks-title", className: "checks",
    attrs: { "data-checks": true, "data-prefix": projectPrefix, "data-folder": at.folder || undefined, "data-open": at.open || undefined },
    action: `<span data-checks-new></span>`,
    lead: `<p class="mw-settings-section__note">${text("workbench.checks.note")}</p>`,
    body: `<div data-checks-list><p role="status">${text("workbench.checks.loading")}</p></div>`,
  });
}
