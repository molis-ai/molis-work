import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { flushEdit } from "./edit.js";
import { post, read } from "./request.js";
import { applySnapshot } from "./snapshot.js";
import type { ShelfPage, SnapshotAnswer } from "./types.js";

const uiText = globalThis.t;

interface ProjectResult { title: string; reference: ArtifactReference; version: number }
interface ResultText { text: string; fingerprint: string; source: { reference: ArtifactReference } }

/** Explicit receipt of fixed project results. */
export function installResult(page: ShelfPage): void {
  const { bench, lifetime } = page;
  const q = <T extends HTMLElement>(selector: string) => bench.querySelector<T>(selector);
  const dialog = q<HTMLDialogElement>("[data-shelf-result-dialog]");
  const openButton = q<HTMLButtonElement>("[data-shelf-receive-open]");
  const select = q<HTMLSelectElement>("[data-shelf-result-choice]");
  const body = q("[data-shelf-result-body]");
  const status = q("[data-shelf-result-status]");
  const refresh = q("[data-shelf-result-refresh]");
  const receive = q<HTMLButtonElement>("[data-shelf-result-receive]");
  if (!dialog || !openButton || !select || !body || !status || !receive) return;
  openButton.hidden = !page.projectPrefix;
  let ticket = 0;
  let choices: ProjectResult[] = [];
  let current: ResultText | null = null;
  const failed = (token: number, error: unknown, retry: () => void) => {
    if (lifetime.alive && token === ticket && !isAbort(error)) molisWorkRequest.show(status, error, uiText.text("shelf.result.could-not-read-result"), { retry });
  };
  const preview = async () => {
    const candidate = choices[Number(select.value)];
    const token = ++ticket;
    current = null;
    receive.disabled = true;
    body.textContent = "";
    if (!candidate) { status.textContent = uiText.text("shelf.result.no-saved-reports-or-changes"); return; }
    status.textContent = uiText.text("shelf.material.reading-the-full-text");
    try {
      const value = await read<ResultText>(page, "/project-result?version_uuid=" + encodeURIComponent(candidate.reference.version_uuid), uiText.text("shelf.result.could-not-read-result"));
      if (token !== ticket) return;
      current = value;
      body.textContent = value.text;
      receive.disabled = false;
      status.textContent = uiText.text("shelf.result.receive-a-personal-shelf-copy");
    } catch (error) { failed(token, error, preview); }
  };
  const loadChoices = async () => {
    const token = ++ticket;
    current = null;
    receive.disabled = true;
    if (refresh) refresh.hidden = false;
    select.disabled = true;
    body.textContent = "";
    status.textContent = uiText.text("shelf.result.reading-project-results");
    try {
      await flushEdit(page);
      const value = await read<{ results: ProjectResult[] }>(page, "/project-results", uiText.text("shelf.result.could-not-read-result"));
      if (token !== ticket) return;
      choices = value.results;
      select.replaceChildren(...choices.map((item, index) => {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = item.title + " · v" + item.version;
        return option;
      }));
      select.disabled = !choices.length;
      await preview();
    } catch (error) {
      if (refresh && token === ticket && stepOf(error) === "retry") refresh.hidden = true;
      failed(token, error, loadChoices);
    }
  };
  lifetime.listen(openButton, "click", () => { dialog.showModal(); void loadChoices(); });
  lifetime.listen(q("[data-shelf-result-close]"), "click", () => dialog.close());
  lifetime.listen(refresh, "click", () => { void loadChoices(); });
  lifetime.listen(dialog, "close", () => { ticket++; current = null; });
  lifetime.listen(select, "change", () => { void preview(); });
  lifetime.listen(q("[data-shelf-result-form]"), "submit", async (event) => {
    event.preventDefault();
    if (!current || receive.disabled) return;
    const value = current;
    const token = ticket;
    receive.disabled = true;
    status.textContent = uiText.text("shelf.result.receiving-result");
    try {
      const result = await post<SnapshotAnswer>(page, "/project-result", { reference: value.source.reference, expected_fingerprint: value.fingerprint });
      const active = token === ticket;
      if (active) dialog.close();
      applySnapshot(page, result.snapshot, active ? result.item?.item_id : undefined);
    } catch (error) {
      if (lifetime.alive && token === ticket) { if (!isAbort(error)) molisWorkRequest.show(status, error); receive.disabled = false; }
    }
  });
}
