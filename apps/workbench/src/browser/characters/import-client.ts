import { ASSISTANT_HAND_EVENT, type AssistantHandTo, type AssistantNamed } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiTerminalEvent, UiTerminalView } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  el,
  type CharacterRecord,
  type CharacterRequest,
  type ImportSnapshot,
  type Part,
  type SnapshotFile,
  type SnapshotSkill,
} from "./common.js";

/* ───────── Snapshot file previews & diff ───────── */

type FileOwner = { candidate_id: string } | { character_id: string };
interface FileResult { encoding: string; content: string; bytes: number }

function detailBlock(title: string, content: string): HTMLDetailsElement {
  const box = el("details");
  box.append(el("summary", title), el("pre", content));
  return box;
}

function filePreview(request: CharacterRequest, file: SnapshotFile, skill: SnapshotSkill, owner: FileOwner): HTMLDetailsElement {
  const uiText = globalThis.t;
  const box = detailBlock(uiText.text("workbench.characters.attachment-size", { path: file.path, bytes: file.bytes ?? 0 }), uiText.text("workbench.characters.read-file"));
  let loaded = false;
  box.addEventListener("toggle", async () => {
    const pre = box.querySelector("pre");
    if (!box.open || loaded || !pre) return;
    loaded = true;
    pre.textContent = uiText.text("workbench.characters.loading");
    try {
      const path = "candidate_id" in owner ? "/imports/file" : "/originals/" + encodeURIComponent(owner.character_id) + "/file";
      const result = await request<FileResult>("POST", path, { ...owner, skill_id: skill.id, path: file.path });
      pre.translate = result.encoding !== "utf8";
      pre.textContent = result.encoding === "utf8" ? result.content : uiText.text("workbench.characters.binary-kept", { bytes: result.bytes });
    } catch (error) {
      molisWorkRequest.show(pre, error, uiText.text("workbench.characters.request-failed"));
      loaded = false;
    }
  });
  return box;
}

function appendSnapshotFiles(request: CharacterRequest, target: HTMLElement, snapshot: ImportSnapshot, owner: FileOwner): void {
  const uiText = globalThis.t;
  for (const rule of snapshot.rules) {
    target.append(detailBlock(
      uiText.text(rule.scope === "project"
        ? (rule.condition ? "workbench.characters.conditional-project" : "workbench.characters.project-path")
        : (rule.condition ? "workbench.characters.conditional-global" : "workbench.characters.global-path"), { path: rule.path }),
      rule.content,
    ));
  }
  for (const skill of snapshot.skills) {
    const box = el("details");
    box.append(el("summary", uiText.text(skill.compatibility === "portable" ? "workbench.characters.portable-file-count" : "workbench.characters.native-file-count", { name: skill.name, count: skill.files.length })));
    for (const file of skill.files) box.append(filePreview(request, file, skill, owner));
    target.append(box);
  }
}

function snapshotDiff(before: ImportSnapshot | undefined, after: ImportSnapshot): string {
  if (!before) return "";
  const rows = (snapshot: ImportSnapshot): Map<string, string> => new Map<string, string>([
    ...snapshot.rules.map((rule): [string, string] => ["rule:" + rule.path, rule.content]),
    ...snapshot.skills.map((skill): [string, string] => ["skill:" + skill.path, JSON.stringify(skill.files)]),
  ]);
  const a = rows(before), b = rows(after);
  let added = 0, changed = 0, removed = 0;
  for (const [name, value] of b) {
    if (!a.has(name)) added++;
    else if (a.get(name) !== value) changed++;
  }
  for (const name of a.keys()) if (!b.has(name)) removed++;
  return globalThis.t.text("workbench.characters.source-changes", { added, changed, removed });
}

/* ───────── Import & native run dialogs ───────── */

/** What the Character page lends the import and run dialogs. */
export interface ImportHost {
  q: Part;
  runtimeNames: Record<string, string>;
  request: CharacterRequest;
  current: () => CharacterRecord | undefined;
  /** What @ calls this role: a member of this project, or an original only the personal space has. */
  named: () => AssistantNamed & { personal?: true };
  load: (afterWrite?: "after-write") => Promise<boolean>;
  select: (id: string | null, focus?: boolean) => void;
  act: (action: () => Promise<unknown>) => Promise<void>;
  save: () => Promise<CharacterRecord | null>;
  dirty: () => boolean;
  note: (text: string) => void;
  failure: (error: unknown) => void;
}

