import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentDelegationPreparation } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { exactParameterView } from "../settings/exact-parameters.js";
import { scopeViews } from "../settings/scope.js";
import type { createChoosers } from "./choosers.js";
import { el } from "./stage.js";
import type { ReadText, Session, Review, Problem } from "./types.js";

type Permission = { work: AssistantWork; review?: Review };
interface Snapshot {
  current: AgentDelegationPreparation;
  automatic: AgentDelegationPreparation | null;
  preview: AgentDelegationPreparation | null;
}
type OpenPermission = (trigger: HTMLElement, work: AssistantWork, review?: Review, signal?: AbortSignal) => Promise<boolean>;
interface Options {
  readText: ReadText;
  reload: () => Promise<void>;
  getWork: () => AssistantWork | null;
  session: Session;
  choices: ReturnType<typeof createChoosers>;
  island: HTMLElement;
}

export function createPermissions({ readText, reload, getWork, session, choices, island }: Options) {

  // Archive ends the work grant. A restore is only a read until the person saves a new work grant.
  const needsPermission = () => !!session.view?.archived_permission_ended && session.view.work.work_id === session.curId;
  const requirement = () => {
    const work = getWork();
    if (!work || !needsPermission()) return null;
    return { text: readText("workbench.assistant-workspace.renew"), label: readText("workbench.assistant-workspace.confirm"),
      run: () => { void openSubtaskPermission(document.activeElement instanceof HTMLElement ? document.activeElement : island, work); } };
  };
  let openSubtaskPermission: OpenPermission = async () => false;
  const permissionDialog = island.querySelector<HTMLDialogElement>("[data-assistant-permission-dialog]");
  if (permissionDialog) {
    const form = permissionDialog.querySelector("form")!, scope = form.querySelector<HTMLElement>("[data-permission-scope]")!;
    const save = form.querySelector<HTMLButtonElement>("[data-permission-save]")!, error = form.querySelector<HTMLElement>("[data-permission-error]")!;
    const status = form.querySelector<HTMLElement>("[data-permission-status]")!;
    let permissionResult: ((changed: boolean) => void) | undefined, permissionAbort: (() => void) | undefined, permissionChanged = false;
    let openPermission: Permission | null, snapshot: Snapshot | null, readVersion = 0, busy = false, selection: string[] | null = null;
    const { scopeList, targetId } = scopeViews(el);
    const MODE_WORD = {
      "read-only": "workbench.authorization.read-only",
      confirm: "workbench.authorization.confirm",
      automatic: "workbench.authorization.automatic",
    };
    const MODE_NOTE = {
      "read-only": "workbench.authorization.read-only-note",
      confirm: "workbench.authorization.confirm-note",
      automatic: "workbench.authorization.automatic-note",
    };
    const fields = form.elements as HTMLFormControlsCollection & { mode: RadioNodeList; lifetime: RadioNodeList };
    const mode = () => fields.mode.value as keyof typeof MODE_WORD, lifetime = () => fields.lifetime.value;
    const choice = () => snapshot?.automatic?.candidates?.[0];
    const present = (value: string | NonNullable<NonNullable<AgentDelegationPreparation["candidates"][number]["operations"]>[number]["title_text"]>) => typeof value === "string" ? value : globalThis.say.text(value as Parameters<typeof globalThis.say.text>[0]);
    const selected = () => selection ?? choice()?.operations?.map(row => row.key) ?? [];
    const route = (at: Permission) => ("/projects/" + encodeURIComponent(at.work.scope.project_id))
      + "/api/assistant/works/" + encodeURIComponent(at.work.work_id) + "/permission";
    const bodyAt = (at: Permission): Record<string, string> => ({ lifetime: lifetime(), ...(at.review ? { review_id: at.review.review_id, version: at.review.version } : {}) });
    const problemAt = (failure: unknown) => { molisWorkRequest.show(error, failure); error.hidden = false; };
    function renderScope() {
      const allowed = choice(), auto = mode() === "automatic";
      const enabled = allowed?.state === "ready";
      form.querySelector<HTMLInputElement>("[name=mode][value=automatic]")!.disabled = !enabled;
      form.querySelector<HTMLElement>("[data-permission-mode-note]")!.textContent = readText(MODE_NOTE[mode()]);
      form.querySelector<HTMLElement>("[data-permission-lifetime-note]")!.textContent = readText(lifetime() === "work" ? "workbench.authorization.work-end" : "workbench.authorization.ongoing-end");
      form.querySelector<HTMLElement>("[data-permission-work]")!.textContent = openPermission?.work.title ?? "";
      scope.replaceChildren();
      if (auto && enabled) {
        scope.append(el("h4", "", allowed.title));
        if (allowed.provider_title && allowed.provider_title !== allowed.title) scope.append(el("p", "settings-muted", allowed.provider_title));
        if (allowed.exact_parameters) scope.append(exactParameterView(el, allowed.exact_parameters, readText("workbench.authorization.exact-parameters")));
        scope.append(scopeList(allowed.operations ?? [], operation => {
          const field = el("div"), box = document.createElement("input");
          box.type = "checkbox"; box.value = operation.key; box.checked = selected().includes(operation.key);
          const label = el("label", "settings-check");
          label.append(box, document.createTextNode(operation.title_text ? present(operation.title_text) : operation.title));
          field.append(label, scopeList(operation.targets, target => {
            const group = el("div");
            group.append(el("strong", "", target.title_text ? present(target.title_text) : target.title),
              scopeList(target.values, value => value.id ? targetId(value.id, present(value.label)) : el("p", "", present(value.label))));
            return group;
          }));
          return field;
        }));
      } else {
        scope.append(el("p", "", allowed?.reason ?? readText(auto ? "workbench.authorization.choose-review" : mode() === "confirm" ? "workbench.authorization.confirm-scope" : "workbench.authorization.read-only-scope")));
      }
      const current = snapshot?.current.selection;
      if (current && current.revoked_at === null) scope.append(el("p", "settings-muted", readText("workbench.authorization.replace", { mode: readText(MODE_WORD[current.mode]) })));
      if (openPermission?.review) scope.append(el("p", "settings-muted", readText("workbench.authorization.next-round")));
      canSave();
    }
    function canSave() {
      const auto = mode() === "automatic";
      save.disabled = busy || !snapshot || snapshot.current.lifecycle === "ending"
        || auto && (!snapshot.preview?.candidate_digest || choice()?.state !== "ready" || !!choice()!.operations && !selected().length);
    }
    async function load(rebuild = true) {
      const at = openPermission, version = ++readVersion;
      if (!at) return;
      busy = true; canSave(); error.hidden = true;
      status.textContent = readText("workbench.authorization.loading");
      const fields = bodyAt(at);
      try {
        const data = rebuild ? await molisWorkRequest<Snapshot>(route(at) + "?" + new URLSearchParams(fields))
          : { ...snapshot!, ...await molisWorkRequest<Pick<Snapshot, "preview">>(route(at), { method: "POST", body: { ...fields, kind: "preview", selected: selection } }) };
        if (at !== openPermission || version !== readVersion) return;
        if (!rebuild) {
          const shown = choice()!, keys = new Set(selection);
          const picked = { ...shown, operations: shown.operations!.filter(row => keys.has(row.key)) };
          if (snapshot!.current.storage_version !== data.preview!.storage_version
            || JSON.stringify(picked) !== JSON.stringify(data.preview!.candidates[0])) {
            selection = []; await load(); return;
          }
        }
        snapshot = data;
        status.textContent = snapshot.current.lifecycle === "ending" ? readText("workbench.authorization.ending") : "";
        if (rebuild) {
          if (selection?.length && choice()?.operations) { renderScope(); await load(false); return; }
          renderScope();
        }
      } catch (failure) {
        if (at !== openPermission || version !== readVersion) return;
        snapshot = null; renderScope(); status.textContent = ""; problemAt(failure);
      } finally { if (at === openPermission && version === readVersion) { busy = false; canSave(); } }
    }
    form.addEventListener("change", event => {
      const target = event.target as HTMLInputElement;
      if (target.name === "mode") renderScope();
      else if (target.name === "lifetime") void load();
      else if (scope.contains(target)) {
        const checked = new Set(selected());
        if (target.checked) checked.add(target.value); else checked.delete(target.value);
        selection = choice()!.operations!.map(row => row.key).filter(key => checked.has(key));
        if (selection.length) void load(false); else { ++readVersion; busy = false; status.textContent = ""; canSave(); }
      }
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const at = openPermission, current = snapshot;
      if (!at || !current || save.disabled) return;
      const modeValue = mode();
      const digest = modeValue === "automatic" ? current.preview!.candidate_digest : current.current.candidate_digest;
      const payload = { ...bodyAt(at), mode: modeValue, expected_version: current.current.storage_version, candidate_digest: digest, selected: selected() };
      busy = true; canSave(); status.textContent = readText("workbench.authorization.saving"); error.hidden = true;
      try {
        await molisWorkRequest(route(at), { method: "POST", body: payload });
        permissionChanged = true; window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
        if (at === openPermission) { status.textContent = readText("workbench.authorization.saved"); save.disabled = true; }
        if (getWork()?.work_id === at.work.work_id) await reload().catch(() => undefined);
      } catch (failure) {
        if (at !== openPermission) return;
        status.textContent = ""; problemAt(failure);
        busy = false; canSave();
        if ((failure as Problem).status === 409) { await load(); if (at === openPermission) problemAt(failure); }
      }
    });
    permissionDialog.addEventListener("click", event => { if ((event.target as Element).closest<HTMLElement>("[data-dialog-close]")) permissionDialog.close(); });
    permissionDialog.addEventListener("close", () => { openPermission = null; ++readVersion; snapshot = null; permissionAbort?.(); permissionResult?.(permissionChanged); permissionResult = undefined; });
    openSubtaskPermission = (trigger, work, review, signal) => {
      if (permissionDialog.open || signal?.aborted || work.executor.kind !== "assistant" || work.archived || work.reply_target) return Promise.resolve(false);
      openPermission = { work, review }; permissionChanged = false;
      busy = false; snapshot = null; selection = null; form.reset();
      if (review) form.querySelector<HTMLInputElement>("[name=mode][value=automatic]")!.checked = true;
      const close = () => permissionDialog.close();
      signal?.addEventListener('abort', close, { once: true });
      permissionAbort = () => { signal?.removeEventListener('abort', close); if (trigger?.isConnected && !signal?.aborted) trigger.focus({ preventScroll: true }); };
      const result = new Promise<boolean>(resolve => { permissionResult = resolve; });
      renderScope(); permissionDialog.showModal(); void load();
      return result;
    };
    island.addEventListener("click", event => {
      const button = (event.target as Element).closest<HTMLElement>("[data-assistant-permission-open]");
      if (!button) return;
      const work = getWork();
      if (!work || work.executor.kind !== "assistant" || work.archived || work.reply_target) return;
      const reviewId = button.dataset.assistantPermissionOpen;
      const review = reviewId ? session.view?.reviews?.find(row => row.review_id === reviewId) : undefined;
      if (reviewId && !review) return;
      void openSubtaskPermission(button, work, review);
    });
  }
  const paintPermissionSummary = (work: AssistantWork | null) => {
    const suggestion = island.querySelector<HTMLElement>("[data-assistant-automation]");
    if (suggestion) {
      const projectId = work ? work.scope.project_id : choices.selectedPartition();
      const available = Boolean(projectId) && projectId !== PERSONAL_SPACE_PROJECT_ID;
      suggestion.dataset.automationOpen = available ? projectId : "";
      suggestion.hidden = !available;
    }
    const permission = island.querySelector<HTMLElement>("[data-assistant-permission-summary]");
    if (permission) permission.hidden = !work || work.executor.kind !== "assistant" || work.archived || Boolean(work.reply_target);
  };

  return { openSubtaskPermission, paintPermissionSummary, requirement, needsPermission };
}
