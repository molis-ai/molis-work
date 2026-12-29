import { sessionCountIssue, type AskHost } from "./ask.js";
import type { Flow } from "./flow.js";
import { setPaths, toggleGroup } from "./materials.js";
import type { Render } from "./parts.js";
import { carryName } from "./setups.js";
import { folderTaker, keptDrafts, partOpening, type PlanHost } from "./plan.js";
import { directory, invalidateSource, invalidateSourceForEdit, sourceName, type Sessions } from "./selection.js";
import { keepFailure, native, pickedFile, type Saves, type SourceKind, type UploadFile } from "./state.js";
import type { TalkHost } from "./talk.js";
import type { Directories, Uploads, UploadStore } from "./uploads.js";
import type { Welcome } from "./welcome.js";

interface ActionHost extends AskHost, PlanHost, TalkHost {
  frame: HTMLElement;
  app: HTMLElement;
  render: Render;
  flow: Flow;
  skip: ReturnType<Flow["skipAction"]>;
  welcome: Welcome;
  directories: Directories;
  uploads: Uploads;
  store: UploadStore;
  sessions: Sessions;
  saves: Saves;
}

type Runner = (work: () => Promise<unknown> | void, focus?: string) => Promise<void>;
type Changer = (work: () => Promise<unknown> | void) => Promise<void>;

function createSourceActions(host: ActionHost, change: Changer) {
  const { selection, page, flow, directories, uploads, saves, sources } = host;
  const source = (kind: string) => selection.source(kind)!;

  async function removeSource(kind: SourceKind) {
    const one = source(kind);
    invalidateSource(one);
    delete one.metadata; delete one.text; delete one.url;
    one.excluded = []; one.selected = false;
    selection.uploads.delete(kind);
    if (page.adding === kind) page.adding = null;
    await host.store.dropUploadFiles(kind);
  }
  /** The system asks for a folder before anything here changes: whoever closes its chooser is where they were. */
  const bringing = async (kind: SourceKind, asProject: boolean, replace = false) => {
    if (directory(source(kind))) {
      try {
        if (!await directories.authorize(kind, replace)) return;
      } catch {
        page.error = globalThis.t.text("workbench.arrange.folder.access-failed", { name: sourceName(kind) });
        return;
      }
    }
    await change(() => bring(kind, asProject));
  };
  /** What a row of the plus menu brings in, once the system or the person has answered. */
  async function bring(kind: SourceKind, asProject: boolean) {
    const one = source(kind);
    if (kind === "browser") { page.adding = "browser"; one.selected = true; return; }
    if (kind === "mail") {
      if (!sources.mailConnections(one).length) return flow.connectMail();
      one.selected = true; one.service_id ||= sources.mailProvider(one)?.service_id; one.connection_id ||= sources.mailConnections(one)[0]!.connection_id;
      return;
    }
    if (kind === "sessions") { one.selected = !one.selected; return; }
    page.folder = null;
    const others = selection.picked().filter(item => item !== one);
    one.days = others.find(directory)?.days ?? one.days ?? 30;
    directories.point(one);
    await directories.metadata(one);
    if (!asProject && !flow.planAhead() && others.length && !one.metadata?.files.length) {
      one.selected = false;
      page.error = one.error || globalThis.t.text("workbench.arrange.folder.empty", { name: sourceName(kind) });
      return;
    }
    one.selected = true;
    if (asProject || !one.metadata?.files.length) { page.opened = asProject; await saves.save(); await flow.toMaterials(); }
  }
  async function take(kind: "directory" | "files" | "chat", files: UploadFile[], asProject: boolean) {
    try { await uploads.acceptUpload(kind, files); }
    catch (error) {
      if (kind !== "directory") throw error;
      page.folder = { state: "empty", kind, name: files[0]?.path.split("/")[0] ?? "" }; page.at = "materials";
      return;
    }
    if (asProject) { page.opened = true; await saves.save(); await flow.toMaterials(); }
  }
  // File checkboxes stay editable while earlier ticks are saving. Reading waits for the last snapshot.
  let choosing = 0;
  async function saveChoice(edit: () => void, focus?: string) {
    if (page.at !== "materials" || page.busy && !choosing) return;
    edit();
    page.busy = true; page.error = ""; choosing++;
    host.render();
    try { await saves.save(); }
    catch (error) { if (choosing === 1) page.error = keepFailure(error); }
    finally { if (!--choosing) { page.busy = false; host.render(focus); } }
  }
  return { source, removeSource, bringing, take, saveChoice };
}
type SourceActions = ReturnType<typeof createSourceActions>;