export interface ImportClient {
  render(record: CharacterRecord | null): void;
  open(update: boolean): void;
}

interface Candidate { candidate_id: string; label: string; executable: string | null; snapshot: ImportSnapshot; warnings: string[] }
interface Selection { rule_paths: string[]; skill_ids: string[] }
interface RunRecord { run_id: string; panel_id: string; created_at: string; character_id: string; status: "starting" | "dispatched" | "failed"; status_message: string | null }
interface Execution { workspaces: Array<{ workspace_id: string; canonical_path: string }>; notice: string; executable: boolean }

function warningsOf(warnings: string[]): HTMLDetailsElement {
  const box = el("details");
  box.append(el("summary", globalThis.t.text("workbench.characters.scan-notes", { count: warnings.length })));
  for (const warning of warnings) box.append(el("p", warning));
  return box;
}

/** Import from a local Agent, the source of an imported Character, and running the saved role. */
class ImportView {
  private readonly q: Part;
  private readonly dialog: HTMLDialogElement;
  private readonly preview: HTMLElement;
  private readonly runDialog: HTMLDialogElement;
  private candidate: Candidate | null = null;
  private scanned?: { runtime: string; config: string; project: string };
  private editing: CharacterRecord | null = null;
  private pending = false;
  private selection: Selection = { rule_paths: [], skill_ids: [] };
  private execution: Execution | null = null;
  private readonly tasks = new Map<string, { task: string; workspace_id: string }>();
  private readonly launches = new Map<string, { request_id: string; busy: boolean }>();
  private runTicket = 0;
  private shownCharacter = "";
  private snapshot?: ImportSnapshot;

  constructor(private readonly host: ImportHost) {
    this.q = host.q;
    this.dialog = this.q<HTMLDialogElement>("import-dialog");
    this.preview = this.q("import-preview");
    this.runDialog = this.q<HTMLDialogElement>("run-dialog");
    this.bind();
  }

  private bind(): void {
    const { host, q } = this;
    q("rescan").onclick = () => this.open(true);
    q("scan").onclick = () => void this.scan();
    q("import-runtime").addEventListener("change", () => this.count());
    for (const field of ["import-config", "import-project"]) q(field).addEventListener("input", () => this.count());
    q("import-close").onclick = () => { if (!this.pending) this.dialog.close(); };
    this.dialog.addEventListener("cancel", event => { if (this.pending) event.preventDefault(); });
    q("import-confirm").onclick = () => void this.importSelected();
    q("use").onclick = () => void host.act(() => this.prepareRun());
    q("run-close").onclick = () => this.runDialog.close();
    const keep = () => { this.tasks.set(this.shownCharacter, this.task()); this.launchButton(); q("run-notice").textContent = ""; };
    q("run-task").addEventListener("input", keep);
    q("run-workspace").addEventListener("change", keep);
    q("run-internal").onclick = () => this.runInternal();
    q("run-native").onclick = () => void this.runNative();
  }

  private location() {
    return {
      runtime: this.q<HTMLSelectElement>("import-runtime").value,
      config: this.q<HTMLInputElement>("import-config").value.trim(),
      project: this.q<HTMLInputElement>("import-project").value.trim(),
    };
  }

  private count(): boolean {
    const { runtime, config, project } = this.location();
    const current = this.scanned?.runtime === runtime && this.scanned.config === config && this.scanned.project === project;
    this.q("sources").hidden = this.preview.hidden = this.q("import-notice").hidden = !current;
    this.q("import-changed").hidden = current;
    const confirm = this.q<HTMLButtonElement>("import-confirm"), { rule_paths, skill_ids } = this.selection;
    confirm.disabled = !current || this.pending || !this.candidate || !(rule_paths.length + skill_ids.length);
    confirm.textContent = globalThis.t.text(this.editing ? "workbench.characters.update-counts" : "workbench.characters.import-counts",
      current && this.candidate ? { rules: rule_paths.length, skills: skill_ids.length } : { rules: 0, skills: 0 });
    return !confirm.disabled;
  }

