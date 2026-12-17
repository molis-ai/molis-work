import type { ImMessage, ImSearchPage, ImThread } from "@molis-ai/molis-work-contracts/services/im";
import { el, imApi, projectId, type DiscussionState } from "./model.js";
import type { Drafts } from "./drafts.js";
import type { DiscussionView } from "./view.js";
import type { Room } from "./room.js";
import type { Sender } from "./send.js";

export function createBindings(
  state: DiscussionState,
  { draftKey, writeDraft, saveSubjects }: Drafts,
  view: DiscussionView,
  room: Room,
  { sendMessage }: Sender,
) {
  const { paintAll, setError, emitState, anyBridge } = view;
  const { ensureReady, refreshRoom, selectTarget } = room;
  const jumpToSource = () => {
    if (state.sourceMessage?.id) return selectTarget("", state.sourceMessage.id);
  };

  const bindScroll = (scrollEl: HTMLElement | null, latestBtn: HTMLElement | null) => {
    if (!scrollEl || scrollEl.dataset.discScrollBound) return;
    scrollEl.dataset.discScrollBound = "1";
    scrollEl.addEventListener(
      "scroll",
      () => {
        const gap = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
        const following = state.before === null && gap <= 48;
        scrollEl.dataset.follow = following ? "following" : "detached";
        if (latestBtn) latestBtn.hidden = following;
      },
      { passive: true },
    );
    latestBtn?.addEventListener("click", () => {
      if (state.before !== null) {
        void selectTarget(state.target.threadId);
        return;
      }
      scrollEl.dataset.follow = "following";
      scrollEl.scrollTop = scrollEl.scrollHeight;
      latestBtn.hidden = true;
    });
  };

  const bindSearch = (input: HTMLInputElement | null, results: HTMLElement | null) => {
    if (!input || !results || input.dataset.bound) return;
    input.dataset.bound = "1";
    let timer: ReturnType<typeof setTimeout> | undefined,
      revision = 0;
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const mine = ++revision;
      results.hidden = true;
      results.replaceChildren();
      const q = input.value.trim(),
        room = state.room?.id,
        project = projectId();
      if (!q || !room) return;
      const current = () => mine === revision && room === state.room?.id && project === projectId();
      const button = (label: string, run: (node: HTMLButtonElement) => void) => {
        const node = el("button", "mw-disc-topic-item", label);
        node.type = "button";
        node.addEventListener("click", () => {
          if (current()) run(node);
        });
        return node;
      };
      const choose = (message: ImMessage) => {
        ++revision;
        results.hidden = true;
        const drawer = results.closest<HTMLElement>("[data-discussion-dock-drawer]");
        if (drawer) {
          drawer.hidden = true;
          document.querySelector<HTMLElement>("[data-discussion-dock-topics-toggle]")?.setAttribute("aria-expanded", "false");
        }
        void selectTarget(message.thread_id || "", message.id);
      };
      const searchPage = async (cursor: string | null, control?: HTMLElement) => {
        if (!current()) return;
        if (control?.tagName === "BUTTON") (control as HTMLButtonElement).disabled = true;
        try {
          const res = await imApi<ImSearchPage>(
            "/rooms/" +
              encodeURIComponent(room) +
              "/search?q=" +
              encodeURIComponent(q) +
              "&page_size=12" +
              (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
          );
          if (!current()) return;
          control?.remove();
          for (const message of res.items) {
            const label = (message.author?.display_name || "") + ": " + (message.body || "");
            results.append(button(label, () => choose(message)));
          }
          if (res.next_cursor)
            results.append(button(globalThis.t.text("workbench.discussion.search-more"), (more) => searchPage(res.next_cursor, more)));
          if (!results.childElementCount) results.append(el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.search-empty")));
        } catch {
          if (!current()) return;
          control?.remove();
          const row = el("div", "mw-disc-search-error", globalThis.t.text("workbench.discussion.search-failed"));
          row.setAttribute("role", "alert");
          row.append(
            button(globalThis.t.text("common.control.retry"), (retry) => {
              retry.disabled = true;
              return searchPage(cursor, row);
            }),
          );
          results.append(row);
        }
        results.hidden = false;
      };
      timer = setTimeout(() => {
        void searchPage(null);
      }, 220);
    });
  };

  const bindDom = () => {
    bindScroll(
      document.querySelector<HTMLElement>("[data-discussion-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-latest]"),
    );
    bindScroll(
      document.querySelector<HTMLElement>("[data-discussion-dock-messages]"),
      document.querySelector<HTMLElement>("[data-discussion-dock-latest]"),
    );

    for (const form of document.querySelectorAll<HTMLFormElement>("[data-discussion-name-form], [data-discussion-dock-name-form]")) {
      if (form.dataset.bound) continue;
      form.dataset.bound = "1";
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const input = form.querySelector("input");
        const name = String(input?.value || "").trim();
        if (!name) return;
        try {
          setError("");
          await imApi("/session", { display_name: name, client_id: crypto.randomUUID() });
          state.booted = false;
          await ensureReady();
          paintAll();
        } catch (error) {
          setError({ cause: error });
        }
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>("[data-discussion-quote-clear], [data-discussion-dock-quote-clear]")) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        state.quote = null;
        paintAll();
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>("[data-discussion-jump-source], [data-discussion-dock-jump-source]")) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        void jumpToSource();
      });
    }
    const newTopicBtn = document.querySelector<HTMLElement>("[data-discussion-new-topic]");
    const newTopicForm = document.querySelector<HTMLFormElement>("[data-discussion-new-topic-form]");
    const cancelTopicBtn = document.querySelector<HTMLElement>("[data-discussion-topic-cancel]");
    if (newTopicBtn && newTopicForm && !newTopicBtn.dataset.bound) {
      newTopicBtn.dataset.bound = "1";
      newTopicBtn.addEventListener("click", () => {
        newTopicForm.hidden = !newTopicForm.hidden;
        if (!newTopicForm.hidden) newTopicForm.querySelector("input")?.focus();
      });
      cancelTopicBtn?.addEventListener("click", () => {
        newTopicForm.hidden = true;
      });
      newTopicForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!(await ensureReady()) || !state.room) return;
        const title = String(newTopicForm.querySelector<HTMLInputElement>("[data-discussion-topic-title]")?.value || "").trim();
        const body = String(newTopicForm.querySelector<HTMLTextAreaElement>("[data-discussion-topic-body]")?.value || "").trim();
        if (!title) return;
        try {
          setError("");
          const res = await imApi<{ thread: ImThread }>("/rooms/" + encodeURIComponent(state.room.id) + "/threads", {
            client_id: crypto.randomUUID(),
            title,
            ...(body ? { body } : {}),
          });
          newTopicForm.reset();
          newTopicForm.hidden = true;
          await refreshRoom();
          if (res.thread?.id) await selectTarget(res.thread.id);
        } catch (error) {
          setError({ cause: error });
        }
      });
    }
    for (const prefix of ["", "dock-"]) {
      const selector = "[data-discussion-" + prefix + "search";
      bindSearch(document.querySelector<HTMLInputElement>(selector + "]"), document.querySelector(selector + "-results]"));
    }
    const dockToggle = document.querySelector<HTMLElement>("[data-discussion-dock-topics-toggle]");
    const dockDrawer = document.querySelector<HTMLElement>("[data-discussion-dock-drawer]");
    if (dockToggle && dockDrawer && !dockToggle.dataset.bound) {
      dockToggle.dataset.bound = "1";
      dockToggle.addEventListener("click", () => {
        dockDrawer.hidden = !dockDrawer.hidden;
        dockToggle.setAttribute("aria-expanded", String(!dockDrawer.hidden));
      });
    }
    const returnBtn = document.querySelector<HTMLElement>("[data-discussion-return-bottom]");
    if (returnBtn && !returnBtn.dataset.bound) {
      returnBtn.dataset.bound = "1";
      returnBtn.addEventListener("click", () => {
        state.dockedRight = false;
        document.dispatchEvent(new CustomEvent("molis:discussion-return-bottom", { detail: { threadId: state.target.threadId } }));
        emitState();
      });
    }
    const dockForm = document.querySelector<HTMLFormElement>("[data-discussion-dock-form]");
    const dockInput = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
    if (dockForm && dockInput && !dockForm.dataset.bound) {
      dockForm.dataset.bound = "1";
      let lastCompositionEnd = 0;
      dockInput.addEventListener("compositionend", () => {
        lastCompositionEnd = Date.now();
      });
      dockInput.addEventListener("input", () => {
        const kept = writeDraft(dockInput.value);
        dockInput.toggleAttribute("data-draft-kept", kept);
      });
      dockInput.addEventListener("keydown", (event) => {
        if (event.isComposing || event.keyCode === 229 || Date.now() - lastCompositionEnd < 500) return;
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          dockForm.requestSubmit();
        }
      });
      dockForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const text = dockInput.value,
          target = state.target,
          key = draftKey();
        if (!text.trim() && !state.subjects.length) return;
        const out = await sendMessage(text);
        // A request failure has already been painted by the sender, including its diagnostic ID.
        if (out.state === "failed" && !state.error && state.target === target && draftKey() === key) {
          setError(globalThis.t.text("workbench.discussion.request-failed"));
        }
      });
    }
    const objectDialog = document.querySelector<HTMLDialogElement>("[data-discussion-object-dialog]");
    const objectQuery = document.querySelector<HTMLInputElement>("[data-discussion-object-query]");
    const objectChoices = document.querySelector<HTMLElement>("[data-im-object-choices]");
    if (objectDialog && objectQuery && objectChoices && !objectDialog.dataset.bound) {
      objectDialog.dataset.bound = "1";
      let searchAbort: AbortController | null = null,
        searchTimer: ReturnType<typeof setTimeout> | undefined;
      const runObjectSearch = async () => {
        const q = objectQuery.value.trim();
        searchAbort?.abort();
        if (!q || !state.room) {
          objectChoices.replaceChildren();
          return;
        }
        const bridge = anyBridge();
        if (!bridge) return;
        const controller = (searchAbort = new AbortController());
        try {
          const res = await bridge.search(state.room.id, q, controller.signal);
          if (controller.signal.aborted) return;
          const items = res?.items || [];
          objectChoices.replaceChildren(
            ...(items.length
              ? items.map((item) => {
                  const btn = el("button", "mw-disc-topic-item", item.label || item.id);
                  btn.type = "button";
                  btn.addEventListener("click", () => {
                    if (!state.subjects.some((s) => s.kind === item.kind && s.id === item.id)) {
                      state.subjects.push({ kind: item.kind, id: item.id, label: item.label || item.id });
                      saveSubjects();
                    }
                    if (objectDialog.open) objectDialog.close();
                    paintAll();
                  });
                  return btn;
                })
              : [el("p", "mw-disc-empty", globalThis.t.text("workbench.discussion.object-search-empty"))]),
          );
        } catch {
          if (controller.signal.aborted) return;
          const row = el("div", "mw-disc-search-error");
          row.setAttribute("role", "alert");
          row.dataset.imObjectSearchError = "";
          const note = el("span", "", globalThis.t.text("workbench.discussion.object-search-failed"));
          const retry = el("button", "mw-btn mw-btn--ghost mw-btn--sm", globalThis.t.text("common.control.retry"));
          retry.type = "button";
          retry.dataset.imObjectSearchRetry = "";
          retry.addEventListener("click", () => {
            void runObjectSearch();
          });
          row.append(note, retry);
          objectChoices.replaceChildren(row);
        }
      };
      objectQuery.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          void runObjectSearch();
        }, 80);
      });
      for (const addBtn of document.querySelectorAll<HTMLElement>("[data-im-add-object]")) {
        if (addBtn.dataset.bound) continue;
        addBtn.dataset.bound = "1";
        addBtn.addEventListener("click", async () => {
          if (!(await ensureReady()) || !state.room) return;
          objectQuery.value = "";
          objectChoices.replaceChildren();
          if (!objectDialog.open) objectDialog.showModal();
          objectQuery.focus();
        });
      }
    }
  };
  return bindDom;
}
