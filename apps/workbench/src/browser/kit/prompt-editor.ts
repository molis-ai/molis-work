import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PromptSyncBlock } from "@molis-ai/molis-work-contracts/services/prompts";
import { renderNote } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readText } from "./common.js";

/** The sentence under an edit that stays on this device, as the 「提示词」 page says it. */
const SYNC_NOTE: Record<PromptSyncBlock, string> = {
  path: "workbench.settings-prompts.sync-note-path",
  secret: "workbench.settings-prompts.sync-note-secret",
  too_large: "workbench.settings-prompts.sync-note-too-large",
};

export interface PromptRecordResponse {
  prompt: {
    key: string;
    title: string;
    body: string;
    effective: "default" | "user";
    user?: { revision: number } | null;
    sync_blocked?: PromptSyncBlock;
  };
}

export interface PromptUndoState {
  effective: "default" | "user";
  body: string;
}

interface PromptEditorHooks {
  onSaved: (next: PromptRecordResponse, lastUndo?: PromptUndoState) => void;
  say: (text: string, tone?: "success" | "danger") => void;
}

const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * The prompt editor inside a Capability Pack entry: one textarea edits the whole prompt, as on 能力包 › 提示词. Saving takes
 * effect from the next turn; 恢复默认 brings the default back. Only an empty text is held back, with the way to the default.
 */
export function mountKitPromptEditor(
  container: HTMLElement,
  promptKey: string,
  hooks: PromptEditorHooks,
  initialData?: PromptRecordResponse,
  initialUndo?: PromptUndoState,
): void {
  const token = String(Date.now()) + ":" + Math.random().toString(16).slice(2);
  container.dataset.kitPromptToken = token;
  if (!initialData) container.replaceChildren(el("p", "kit-note mw-loading", readText("workbench.settings-prompts.loading")));

  const request = (path: string, body?: object): Promise<PromptRecordResponse> =>
    page.molisWorkRequest("/api/agent-definitions" + path, body ? { body } : {}) as Promise<PromptRecordResponse>;

  const render = (data: PromptRecordResponse, lastUndo?: PromptUndoState): void => {
    if (!container.isConnected || container.dataset.kitPromptToken !== token) return;
    const { prompt } = data;
    const form = el("div", "kit-prompt-form");
    form.dataset.kitPromptKey = prompt.key;
    const text = el("textarea", "mw-textarea");
    text.rows = Math.min(18, Math.max(5, prompt.body.split("\n").length + 1));
    text.value = prompt.body;
    text.setAttribute("aria-label", readText("workbench.settings-prompts.edit-prompt-title", { title: prompt.title }));
    const errorEl = el("p", "settings-form-error");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    const actions = el("div", "kit-chips");
    const saveBtn = el("button", "mw-btn mw-btn--primary mw-btn--sm", readText("common.control.save"));
    saveBtn.type = "button";
    const resetBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("workbench.settings-prompts.restore-default"));
    resetBtn.type = "button";
    resetBtn.hidden = prompt.effective !== "user";
    actions.append(saveBtn, resetBtn);
    if (lastUndo) {
      const undoBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("common.control.undo"));
      undoBtn.type = "button";
      undoBtn.dataset.kitPromptUndo = "";
      undoBtn.addEventListener("click", () => {
        void runAction(
          undoBtn,
          () => lastUndo.effective === "user"
            ? request("/prompt?key=" + encodeURIComponent(prompt.key), { body: lastUndo.body })
            : request("/prompt/reset?key=" + encodeURIComponent(prompt.key), {}),
          "common.control.undo",
        );
      });
      actions.append(undoBtn);
    }
    form.append(text);
    if (prompt.sync_blocked) {
      const holder = el("div");
      holder.innerHTML = renderNote({ text: readText(SYNC_NOTE[prompt.sync_blocked]), tone: "warning", attrs: { "data-prompt-sync-blocked": prompt.sync_blocked } });
      form.append(holder.firstElementChild!);
    }
    form.append(errorEl, actions);

    const runAction = async (btn: HTMLButtonElement, work: () => Promise<PromptRecordResponse>, toastKey: string, undo?: PromptUndoState): Promise<void> => {
      btn.disabled = true;
      errorEl.hidden = true;
      try {
        const next = await work();
        render(next, undo);
        hooks.say(readText(toastKey), "success");
        hooks.onSaved(next, undo);
      } catch (cause) {
        page.molisWorkRequest.show(errorEl, cause);
        errorEl.hidden = false;
      } finally {
        btn.disabled = false;
      }
    };
    saveBtn.addEventListener("click", () => {
      if (!text.value.trim()) {
        errorEl.textContent = readText("workbench.settings-prompts.prompt-cannot-be-empty-use-restore-default-go");
        errorEl.hidden = false;
        return;
      }
      const prev = { effective: prompt.effective, body: prompt.body };
      void runAction(saveBtn, () => request("/prompt?key=" + encodeURIComponent(prompt.key), { body: text.value }),
        "workbench.settings-prompts.saved-takes-effect-next-turn", prev);
    });
    resetBtn.addEventListener("click", () => {
      const prev = { effective: prompt.effective, body: prompt.body };
      void runAction(resetBtn, () => request("/prompt/reset?key=" + encodeURIComponent(prompt.key), {}),
        "workbench.settings-prompts.restored-default-toast", prev);
    });
    container.replaceChildren(form);
  };

  if (initialData) {
    render(initialData, initialUndo);
    return;
  }
  void request("/prompt?key=" + encodeURIComponent(promptKey))
    .then(render)
    .catch((cause) => {
      if (!container.isConnected || container.dataset.kitPromptToken !== token) return;
      const err = el("p", "settings-form-error");
      page.molisWorkRequest.show(err, cause);
      container.replaceChildren(err);
    });
}