  private addRow(name: string, path: string, kind: keyof Selection, key: string, description: string, body: HTMLElement): void {
    const row = el("section", undefined, "characters-import-item"), label = el("label"), check = el("input");
    check.type = "checkbox"; check.className = "mw-check"; check.checked = this.selection[kind].includes(key);
    check.onchange = () => {
      this.selection[kind] = check.checked ? [...this.selection[kind], key] : this.selection[kind].filter(x => x !== key);
      this.count();
    };
    label.append(check, el("span", name));
    row.append(label, el("small", path), el("small", description), body);
    this.preview.append(row);
  }

  private selectionButtons(snapshot: ImportSnapshot): HTMLElement {
    const uiText = globalThis.t;
    const actions = el("div", undefined, "characters-actions");
    const choices: Array<[string, boolean]> = [[uiText.text("workbench.characters.select-all"), false], [uiText.text("workbench.characters.select-portable"), true]];
    for (const [label, onlyPortable] of choices) {
      const button = el("button", label, "mw-btn mw-btn--ghost");
      button.type = "button";
      button.onclick = () => {
        this.selection = { rule_paths: snapshot.rules.map(r => r.path), skill_ids: snapshot.skills.filter(s => !onlyPortable || s.compatibility === "portable").map(s => s.id) };
        this.renderPreview();
      };
      actions.append(button);
    }
    return actions;
  }

  private renderPreview(): void {
    const uiText = globalThis.t, { preview, candidate } = this;
    preview.replaceChildren();
    if (!candidate) { this.count(); return; }
    const snapshot = candidate.snapshot;
    preview.append(el("h3", candidate.label), el("p", uiText.text(candidate.executable ? "workbench.characters.found-cli" : "workbench.characters.config-no-cli", { path: snapshot.config_root }), "characters-hint"));
    if (candidate.warnings.length) preview.append(warningsOf(candidate.warnings));
    if (this.editing) preview.append(el("p", snapshotDiff(this.editing.import_snapshot, snapshot), "characters-hint"));
    preview.append(this.selectionButtons(snapshot));
    for (const rule of snapshot.rules) {
      this.addRow(uiText.text(rule.scope === "project" ? "workbench.characters.project-rule" : "workbench.characters.global-rule", { name: rule.path.split("/").pop() ?? rule.path }), rule.path, "rule_paths", rule.path, rule.condition || uiText.text("workbench.characters.always-applies"), detailBlock(uiText.text("workbench.characters.full-read"), rule.content));
    }
    for (const skill of snapshot.skills) {
      const body = el("details");
      body.append(el("summary", uiText.text("workbench.characters.preview-files", { count: skill.files.length })));
      for (const file of skill.files) body.append(filePreview(this.host.request, file, skill, { candidate_id: candidate.candidate_id }));
      this.addRow(skill.name, skill.path, "skill_ids", skill.id, skill.description + " · " + (skill.compatibility === "portable" ? uiText.text("workbench.characters.portable-skill") : skill.reason || uiText.text("workbench.characters.needs-native")), body);
    }
    this.count();
  }

  private choose(item: Candidate): void {
    this.candidate = item;
    const saved = this.editing?.import_snapshot;
    this.selection = {
      rule_paths: item.snapshot.rules.filter(r => !saved || saved.rules.some(old => old.path === r.path)).map(r => r.path),
      skill_ids: item.snapshot.skills.filter(s => !saved || saved.skills.some(old => old.id === s.id)).map(s => s.id),
    };
    for (const button of this.q("sources").children) {
      if (button instanceof HTMLElement) button.setAttribute("aria-pressed", String(button.dataset.id === item.candidate_id));
    }
    this.renderPreview();
  }

  private sourceButton(item: Candidate): HTMLButtonElement {
    const button = el("button", globalThis.t.text("workbench.characters.candidate-counts", { name: item.label, rules: item.snapshot.rules.length, skills: item.snapshot.skills.length }), "mw-btn mw-btn--secondary");
    button.type = "button"; button.dataset.id = item.candidate_id; button.onclick = () => this.choose(item);
    return button;
  }