function createActionMap(host: ActionHost, run: Runner, { source, bringing }: SourceActions): Record<string, (button: HTMLButtonElement) => Promise<unknown> | void> {
  const { selection, page, progress, render, flow, welcome, directories, uploads, saves } = host;
  return {
    begin: () => run(() => flow.begin()),
    read: () => run(() => flow.onward()),
    talk: () => run(() => flow.onward()),
    answer: () => run(() => flow.answer()),
    decide: () => run(() => flow.decide()),
    again: () => run(() => flow.again()),
    "read-again": () => run(() => flow.readAgain()),
    "say-more": () => { const words = document.querySelector<HTMLTextAreaElement>("#ob-more")?.value.trim(); if (words) return run(() => flow.tell(words)); },
    "plan-again": () => run(() => flow.showPlan()),
    adopt: () => run(async () => {
      const journey = selection.journey;
      // A lost reply can leave this page in selection after the Host has already finished.
      if (journey?.pick && journey.phase === "selecting" && flow.adopting().state === "idle") await saves.save();
      await flow.adopt();
    }),
    "undo-tidy": () => run(() => flow.undoTidy()),
    land: () => flow.land(),
    // While the space is being set up nothing else can be pressed, but this can: it is said on that very step.
    skip: () => host.skip.duringSetup ? host.skip.run() : run(host.skip.run),
    "empty-project": () => run(flow.skipAction().run),
    "no-folder": () => run(() => flow.withoutFolder()),
    back: () => welcome.at === "appearance" ? (welcome.go("language"), render()) : page.at === "ask" ? (welcome.go("appearance"), render()) : run(() => flow.back()),
    "setups-sort": () => flow.setups.sort(),
    "to-packs": () => run(async () => { page.at = "ask"; }),
    "page-done": () => run(async () => { page.adding = null; source("browser").selected = Boolean(source("browser").text?.trim()); await saves.save(); }, "ob-wish"),
    "sessions-refresh": () => run(async () => {
      if (selection.existing() && sessionCountIssue(host)) await host.sessions.refresh();
    }),
    "sessions-permit": () => run(async () => { await host.sessions.allow(); source("sessions").selected = Boolean(selection.sessions?.allowed); await saves.save(); }),
    "skip-auth": () => run(() => flow.skipMail()),
    "model-settings": () => run(async () => { await saves.flush(); location.assign("/settings/models"); }),
    "load-again": () => run(async () => { page.loadError = ""; await flow.load(); }),
    "other-folder": button => {
      const kind = button.dataset.kind as SourceKind, ahead = flow.planAhead();
      // For a scene the next folder takes this one's place and it goes on; anything else goes back to what is brought.
      if (!ahead) { page.folder = null; page.at = "ask"; }
      if (native && directory(source(kind))) return run(() => bringing(kind, ahead || page.opened, true));
      if (!ahead) render();
      document.getElementById("ob-pick-directory")?.click();
    },
    "folder-again": () => run(() => bringing(page.folder!.kind, page.opened)),
    "more-files": () => { page.shown += 400; render(); },
    "stop-scan": () => { uploads.stop(); directories.stopDirectoryScan(); },
    "continue-scan": button => run(async () => {
      const kind = button.dataset.kind as SourceKind, place = selection.source(kind);
      if (!place?.metadata?.cancelled) return;
      const paused = progress.pausedUploads.get(kind);
      if (paused) await uploads.resume(paused);
      else if (directory(place) && place.selected) await directories.metadata(place, place.metadata.total_entries ?? 0);
      else return;
      await saves.save();
    }),
    resume: () => run(async () => { await saves.flush(); const url = new URL(location.href); url.searchParams.set("journey", selection.config.resume!.id); url.searchParams.delete("oauth"); location.assign(url); }),
    "intro-next": async () => {
      if (welcome.at === "opening") await welcome.leaveOpening(); else welcome.go(welcome.at === "language" ? "appearance" : null);
      render();
    },
  };
}

