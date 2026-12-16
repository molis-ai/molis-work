import type { Action, Collection } from "./types.js";
const readText = globalThis.t.text;
export const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
};
export const namespace = (s: Collection["selection"]) => JSON.stringify([s.plugin_uuid, s.collection_id]);
// A count or a size fills a whole sentence and the language writes its digits; nothing is joined after the words.
export const countWords = (key: string, count: number) =>
  readText(key, { count: globalThis.numberArg(count, "decimal") });
export function dialogs(root: HTMLElement, error: HTMLElement, space: () => string | undefined) {
  const actionButton = (label: string, run: () => unknown) => {
    const el = node("button", "mw-btn mw-btn--secondary", label);
    el.type = "button";
    el.addEventListener("click", () => {
      if (!root.isConnected) return;
      try {
        Promise.resolve(run()).catch((failure) => {
          if (root.isConnected) {
            error.hidden = false;
            molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
          }
        });
      } catch (failure) {
        error.hidden = false;
        molisWorkRequest.show(error, failure, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
      }
    });
    return el;
  };
  const button = (key: string, run: () => unknown) => actionButton(readText(key), run);
  const sheet = (title: string, body: HTMLElement, actions: Action[], progress?: HTMLElement | null) => {
    const spaceId = space();
    const dialog = node("dialog", "mw-dialog mw-dialog--form"),
      shell = node("div", "mw-form mw-dialog__shell"),
      header = node("header", "mw-form__header");
    dialog.dataset.syncDialog = "";
    const heading = node("h2", "", readText(title));
    if (progress) {
      const group = node("div", "");
      group.append(heading, progress);
      header.append(group);
    } else header.append(heading);
    const main = node("div", "mw-form__body");
    main.append(body);
    const footer = node("footer", "mw-form__footer"),
      problem = node("p", "settings-form-error");
    problem.setAttribute("role", "alert");
    problem.hidden = true;
    main.append(problem);
    for (const [label, run] of actions) {
      const action = actionButton(label, async () => {
        const otherButtons = [...footer.querySelectorAll("button")].filter((el) => el !== action);
        otherButtons.forEach((el) => (el.disabled = true));
        problem.hidden = true;
        try {
          await globalThis.molisBusy(action, async () => {
            if (space() !== spaceId)
              throw new Error(readText("workbench.settings-sync.account-has-changed-please-reopen-view"));
            if ((await run()) !== false) dialog.close();
          });
        } catch (error) {
          molisWorkRequest.show(problem, error, globalThis.t.text("workbench.settings-sync.sync-temporarily-unavailable"));
          problem.hidden = false;
        } finally {
          otherButtons.forEach((el) => (el.disabled = false));
        }
      });
      footer.append(action);
    }
    const cancel = node("button", "mw-btn mw-btn--secondary", readText("common.control.cancel"));
    cancel.type = "button";
    cancel.addEventListener("click", () => dialog.close());
    footer.append(cancel);
    shell.append(header, main, footer);
    dialog.append(shell);
    document.body.append(dialog);
    const observer = new MutationObserver(() => {
      if (!root.isConnected) dialog.close();
    });
    for (let ancestor = root.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { childList: true });
      if (ancestor.matches("[data-settings-stage-body],main")) break;
    }
    dialog.addEventListener(
      "close",
      () => {
        observer.disconnect();
        dialog.remove();
      },
      { once: true },
    );
    dialog.showModal();
    cancel.focus();
    return dialog;
  };
  const confirmPermanent = (run: () => Promise<void>) =>
    new Promise<boolean>((resolve) => {
      let confirmed = false;
      const notice = node("p", "settings-muted", readText("workbench.settings-sync.confirm-permanent-cleanup"));
      const dialog = sheet("workbench.settings-sync.permanent-cleanup", notice, [
        [
          readText("workbench.settings-sync.confirm-cleanup"),
          async () => {
            await run();
            confirmed = true;
          },
        ],
      ]);
      dialog.addEventListener("close", () => resolve(confirmed), { once: true });
    });
  // Keep the first paint small. Expansion uses the exact version already inspected, without another request.
  const appendVersion = (body: HTMLElement, text: string, previewLabel: string) => {
    const limit = 20000,
      pre = node(
        "pre",
        "settings-connection-output",
        text.length > limit ? text.slice(0, limit) + "\n… " + readText(previewLabel) : text,
      );
    body.append(pre);
    if (text.length > limit) {
      const expand = button("workbench.settings-sync-comparison.expand-full-content", () => {
        pre.textContent = text;
        expand.remove();
      });
      body.append(expand);
    }
  };

  return { sheet, button, appendVersion, confirmPermanent };
}
export type Dialogs = ReturnType<typeof dialogs>;