  private async scan(): Promise<void> {
    if (this.pending) return;
    const uiText = globalThis.t, { q } = this;
    this.scanned = this.location();
    this.pending = true; this.candidate = null; this.preview.replaceChildren(); q("sources").replaceChildren();
    q("import-notice").textContent = uiText.text("workbench.characters.scanning"); q<HTMLButtonElement>("scan").disabled = true; this.count();
    try {
      const { runtime, config, project } = this.scanned;
      if (config && !runtime) throw new Error(uiText.text("workbench.characters.choose-before-config"));
      const { candidates } = await this.host.request<{ candidates: Candidate[] }>("POST", "/imports/discover",
        { ...(runtime ? { runtime_id: runtime } : {}), ...(config ? { config_root: config } : {}), ...(project ? { project_root: project } : {}) });
      for (const item of candidates) q("sources").append(this.sourceButton(item));
      if (candidates.length) this.choose(candidates[0]);
      q("import-notice").textContent = candidates.length ? uiText.text("workbench.characters.import-originals") : uiText.text("workbench.characters.nothing-importable");
    } catch (error) {
      molisWorkRequest.show(q("import-notice"), error, uiText.text("workbench.characters.request-failed"));
    } finally {
      this.pending = false; q<HTMLButtonElement>("scan").disabled = false; this.count();
    }
  }

  open(update: boolean): void {
    const { host, q } = this;
    if (host.dirty()) { host.note(globalThis.t.text("workbench.characters.save-before-rescan")); return; }
    this.editing = update ? (structuredClone(host.current()) ?? null) : null;
    const source = this.editing?.import_snapshot;
    q<HTMLSelectElement>("import-runtime").value = source?.runtime_id || "";
    q<HTMLInputElement>("import-config").value = source?.config_root || "";
    q<HTMLInputElement>("import-project").value = source?.project_root || "";
    this.dialog.showModal(); void this.scan();
  }

  private async importSelected(): Promise<void> {
    const uiText = globalThis.t, { host, q, candidate } = this;
    if (!candidate || !this.count()) return;
    this.pending = true; this.count();
    try {
      const existing = this.editing ? { existing: { character_id: this.editing.character_id } } : {};
      const result = await host.request<{ character: CharacterRecord; replayed?: boolean }>("POST", "/imports", { candidate_id: candidate.candidate_id, selection: this.selection, ...existing });
      this.dialog.close();
      if (!await host.load("after-write")) {
        host.note(uiText.text(result.replayed ? "workbench.characters.import-unchanged" : "workbench.characters.import-stored", { name: result.character.title }));
        return;
      }
      host.select(result.character.character_id);
      host.note(result.replayed ? uiText.text("workbench.characters.already-imported") : uiText.text("workbench.characters.character-saved"));
    } catch (error) {
      molisWorkRequest.show(q("import-notice"), error, uiText.text("workbench.characters.request-failed"));
    } finally {
      this.pending = false; this.count();
    }
  }

  private runButton(item: RunRecord): HTMLButtonElement {
    const uiText = globalThis.t;
    const button = el("button", uiText.text(item.status === "failed" ? "workbench.characters.native-failed-at" : "workbench.characters.native-run-at", { date: { kind: "date", at: item.created_at, style: "datetime-with-seconds" } }), "mw-btn mw-btn--ghost");
    button.type = "button"; button.title = uiText.text("workbench.characters.view-terminal") + (item.status_message ? " · " + item.status_message : "");
    button.onclick = () => { this.q("native-section").hidden = false; window.dispatchEvent(new CustomEvent("molis-work:character-terminal", { detail: { panelId: item.panel_id, attachOnly: true } })); };
    return button;
  }

  private async loadRuns(id: string): Promise<void> {
    const ticket = ++this.runTicket, { host, q } = this;
    const current = () => ticket === this.runTicket && host.current()?.character_id === id;
    try {
      const result = await host.request<{ runs: RunRecord[] }>("GET", "/originals/" + encodeURIComponent(id) + "/runs");
      if (!current()) return;
      const target = q("native-runs");
      target.replaceChildren(); q("native-section").hidden = !result.runs.length;
      for (const item of result.runs) target.append(this.runButton(item));
    } catch (error) { if (current()) host.failure(error); }
  }

