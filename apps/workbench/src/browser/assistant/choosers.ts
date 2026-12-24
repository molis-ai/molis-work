import { roleRows, taskRoles } from "../characters/common.js";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/character-refs";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  AssistantWork, AssistantExecutorOffer, AssistantCharacterRef, AssistantCharacter,
} from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryConversation } from "@molis-ai/molis-work-contracts/services/memory";
import { workApiPath } from "./stage.js";
import { CHARACTERS_CLIENT_PATH } from "../../client-directory.js";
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
  session: Session;
}

export function createChoosers({
  host, adoptView, showWorkError, showError, readText, island, targeting, getWork, api, paintSum, paintAim,
  session,
}: Options) {
  let executors: AssistantExecutorOffer[] = [], executorRequest = 0, executorsFor: string | null = null, executorsReady = false, executorsLoaded = Promise.resolve();

  const selectedPartition = () => getWork()?.scope.project_id ?? ((session.curEvent || targeting.nextScope === "project") && session.project ? session.project.id : personalSpaceId);
  const partitionApi = <T>(partition: string, endpoint: string) => api<T>("", "GET", undefined, "/projects/" + encodeURIComponent(partition) + "/api/assistant/" + endpoint);
  const executorOffer = (id: string) => executors.find((one) => one.plugin_id === id && !one.problem) || null;
  const executorIssue = () => {
    if (targeting.nextExec === "assistant" || executorOffer(targeting.nextExec)) return "";
    if (executorsReady) return readText("workbench.assistant-choosers.selected-unavailable");
    return readText(executorsFor ? "workbench.assistant-choosers.checking" : "workbench.assistant-choosers.unconfirmed");
  };
  const loadExecutors = () => {
    const targetId = selectedPartition(), request = ++executorRequest;
    executors = [];
    executorsFor = targetId;
    executorsReady = false;
    const promise = partitionApi<{ executors: AssistantExecutorOffer[] }>(targetId, "executors").catch(() => null).then((result) => {
      if (request !== executorRequest) return;
      if (result) {
        executors = result.executors;
        executorsReady = true;
      } else executorsFor = null;
      paintAim(); paintSum();
      host.onExecutors?.(targetId, result && executors);
    });
    executorsLoaded = promise;
    return promise;
  };
  const ensureExecutors = (force = false) => force || executorsFor !== selectedPartition() ? loadExecutors() : executorsLoaded;
  // The dialog is mounted outside this island. Its directory belongs to the work that opened it.
  let picker: AbortController | undefined;
  const closeRolePicker = () => { picker?.abort(); picker = undefined; };
  const onExecutorPluginsChanged = (event: Event) => {
    closeRolePicker();
    const gone = (event as CustomEvent<{ gone?: string[] }>).detail?.gone || [];
    if (gone.length && session.project && executorsFor === session.project.id) {
      executors = executors.filter((one) => !gone.includes(one.plugin_id));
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
  // A refresh can withdraw an offer but only the person changes the recipient.
  // Sending still binds the original id at the Host, which knows its current availability.
  const executorChoices = () => {
    const rows: { id: string; label: string; hint: string; disabled?: boolean }[] = [
      { id: "assistant", label: readText("workbench.assistant-choosers.default-assistant"), hint: readText("workbench.assistant-choosers.assistant-hint") },
      ...executors.filter(one => !one.problem).map(one => ({ id: one.plugin_id, label: one.title, hint: readText("workbench.assistant-choosers.plugin-executor-hint") })),
    ];
    const issue = executorIssue();
    if (issue) rows.push({ id: targeting.nextExec, label: issue, hint: executors.find(one => one.plugin_id === targeting.nextExec)?.problem || issue, disabled: true });
    return rows;
  };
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

  const roleKey = (ref?: AssistantCharacterRef ) => !ref ? "" : characterRefKey(ref);
  const chosenCharacter = () => { const work = getWork(); return work ? (targeting.pendingChar !== undefined ? targeting.pendingChar : work.character || null) : targeting.nextChar; };
  /** 无痕 of the conversation in front, or of the one the next message starts. Undefined: it has no such choice, or it is not read yet. */
  const conversation = (): MemoryConversation | undefined => getWork() ? session.view?.work.work_id === session.curId ? session.view.conversation : undefined : targeting.nextConversation ?? { incognito: false, no_earlier: false };
  const keepConversation = async (choice: MemoryConversation) => {
    const work = getWork();
    if (work) adoptView(work.work_id, await api(workApiPath(work.work_id, "/conversation"), "POST", choice));
    else targeting.nextConversation = choice.incognito ? choice : undefined;
    paintAim(); paintSum();
  };
  const allowsCharacter = () => { const work = getWork(); return work ? work.executor.kind !== "plugin" : targeting.nextExec === "assistant"; };
  const roleTarget = () => JSON.stringify([session.curId, selectedPartition(), session.curEvent, targeting.nextExec]);
  const roleButtonLabel = () => getWork()?.character_selection_required && targeting.pendingChar === undefined ? readText("workbench.assistant-dock.which-character-carries")
    : chosenCharacter()?.title || readText("workbench.assistant-island.role");
  const openRolePicker = () => {
    closeRolePicker();
    const { signal } = picker = new AbortController();
    const at = roleTarget();
    const open = () => {
      if (signal.aborted || !island.isConnected || !allowsCharacter() || at !== roleTarget()) return;
      const work = getWork(), scope = selectedPartition(), required = work?.character_selection_required && targeting.pendingChar === undefined;
      island.dispatchEvent(new CustomEvent("molis-work:task-role-picker", { bubbles: true, detail: {
        target: at, project_id: scope === personalSpaceId ? null : scope, work_id: work?.work_id,
        required, new_work: !work, signal,
        selection: required ? undefined : chosenCharacter()?.ref ?? (work ? null : targeting.nextChar),
      } }));
    };
    if (globalThis.molisWorkbenchPluginFactories?.characters) { open(); return; }
    const path = CHARACTERS_CLIENT_PATH;
    const held = document.querySelector<HTMLScriptElement>('script[src="' + path + '"]');
    const script = held || document.createElement("script");
    const failed = () => {
      script.remove();
      if (!signal.aborted) showError(new Error(readText("workbench.characters.request-failed")));
    };
    // A loaded script stays in the document. Release the other listener with its old island.
    script.addEventListener("load", () => { script.removeEventListener("error", failed); open(); }, { once: true });
    script.addEventListener("error", failed, { once: true });
    if (!held) { script.src = path; script.dataset.charactersClient = ""; document.head.append(script); }
  };
  island.addEventListener("molis-work:task-role-picked", (event) => {
    const result = (event as CustomEvent<{ target: string; character?: AssistantCharacter | null; reset?: boolean }>).detail;
    if (result?.target !== roleTarget()) return;
    if ("character" in result) {
      if (getWork()) targeting.pendingChar = result.character; else targeting.nextChar = result.character;
    } else if (result.reset && !getWork()) targeting.nextChar = undefined;
    else return;
    paintAim(); paintSum();
  });
  /**
   * The roles the 「发给」 menu lists beside the conversations: the person's own, and a plugin's role only while it is the one in use. Every
   * plugin's role is in the role picker; here they would push the conversations out of reach. The open menu owns its read. No previous
   * conversation or grant supplies a role.
   */
  const characterChoices = async (signal: AbortSignal) => {
    const { catalog, role_tools } = await taskRoles(selectedPartition(), getWork()?.work_id, AbortSignal.any([signal, session.signal]));
    if (!catalog) return [];
    const rows = roleRows(catalog, catalog.in_project ? "project" : "personal");
    const using = roleKey(chosenCharacter()?.ref);
    return rows.filter(one => (one.ref.kind !== "plugin" || roleKey(one.ref) === using) && one.availability.available && (one.host_tools === null || one.host_tools.every(tool => role_tools.includes(tool))))
      .map(({ ref, title, character_id }): AssistantCharacter => ({ ref, title, character_id }));
  };
  const projectExecutors = () => executorsReady && executorsFor && session.project && executorsFor === session.project.id ? executors : null;
  const resetChoosers = () => {
    executors = []; executorRequest++; executorsFor = null; executorsReady = false; executorsLoaded = Promise.resolve();
  };
  const disposeChoosers = () => {
    closeRolePicker();
    executorRequest++; executorsFor = null; executorsReady = false;
    document.removeEventListener("molis-work:plugins-changed", onExecutorPluginsChanged);
  };

  return { conversation, keepConversation, executorIssue, executorOffer, ensureExecutors, selectedPartition, modeOffer, modeRows, executorChoices, roleButtonLabel, get executors() { return executors; }, openRolePicker, closeRolePicker, applyMode, allowsCharacter, roleKey, partitionApi, chosenCharacter, characterChoices, resetChoosers, projectExecutors, disposeChoosers };
}