/** Presses that carry what they are about in their own attributes. */
function handleDatasetPress(
  host: ActionHost,
  run: Runner,
  change: Changer,
  { source, removeSource, bringing, saveChoice }: SourceActions,
  setOpening: (on: boolean) => void,
  button: HTMLButtonElement,
): boolean {
  const { selection, choices, render, flow, directories, saves, sources } = host, { dataset: data } = button;
  if (data.choose) { setOpening("openFolder" in data); document.getElementById("ob-pick-" + data.choose)?.click(); }
  else if (data.bring) {
    const kind = data.bring as SourceKind, asProject = "openFolder" in data;
    void run(() => !asProject && directory(source(kind)) && source(kind).selected
      ? change(() => removeSource(kind)) : bringing(kind, asProject), kind === "browser" ? "ob-page-text" : "ob-wish");
  }
  else if (data.remove) void run(() => change(() => removeSource(data.remove as SourceKind)), "ob-wish");
  else if (data.pack) { const settle = carryName(button); void run(async () => { await flow.setups.kept(); await flow.choosePack(data.pack!); }).then(settle, settle); }
  else if (data.setupOpen !== undefined) flow.setups.open(data.setupOpen);
  else if (data.setupTick !== undefined) flow.setups.tick(data.setupTick.split(" "), button.getAttribute("aria-checked") === "true");
  else if (data.setupTrim) void flow.setups.trim(data.setupTrim);
  else if (data.setupCopy) void flow.setups.copy(data.setupCopy);
  else if (data.setupDelete) void flow.setups.remove(data.setupDelete);
  else if (data.wish) {
    const wish = data.wish;
    void run(() => {
      if (selection.journey!.wish) return;
      selection.journey!.wish = wish; render();
      return flow.begin();
    });
  }
  else if (data.group) void saveChoice(() => toggleGroup(host, data.group!));
  else if (data.secret) void run(() => flow.decideSecret(data.secret!, data.decision as "strip" | "exclude"));
  else if ("mailDays" in data) void run(() => change(() => { const mail = source("mail"); invalidateSource(mail); mail.days = mail.days === 7 ? 30 : 7; }));
  else if ("mailAccount" in data) void run(() => change(() => { const mail = source("mail"), all = sources.mailConnections(mail); invalidateSource(mail); mail.connection_id = all[(all.findIndex(one => one.connection_id === mail.connection_id) + 1) % all.length]!.connection_id; }));
  else if ("folderDays" in data) void run(async () => {
    const ranges = [7, 30, 90, 0], places = selection.picked().filter(directory), next = ranges[(ranges.indexOf(places[0]?.days ?? 30) + 1) % ranges.length]!;
    for (const place of places) { place.days = next; invalidateSource(place); delete place.metadata; place.excluded = []; await directories.metadata(place); }
    await saves.save();
  });
  else if (data.option) {
    const question = host.asking()!.questions.find(one => one.index === Number(data.question))!, at = Number(data.option), reply = host.replies.get(question.index) ?? { indexes: new Set<number>(), words: "" }, had = reply.indexes.has(at);
    if (!question.multiple) { reply.indexes.clear(); reply.words = ""; reply.own = false; }
    if (had) reply.indexes.delete(at); else reply.indexes.add(at);
    host.replies.set(question.index, reply); render();
  }
  else if (data.ownOpen) {
    const at = Number(data.ownOpen), reply = host.replies.get(at) ?? { indexes: new Set<number>(), words: "" };
    reply.own = !reply.own; reply.words = "";
    if (reply.own && !host.asking()!.questions.find(one => one.index === at)!.multiple) reply.indexes.clear();
    host.replies.set(at, reply); render(reply.own ? "ob-own-" + at : undefined);
  }
  else if (data.part) { if (choices.left.has(data.part)) choices.left.delete(data.part); else choices.left.add(data.part); render(button.id); }
  else if (data.draft) { const kept = new Set(keptDrafts(host)); if (!kept.delete(data.draft)) kept.add(data.draft); choices.drafts = kept; render(button.id); }
  else if ("where" in data) void run(() => flow.where());
  else if ("documentsNext" in data) { const all = selection.config.document_takers!; choices.documents = all[(Math.max(0, all.findIndex(one => one.plugin_id === choices.documents)) + 1) % all.length]!.plugin_id; render(); }
  else if ("codeFolder" in data) void run(() => flow.chooseFolder());
  else if ("takeNext" in data) {
    const all = ["", ...selection.config.folder_takers!.map(one => one.plugin_id)], next = all[(all.indexOf(folderTaker(host)) + 1) % all.length]!, part = partOpening(host, next);
    // Handing the folder to a plugin takes it back into the plan.
    if (part) choices.left.delete(part.part_id);
    choices.take = next; render();
  }
  else return false;
  return true;
}

