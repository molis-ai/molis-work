import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  AssistantWork, AssistantExecutorOffer, AssistantCharacterRef, AssistantCharacter,
} from "@molis-ai/molis-work-contracts/services/assistant";
import { CHARACTERS_CLIENT_PATH } from "../../characters/client-path.js";
import type { ReadText, Host, Session, Selection, View, Api } from "./types.js";

interface Options {
  host: Host;
  adoptView: (id: string, view: View) => boolean;
  showWorkError: (id: string, error: unknown) => void;
  showError: (error: unknown) => void;
  readText: ReadText;
  island: HTMLElement;
  targeting: Selection;
  getWork: () => AssistantWork | null;
  api: Api;
  paintSum: () => void;
  paintAim: (sync?: boolean) => void;
  sendToOpen: () => boolean;
  paintSendTo: () => void;
  session: Session;
}

export function createChoosers({
  host, adoptView, showWorkError, showError, readText, island, targeting, getWork, api, paintSum, paintAim,
  sendToOpen, paintSendTo, session,
}: Options) {
  let executors: AssistantExecutorOffer[] = [], executorRequest = 0, executorsFor: string | null = null, executorsReady = false, executorsLoaded = Promise.resolve();

  const selectedPartition = () => getWork()?.scope.project_id ?? ((session.curEvent || targeting.nextScope === "project") && session.project ? session.project.id : personalSpaceId);
  const partitionApi = <T>(partition: string, endpoint: string) => api<T>("", "GET", undefined, "/projects/" + encodeURIComponent(partition) + "/api/assistant/" + endpoint);
  const executorOffer = (id: string) => executors.find((one) => one.plugin_id === id && !one.problem) || null;
  const executorsHere = () => executors.some((one) => !one.problem);
  const loadExecutors = () => {
    const targetId = selectedPartition(), request = ++executorRequest;
    executors = [];
    executorsFor = targetId;
    executorsReady = false;
    const promise = partitionApi<{ executors: AssistantExecutorOffer[] }>(targetId, "executors").catch(() => null).then((result) => {
      if (request !== executorRequest) return;
      if (!result) { if (executorsFor === targetId) executorsFor = null; executorsReady = false; host.onExecutors?.(targetId, null); return; }
      executors = result.executors || [];
      executorsReady = true;
      if (targeting.nextExec !== "assistant" && !executorOffer(targeting.nextExec)) { targeting.nextExec = "assistant"; targeting.nextMode = ""; }
      paintAim(); paintSum();
      host.onExecutors?.(targetId, executors);
    });
    executorsLoaded = promise;
    return promise;
  };
  const ensureExecutors = (force = false) => force || executorsFor !== selectedPartition() ? loadExecutors() : executorsLoaded;
  const onExecutorPluginsChanged = (event: Event) => {
    const gone = (event as CustomEvent<{ gone?: string[] }>).detail?.gone || [];
    if (gone.length && session.project && executorsFor === session.project.id) {
      executors = executors.filter((one) => !gone.includes(one.plugin_id));
      if (targeting.nextExec !== "assistant" && !executorOffer(targeting.nextExec)) { targeting.nextExec = "assistant"; targeting.nextMode = ""; }
      paintAim(); paintSum();
      host.onExecutors?.(session.project.id, executors);
    }
    if (session.project && selectedPartition() === session.project.id) {
      executorsFor = null;
      executorsReady = false;
      void loadExecutors();
    }
  };
  document.addEventListener("molis-work:plugins-changed", onExecutorPluginsChanged);
  const executorChoices = () => [{ id: "assistant", label: readText("workbench.assistant-choosers.default-assistant"), hint: readText("workbench.assistant-choosers.assistant-hint") }].concat(executors.filter((one) => !one.problem)
    .map((one) => ({ id: one.plugin_id, label: one.title, hint: readText("workbench.assistant-choosers.plugin-executor-hint") })));
  const modeOffer = () => { const work = getWork(); return executorOffer(work ? work.executor.kind === "plugin" ? work.executor.plugin_id : "" : targeting.nextExec); };
  const modeRows = (offer: AssistantExecutorOffer) => offer.modes.map((mode) => ({ id: mode.id, label: mode.title, mode: true }));
  /** A new plugin work's first round, or an open work's next one: the session's own setting, the same one its page shows. */
  async function applyMode(id: string) {
    const work = getWork();
    if (!work) { targeting.nextMode = id; paintAim(); paintSum(); return; }
    try {
      const next = await api("/works/" + encodeURIComponent(work.work_id) + "/mode", "POST", { mode: id });
      adoptView(work.work_id, next);
      const offer = executorOffer(next.work.executor.kind === "plugin" ? next.work.executor.plugin_id : work.executor.kind === "plugin" ? work.executor.plugin_id : ""); if (offer) window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: work.work_id, capability_id: offer.capability_ids["session.update"], session_id: next.work.executor.kind === "plugin" ? next.work.executor.session_id : undefined } }));
    }
    catch (error) { showWorkError(work.work_id, error); }
  }
  // Which role carries the next round: the work's own choice, or one made here that the next Send brings along (a stable choice,
  // { ref, title, character_id }; the Host pins its version). The picker uses the role catalog of the selected partition.

  const roleKey = (ref?: AssistantCharacterRef ) => !ref ? "" : ref.kind === "personal" ? "personal:" + ref.character_id : "project:" + ref.member_id;
  const chosenCharacter = () => { const work = getWork(); return work ? (targeting.pendingChar !== undefined ? targeting.pendingChar : work.character || null) : targeting.nextChar; };
  const allowsCharacter = () => { const work = getWork(); return work ? work.executor.kind !== "plugin" : targeting.nextExec === "assistant"; };
  const roleTarget = () => JSON.stringify([session.curId, selectedPartition(), session.curEvent, targeting.nextExec]);
  const roleButtonLabel = () => getWork()?.character_selection_required && targeting.pendingChar === undefined ? readText("workbench.assistant-dock.which-character-carries")
    : chosenCharacter()?.title || readText("workbench.assistant-island.role");
  const openRolePicker = () => {
    const at = roleTarget();
    const open = () => {
      if (!island.isConnected || !allowsCharacter() || at !== roleTarget()) return;
      const work = getWork(), required = work?.character_selection_required && targeting.pendingChar === undefined;
      island.dispatchEvent(new CustomEvent("molis-work:task-role-picker", { bubbles: true, detail: {
        target: at, project_id: selectedPartition(), required, new_work: !work, role_tools: roleTools,
        selection: required ? undefined : chosenCharacter()?.ref ?? (work ? null : targeting.nextChar),
      } }));
    };
    if (globalThis.molisWorkbenchPluginFactories?.characters) { open(); return; }
    const path = CHARACTERS_CLIENT_PATH;
    const held = document.querySelector<HTMLScriptElement>('script[src="' + path + '"]');
    const script = held || document.createElement("script");
    script.addEventListener("load", open, { once: true });
    script.addEventListener("error", () => { script.remove(); showError(new Error(readText("workbench.characters.request-failed"))); }, { once: true });
    if (!held) { script.src = path; script.dataset.charactersClient = ""; document.head.append(script); }
  };
  island.addEventListener("molis-work:task-role-picked", (event) => {
    const result = (event as CustomEvent<{ target: string; character?: AssistantCharacter | null; reset?: boolean }>).detail;
    if (result?.target !== roleTarget()) return;
    characterCache.clear();
    if ("character" in result) {
      if (getWork()) targeting.pendingChar = result.character; else targeting.nextChar = result.character;
    } else if (result.reset && !getWork()) targeting.nextChar = undefined;
    else return;
    paintAim(); paintSum();
  });
  // The tools of the role a chosen Character runs as, as the Host reported them with the catalog.
  let roleTools: readonly string[] = [];
  const roleChoices = (catalog: CharacterRoleCatalog) => {
    if (!catalog) return [];
    const rows = catalog.in_project
      ? catalog.members.map((one) => ({ ...one, ref: { kind: "project" as const, member_id: one.role.current.member_id }, character_id: one.role.current.original.character_id }))
      : catalog.originals.map((one) => ({ ...one, character_id: one.ref.character_id }));
    return rows.map((one) => ({ ref: one.ref, title: one.title, character_id: one.character_id,
      available: one.availability.available && (one.host_tools === null || one.host_tools.every(tool => roleTools.includes(tool))) }));
  };
  // The conversation menu holds one directory read per work (or scope for a new one) for up to a minute.
  const characterCache = new Map<string, { at: number; choices: ReturnType<typeof roleChoices> | null }>();
  const characterChoices = () => {
    const work = getWork(), scope = selectedPartition(), key = work?.work_id || scope || "", held = characterCache.get(key);
    if (held && Date.now() - held.at < 60000) return held.choices;
    characterCache.set(key, { at: Date.now(), choices: held ? held.choices : null });
    const path = "/api/assistant/characters" + (work ? "?work=" + encodeURIComponent(work.work_id) : "");
    api<{ catalog: CharacterRoleCatalog; role_tools: string[] }>("", "GET", undefined, (scope ? "/projects/" + encodeURIComponent(scope) : "") + path).then((res) => {
      roleTools = res.role_tools;
      characterCache.set(key, { at: Date.now(), choices: roleChoices(res.catalog) }); paintSum(); paintAim(); if (sendToOpen()) paintSendTo();
    }).catch(() => { characterCache.set(key, { at: Date.now(), choices: [] }); });
    return held ? held.choices : null;
  };
  const asChosen = (one?: AssistantCharacter ) => one ? { ref: one.ref, title: one.title, character_id: one.character_id } : null;
  const projectExecutors = () => executorsReady && executorsFor && session.project && executorsFor === session.project.id ? executors : null;
  const resetChoosers = () => {
    executors = []; executorRequest++; executorsFor = null; executorsReady = false; executorsLoaded = Promise.resolve();
    characterCache.clear();
  };
  const disposeChoosers = () => {
    executorRequest++; executorsFor = null; executorsReady = false;
    document.removeEventListener("molis-work:plugins-changed", onExecutorPluginsChanged);
  };

  return { executorsHere, executorOffer, ensureExecutors, selectedPartition, modeOffer, modeRows, executorChoices, roleButtonLabel, get executors() { return executors; }, openRolePicker, applyMode, allowsCharacter, roleKey, partitionApi, chosenCharacter, characterChoices, asChosen, resetChoosers, projectExecutors, disposeChoosers };
}