  render(record: CharacterRecord | null): void {
    const { q } = this;
    const id = record?.character_id ?? "", snapshot = record?.import_snapshot;
    if (this.shownCharacter === id && this.snapshot === snapshot) return;
    this.snapshot = snapshot;
    if (this.shownCharacter !== id) {
      this.shownCharacter = id;
      this.execution = null;
      if (this.runDialog.open) this.runDialog.close();
      q("native-section").hidden = true;
      q("native-runs").replaceChildren();
      window.dispatchEvent(new CustomEvent("molis-work:character-terminal-reset"));
    }
    q("source-detail").hidden = !snapshot;
    if (record && snapshot) {
      q("source-summary").textContent = globalThis.t.text("workbench.characters.snapshot-summary", { name: this.host.runtimeNames[snapshot.runtime_id], rules: snapshot.rules.length, skills: snapshot.skills.length, date: { kind: "date", at: snapshot.captured_at, style: "datetime-with-seconds" } });
      q("source-files").replaceChildren();
      appendSnapshotFiles(this.host.request, q("source-files"), snapshot, { character_id: record.character_id });
    }
    if (record) void this.loadRuns(id);
    else this.runTicket++;
  }

  private async prepareRun(): Promise<void> {
    const uiText = globalThis.t, { host, q } = this;
    const active = host.current();
    if (active?.state !== "active") throw new Error(uiText.text("workbench.characters.must-enable"));
    const record = host.dirty() ? await host.save() : active;
    if (!record || record.character_id !== active.character_id) return;
    // A launch finishing in the background refreshes history, without changing which role is being opened.
    const current = () => this.shownCharacter === record.character_id && this.snapshot === record.import_snapshot;
    let execution: Execution;
    try {
      execution = await host.request<Execution>("POST", "/execution", { character_id: record.character_id });
      if (!current()) return;
      await host.load();
    } catch (error) {
      if (current()) host.failure(error);
      return;
    }
    if (!current()) return;
    this.execution = execution;
    const kept = this.tasks.get(record.character_id);
    q<HTMLTextAreaElement>("run-task").value = kept?.task ?? "";
    q("run-title").textContent = record.title;
    const workspaces = q<HTMLSelectElement>("run-workspace");
    workspaces.replaceChildren();
    for (const item of execution.workspaces) { const option = el("option", item.canonical_path); option.value = item.workspace_id; workspaces.append(option); }
    if (kept && execution.workspaces.some(item => item.workspace_id === kept.workspace_id)) workspaces.value = kept.workspace_id;
    const snapshot = record.import_snapshot;
    q("native-name").textContent = snapshot ? uiText.text("workbench.characters.local-engine", { name: host.runtimeNames[snapshot.runtime_id] }) : uiText.text("workbench.characters.local-agent");
    q("native-notice").textContent = [execution.notice, ...(execution.executable ? [] : [uiText.text("workbench.characters.no-cli")]), ...(execution.workspaces.length ? [] : [uiText.text("workbench.characters.no-working-directory")])].join(" ");
    // It works with all it was imported with, so one skill that only its own tool can run keeps it there.
    const incompatible = (snapshot?.skills || []).filter(s => s.compatibility !== "portable");
    q("internal-status").textContent = incompatible.length ? uiText.text("workbench.characters.skills-require-native", { count: incompatible.length }) : "";
    q<HTMLButtonElement>("run-internal").disabled = incompatible.length > 0;
    this.launchButton();
    q("run-notice").textContent = "";
    this.runDialog.showModal();
  }

  private task() {
    return { character_id: this.shownCharacter, workspace_id: this.q<HTMLSelectElement>("run-workspace").value, task: this.q<HTMLTextAreaElement>("run-task").value };
  }

  private launchButton(): void {
    const { execution } = this;
    this.q<HTMLButtonElement>("run-native").disabled = !execution?.executable || !execution.workspaces.length
      || (this.launches.size > 0 && this.launches.get(JSON.stringify(this.task()))?.busy === true);
  }