function bindOnboardingKeys({ page, flow, welcome }: Pick<ActionHost, "page" | "flow" | "welcome">): void {
  // Return after a click goes on with the step, as its button says. Whoever came to a button with the keyboard presses that button.
  let pointed = false;
  document.addEventListener("pointerdown", () => { pointed = true; }, true);
  document.addEventListener("keydown", event => {
    const target = event.target as HTMLElement;
    if (event.key === "Tab") pointed = false;
    // keyCode 229 is the Enter that confirms an input-method candidate in WebKit, where isComposing is already false.
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    // In the list being put in order, Enter keeps a name, and Escape leaves it as it was and then the list.
    if (page.sorting && (event.key === "Escape" || event.key === "Enter" && target.dataset.setupName)) {
      event.preventDefault();
      if (!target.dataset.setupName) { flow.setups.sort(); return; }
      if (event.key === "Escape") (target as HTMLInputElement).value = (target as HTMLInputElement).defaultValue;
      target.blur();
      return;
    }
    if (event.key === "Escape" && !document.querySelector(".ob-layer:popover-open")) {
      const back = document.querySelector<HTMLButtonElement>('[data-action="back"]');
      if (back && !target.matches("input, textarea, [contenteditable]")) { event.preventDefault(); back.click(); }
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) { if (event.key !== "Tab") welcome.endTyping(); return; }
    if (welcome.endTyping()) { event.preventDefault(); return; }
    if (target.matches("[contenteditable]")) { event.preventDefault(); target.blur(); return; }
    if (target.matches("button") && !(pointed && !target.closest(".ob-layer"))) return;
    if (target.matches("a, summary, input[type=url], input[type=checkbox], #ob-page-text")) return;
    const next = document.querySelector<HTMLButtonElement>(".ob-continue");
    if (next) event.preventDefault();
    if (next && !next.disabled) next.click();
  });
}

export function bindActions(host: ActionHost) {
  const { selection, page, progress, choices, render, flow, welcome, saves } = host;

  /** One thing at a time: what is pressed runs, its failure is said where the person is, and the page is drawn once it is over. */
  async function run(work: () => Promise<unknown> | void, focus?: string) {
    if (page.busy) return;
    page.busy = true; page.error = "";
    try { await work(); } catch (error) { page.error = keepFailure(error); } finally { page.busy = false; progress.counting = null; render(focus); }
  }
  const change = async (work: () => Promise<unknown> | void) => { await flow.reopen(); await work(); await saves.save(); };
  const sourceOps = createSourceActions(host, change);
  const actions = createActionMap(host, run, sourceOps);

  /** The chooser was opened to go on with the folder, not to add it to what is brought. Past the first step there is no other reason to open it. */
  let opening = false;

  host.frame.addEventListener("click", event => {
    const target = event.target as Element, button = target.closest("button");
    if (welcome.endTyping()) return;
    // The menu closes as its row is taken; the panels the person ticks things in stay.
    if (button?.closest("#ob-sources") && !button.disabled) document.getElementById("ob-sources")?.hidePopover();
    if (!button || button.disabled) return;
    if (button.dataset.action) void actions[button.dataset.action]?.(button);
    else handleDatasetPress(host, run, change, sourceOps, on => { opening = on; }, button);
  });

  const later = () => saves.later(error => { page.error = keepFailure(error); render(); });
  host.frame.addEventListener("input", event => {
    const field = event.target as HTMLElement & { value: string }, journey = selection.journey;
    if (!journey) return;
    if (field.id === "ob-wish") { page.wishEdits++; journey.wish = field.value; if (journey.phase === "selecting") later(); render(); }
    else if (field.dataset.sourceField) {
      const page_ = sourceOps.source("browser"), key = field.dataset.sourceField as "text" | "url";
      invalidateSource(page_); page_[key] = field.value; later();
    }
    else if (field.dataset.own !== undefined) {
      const index = Number(field.dataset.own), question = host.asking()?.questions.find(one => one.index === index), reply = host.replies.get(index) ?? { indexes: new Set<number>(), words: "" };
      reply.words = field.value;
      if (field.value.trim() && question?.type === "choice" && !question.multiple) reply.indexes.clear();
      host.replies.set(index, reply); render();
    }
    else if (field.id === "ob-title-word" || field.id === "ob-first-word") {
      const title = field.id === "ob-title-word", words = field.textContent;
      if (title) choices.title = words;
      else choices.firstTask = words;
      if (journey.pick && journey.phase === "selecting") {
        journey.pick[title ? "title" : "first_task"] = words;
        later();
      }
    }
  });
  // Drawn again only once the words are done, so the caret never moves under the person's fingers.
  host.frame.addEventListener("focusin", event => { const { setupName } = (event.target as HTMLElement).dataset; if (setupName) flow.setups.point(setupName); });
  host.frame.addEventListener("focusout", event => {
    const field = event.target as HTMLInputElement, id = field.dataset?.setupName;
    if (!id) return;
    // An empty name is no name: the one it has is back.
    if (!field.value.trim()) field.value = field.defaultValue;
    else if (field.value.trim() !== field.defaultValue) void flow.setups.rename(id, field.value);
  });
  host.frame.addEventListener("focusout", event => { if ((event.target as Element).matches?.(".ob-token.is-editable")) render(); });
  host.frame.addEventListener("change", event => {
    const field = event.target as HTMLInputElement;
    if (field.dataset.upload) {
      const files = Array.from(field.files ?? [], pickedFile), kind = field.dataset.upload as "directory" | "files" | "chat", asProject = opening || page.at !== "ask";
      opening = false;
      if (files.length) void run(async () => { await flow.reopen(); await sourceOps.take(kind, files, asProject); await saves.save(); }, "ob-wish");
    }
    else if (field.dataset.file) void sourceOps.saveChoice(() => {
      const source = sourceOps.source(field.dataset.file!);
      invalidateSourceForEdit(source); setPaths(source, [field.dataset.path!], field.checked);
    }, field.id);
  });
  host.frame.addEventListener("toggle", event => {
    const list = event.target as HTMLDetailsElement;
    if (list.id === "ob-files" && list.open !== page.listing) { page.listing = list.open; render(); }
  }, true);

  bindOnboardingKeys(host);
  bindDrop(host, (kind, files) => run(async () => { await flow.reopen(); await sourceOps.take(kind, files, false); await saves.save(); }, "ob-wish"));
}

