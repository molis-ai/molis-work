import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { linkedKinds, type RiskPage } from "./views.js";
import { failureWords, readFailure } from "./failures.js";

type Candidate = { kind: string; id: string; label: string; plugin_title: string; snippet: string };

/** Each linked object is drawn by the shell as its owner presents it (or says it is gone); the page holds only kind and id. */
export function placeLinks(page: RiskPage): void {
  if (!page.scope.alive) return;
  const slots = [...page.body.querySelectorAll<HTMLElement>("[data-rk-link-slot]")];
  if (!slots.length) return;
  const held = slots.map(element => page.host.view.surfaceSlot(element, {
    slot_id: "risk.links", subjects: [{ kind: element.dataset.kind ?? "", id: element.dataset.id ?? "" }],
  }));
  page.linkSlots = { dispose: () => { for (const slot of held) slot.dispose(); } };
}

export function searchLinks(page: RiskPage, search: string, filter = false): void {
  clearTimeout(page.searchTimer);
  page.searchTimer = undefined;
  const seq = ++page.searchSeq;
  const list = page.body.querySelector<HTMLElement>(filter ? '[data-rk-found="linked"]' : "[data-rk-found]");
  if (!list) return;
  const query = search.trim();
  list.replaceChildren();
  if (!query) return;
  const kinds = filter ? linkedKinds(page) : undefined;
  if (kinds && !kinds.length) { list.textContent = globalThis.t.text("risk.filter.no-kind"); return; }
  const current = () => page.scope.alive && seq === page.searchSeq && list.isConnected;
  const read = async (cursor: string | null, button?: HTMLButtonElement): Promise<void> => {
    if (!current()) return;
    if (button) button.disabled = true;
    try {
      const result = await page.call<Page<Candidate>>("risk.links.find", { query, kinds, cursor, page_size: 8 });
      if (!current()) return;
      button?.parentElement?.remove();
      const linked = page.state.record?.links;
      for (const item of result.items) {
        if (!filter && item.kind === "risk" && item.id === page.state.record?.risk.risk_id) continue;
        const disabled = !filter && linked?.some(link => link.subject.kind === item.kind && link.subject.id === item.id);
        // One already linked stays in the list, stepped back and not chosen again.
        list.insertAdjacentHTML("beforeend", `<li class="rk-found__item" role="button" tabindex="0" data-rk-act="${filter ? "set-linked" : "link"}"
          data-rk-value="${esc(item.kind + "\n" + item.id)}" data-rk-label="${esc(item.label)}"${disabled ? ' aria-disabled="true" data-dimmed' : ""}><span><strong>${esc(item.label)}</strong><small>${esc(filter ? item.plugin_title : item.snippet || item.plugin_title)}</small></span></li>`);
      }
      if (result.next_cursor !== null) {
        const row = document.createElement("li"), more = document.createElement("button");
        more.type = "button"; more.className = "mw-btn mw-btn--ghost"; more.textContent = globalThis.t.text("risk.overview.more");
        more.addEventListener("click", () => page.run(() => read(result.next_cursor, more)), { signal: page.scope.signal });
        row.append(more); list.append(row);
      } else if (!list.childElementCount) list.textContent = globalThis.t.text(filter ? "risk.filter.no-object" : "risk.record.nothing-found");
    } catch (error) {
      if (!current() || isAbort(error)) return;
      const target = button?.parentElement ?? list;
      molisWorkRequest.show(target, readFailure(error), failureWords(page, error, globalThis.t.text("risk.error.failed")), { retry: () => {
        if (!current()) return;
        target.replaceChildren(...(button ? [button] : []));
        page.run(() => read(cursor, button));
      } });
    }
  };
  page.searchTimer = setTimeout(() => { page.searchTimer = undefined; page.run(() => read(null)); }, 200);
}