  /** A new conversation of the Assistant's that names this role, with the task as it is written: the person looks it over and sends it. */
  private runInternal(): void {
    const { q, shownCharacter } = this, { personal, ...name } = this.host.named();
    const detail: AssistantHandTo = { name, text: q<HTMLTextAreaElement>("run-task").value, ...(personal ? { personal } : {}) };
    // Not cancelled: no Assistant is on this page.
    if (document.dispatchEvent(new CustomEvent(ASSISTANT_HAND_EVENT, { cancelable: true, detail }))) { q("run-notice").textContent = globalThis.t.text("common.error.unavailable"); return; }
    this.tasks.delete(shownCharacter);
    this.runDialog.close();
  }

  private async runNative(): Promise<void> {
    const uiText = globalThis.t, { host, q, execution } = this;
    const submit = q<HTMLButtonElement>("run-native");
    if (!execution?.executable || submit.disabled) return;
    const request = this.task(), { character_id, task } = request;
    if (!task.trim()) { q("run-notice").textContent = uiText.text("workbench.characters.must-enter-task"); return; }
    // The launch service binds a request to this role, folder and exact task in this project.
    const key = JSON.stringify(request), launch = this.launches.get(key) ?? { request_id: crypto.randomUUID(), busy: false };
    this.launches.set(key, launch);
    const current = () => this.runDialog.open && JSON.stringify(this.task()) === key;
    launch.busy = submit.disabled = true;
    q("run-notice").textContent = "";
    try {
      const result = await host.request<{ run: RunRecord; spawn: unknown; folder_busy?: { text: { owner: string; key: string } | { literal: string }; plugin_text: { owner: string; key: string } | { literal: string } } }>("POST", "/execution/native", { ...request, request_id: launch.request_id });
      if (result.run.status !== "starting") this.launches.delete(key);
      const kept = this.tasks.get(character_id);
      if (result.run.status === "dispatched" && kept?.task === task && kept.workspace_id === request.workspace_id) this.tasks.delete(character_id);
      if (this.shownCharacter === character_id) void this.loadRuns(character_id);
      if (!current()) return;
      if (result.run.status !== "dispatched") {
        q("run-notice").textContent = result.run.status_message || uiText.text(result.run.status === "failed" ? "workbench.characters.error.launch-failed" : "workbench.characters.terminal-connecting");
        return;
      }
      q("native-section").hidden = false;
      window.dispatchEvent(new CustomEvent("molis-work:character-terminal", { detail: result.spawn }));
      this.runDialog.close();
      const busy = result.folder_busy;
      host.note(busy ? globalThis.say.text("literal" in busy.text ? busy.text : { ...busy.text, args: [{ name: "plugin", kind: "text", text: globalThis.say.text(busy.plugin_text) }] }) : uiText.text("workbench.characters.run-in-terminal"));
    } catch (error) {
      if (current()) molisWorkRequest.show(q("run-notice"), error, uiText.text("workbench.characters.request-failed"));
    } finally {
      launch.busy = false;
      if (this.shownCharacter === character_id) this.launchButton();
    }
  }
}

export function characterImportClient(host: ImportHost): ImportClient {
  const view = new ImportView(host);
  return { render: record => view.render(record), open: update => view.open(update) };
}

/* ───────── Native run terminal attachment ───────── */

let pendingObserver: MutationObserver | null = null;
let activeBinding: { host: HTMLElement; dispose(): void } | null = null;

function whenPresent(selector: string, start: () => void): void {
  pendingObserver?.disconnect();
  const host = document.querySelector("[data-characters]") || document.querySelector("[data-tab-workspace]") || document.querySelector("main") || document.body;
  const observer = pendingObserver = new MutationObserver(() => {
    if (!document.querySelector(selector)) return;
    observer.disconnect();
    if (pendingObserver === observer) pendingObserver = null;
    start();
  });
  observer.observe(host, { childList: true, subtree: true });
}