type DropItem = { entry: FileSystemEntry | null; file: File | null };
/**
 * Files and folders dragged onto the first question are taken like the ones picked (BLIND-16). In the web page a folder is the folder source,
 * with its paths kept; the desktop app reads folders where they are, so there its files join the files.
 */
function bindDrop({ frame, page }: Pick<ActionHost, "frame" | "page">, take: (kind: "directory" | "files", files: UploadFile[]) => Promise<void>) {
  const over = (event: DragEvent) => !page.busy && (event.target as Element).closest?.("[data-ob-drop]") && event.dataTransfer?.types.includes("Files");
  window.molisDropZone?.("[data-ob-drop]", on => document.querySelector("[data-ob-drop]")?.toggleAttribute("data-dropping", on));
  frame.addEventListener("dragover", event => { if (over(event)) { event.preventDefault(); event.dataTransfer!.dropEffect = "copy"; } });
  frame.addEventListener("drop", async event => {
    if (!over(event)) return;
    event.preventDefault();
    // The items are read now: the drop's list is gone once this handler waits.
    const items = [...event.dataTransfer!.items].filter(item => item.kind === "file").map((item): DropItem => ({ entry: item.webkitGetAsEntry?.() ?? null, file: item.getAsFile() }));
    const files: UploadFile[] = [], folder: UploadFile[] = [];
    const read = (entry: FileSystemEntry) => new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    const walk = async (entry: FileSystemEntry, into: UploadFile[]): Promise<void> => {
      if (entry.isFile) { into.push({ path: entry.fullPath.replace(/^\//, ""), file: await read(entry) }); return; }
      const reader = (entry as FileSystemDirectoryEntry).createReader(), next = () => new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      for (let batch = await next(); batch.length; batch = await next()) for (const child of batch) await walk(child, into);
    };
    // An item with no entry (a browser that gives none) is still its file.
    for (const { entry, file } of items) {
      if (entry?.isDirectory) await walk(entry, native ? files : folder);
      else if (entry) files.push(pickedFile(await read(entry)));
      else if (file) files.push(pickedFile(file));
    }
    if (folder.length) await take("directory", folder);
    if (files.length) await take("files", files);
  });
}