function waitForPageTerminal(): Promise<typeof globalThis.molisPageTerminal | undefined> {
  if ("molisPageTerminal" in globalThis && globalThis.molisPageTerminal) return Promise.resolve(globalThis.molisPageTerminal);
  const existing = document.querySelector<HTMLScriptElement>('script[src$="/desktop/pty-client.js"]');
  const script = existing ?? document.head.appendChild(Object.assign(document.createElement("script"), { src: "/desktop/pty-client.js" }));
  return new Promise(resolve => {
    let settled = false;
    const done = (removeOnFail: boolean) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onError);
      if (removeOnFail && !existing && !globalThis.molisPageTerminal) script.remove();
      resolve(globalThis.molisPageTerminal);
    };
    const onLoad = () => done(true);
    const onError = () => done(true);
    const timer = setTimeout(() => done(false), 5000);
    script.addEventListener("load", onLoad, { once: true });
    script.addEventListener("error", onError, { once: true });
  });
}

export function startCharacterTerminal(): void {
  const uiText = globalThis.t;
  const selector = "[data-characters] [data-character-terminal]";
  const root = document.querySelector<HTMLElement>("[data-characters]");
  const host = root?.querySelector<HTMLElement>("[data-character-terminal]");
  const status = root?.querySelector<HTMLElement>("[data-character-terminal-status]");
  if (!host || !status || !root) {
    if (activeBinding && !activeBinding.host.isConnected) { activeBinding.dispose(); activeBinding = null; }
    whenPresent(selector, startCharacterTerminal);
    return;
  }
  pendingObserver?.disconnect(); pendingObserver = null;
  if (activeBinding?.host === host) return;
  activeBinding?.dispose(); activeBinding = null;

  const controller = new AbortController();
  let active: string | null = null, view: UiTerminalView | undefined, opening = 0;
  const note = (message: string) => { status.textContent = message; };
  const failure = (error: unknown) => molisWorkRequest.show(status, error, uiText.text("workbench.characters.terminal-failed"));
  const release = () => { opening++; view?.dispose(); view = undefined; };
  const dispose = () => { controller.abort(); release(); active = null; if (activeBinding?.host === host) activeBinding = null; };
  const onEvent = (event: UiTerminalEvent) => {
    if (event.type === "spawned") note(event.started || event.attached ? uiText.text("workbench.characters.terminal-native") : uiText.text("workbench.characters.terminal-inactive"));
    else if (event.type === "exit") note(uiText.text("workbench.characters.terminal-exit", { code: event.exitCode }));
    else if (event.type === "disconnected") note(uiText.text("workbench.characters.terminal-reconnect"));
    else if (event.type === "error") failure(event);
  };
  const attach = async (panelId: string) => {
    if (!host.isConnected) { dispose(); return; }
    release(); const ticket = opening; active = panelId;
    note(uiText.text("workbench.characters.terminal-connecting"));
    try {
      const terminal = await waitForPageTerminal();
      if (ticket !== opening || !host.isConnected) return;
      if (!terminal) { note(uiText.text("workbench.characters.terminal-failed")); return; }
      const next = await terminal.mount(host, { panelId, onEvent });
      if (ticket !== opening || !host.isConnected) { next.dispose(); return; }
      view = next; next.focus();
    } catch (error) { if (host.isConnected) failure(error); }
  };
  window.addEventListener("molis-work:character-terminal-reset", () => {
    if (!host.isConnected) { dispose(); return; }
    release(); active = null; note(uiText.text("workbench.characters.terminal-select-run"));
  }, { signal: controller.signal });
  window.addEventListener("molis-work:character-terminal", event => {
    if (!host.isConnected) { dispose(); return; }
    const panelId = (event as CustomEvent<{ panelId?: string }>).detail?.panelId;
    if (panelId) void attach(panelId);
  }, { signal: controller.signal });
  root.querySelector("[data-character-terminal-stop]")?.addEventListener("click", () => {
    if (active && "molisPageTerminal" in globalThis && globalThis.molisPageTerminal) {
      void globalThis.molisPageTerminal.send({ type: "kill", panelId: active }).then(() => note(uiText.text("workbench.characters.terminal-stop-requested"))).catch(failure);
    }
  }, { signal: controller.signal });
  activeBinding = { host, dispose };
}
