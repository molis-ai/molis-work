import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FormTable, FormTableStatus } from "../tables.js";
import { formPath, formTitle, placed, showFailure, type FormPage } from "./status.js";

const uiText = globalThis.t;

/** What a choice in the list means: a table that is there, or a new one at a plugin that takes them. */
const tableValue = (table: { readonly provider_id: string; readonly item_id: string }) => JSON.stringify([table.provider_id, table.item_id]);
const newValue = (station: { readonly provider_id: string }) => JSON.stringify(["new", station.provider_id]);
const NONE = "none";

/** Where the answers go besides this form: into a table another plugin keeps, a new one or one that is there. */
export function createTableLink(page: FormPage) {
  const box = page.one("[data-form-table]")!, choice = page.one<HTMLSelectElement>("[data-form-table-target]")!, make = page.one<HTMLButtonElement>("[data-form-table-new]")!;
  const automatic = page.one<HTMLInputElement>("[data-form-table-automatic]")!, line = page.one("[data-form-table-state]")!, fill = page.one<HTMLButtonElement>("[data-form-table-fill]")!;
  let status: FormTableStatus | null = null, shownFor = "", asked = 0, sending = 0;
  const station = () => status?.stations.find(item => newValue(item) === choice.value);
  const button = page.one<HTMLButtonElement>("[data-form-table-toggle]")!;
  const summary = page.one("[data-form-table-summary]")!;
  const show = (open: boolean) => {
    box.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", () => show(box.hidden));

  const paint = (answers: number) => {
    const { link = null, tables = [], stations = [], waiting = 0 } = status ?? {};
    summary.hidden = !link;
    page.one("[data-form-table-label]")!.textContent = link ? uiText.text("form.table.settings") : uiText.text("form.table.title");
    if (link) {
      page.one("[data-form-linked-table]")!.textContent = link.title;
      page.one("[data-form-appending]")!.hidden = !link.automatic || link.state !== "ready";
    }
    button.hidden = !link && !stations.length && !tables.length;
    if (button.hidden) show(false);
    else if (link && (link.state !== "ready" || waiting) && !shownFor) show(true);
    const several = new Set(tables.map(table => table.provider_id)).size > 1;
    const options = tables.map(table => new Option(several ? uiText.text("form.table.elsewhere", { title: table.title, plugin: table.provider_title }) : table.title, tableValue(table)));
    if (link && link.state !== "ready") options.unshift(new Option(uiText.text("form.table.gone-option", { title: link.title }), tableValue(link)));
    if (link) options.push(new Option(uiText.text("form.table.none"), NONE));
    options.push(...stations.map(item => new Option(uiText.text("form.table.new", { plugin: item.title }), newValue(item))));
    const before = shownFor === page.sel?.id ? choice.value : "";
    choice.replaceChildren(...link || stations.length ? [] : [new Option(uiText.text("form.table.choose"), "")], ...options);
    shownFor = page.sel?.id ?? "";
    choice.value = before.startsWith('["new"') && stations.some(item => newValue(item) === before) ? before : link ? tableValue(link) : stations[0] ? newValue(stations[0]) : "";
    const making = Boolean(station());
    make.hidden = !making;
    make.disabled = !answers;
    automatic.closest("label")!.hidden = making || !link;
    automatic.checked = Boolean(link?.automatic);
    fill.hidden = making || link?.state !== "ready" || !waiting;
    fill.textContent = uiText.text("form.table.fill", { count: waiting });
    const progress = !link ? "" : link.state !== "ready" ? uiText.text(link.state === "stopped" ? "form.table.stopped" : "form.table.missing")
      : waiting ? uiText.text("form.table.waiting", { count: waiting }) : answers ? uiText.text("form.table.complete") : "";
    page.one("[data-form-table-progress]")!.textContent = progress;
    line.textContent = making ? answers ? "" : uiText.text("form.table.none-yet") : progress;
  };
  let answers = 0;

  const load = async (count = answers, signal?: AbortSignal) => {
    const id = page.sel?.id, seq = ++asked;
    if (!id) return;
    answers = count;
    const next = await page.request<FormTableStatus>("GET", formPath(id, "/table"), undefined, signal);
    // While a choice is on its way its own answer says how things stand; one read meanwhile may be from before it.
    if (seq !== asked || sending || page.sel?.id !== id || signal?.aborted) return;
    if (next.link) page.bench.removeAttribute("data-stage-new");
    status = next;
    paint(answers);
  };
  const send = async (id: string, target: { provider_id: string; item_id: string } | null, on: boolean) => {
    sending += 1;
    try {
      const next = await page.request<FormTableStatus>("POST", formPath(id, "/table"), { target: target ? { provider_id: target.provider_id, item_id: target.item_id } : null, automatic: on });
      if (page.sel?.id !== id) return;
      if (next.link) page.bench.removeAttribute("data-stage-new");
      asked += 1;
      status = next;
      paint(answers);
    } finally { sending -= 1; }
  };
  /** A choice belongs to the form it was made on, whichever is open when its turn comes. A refused one leaves things as they were. */
  const change = (run: (id: string) => Promise<void>) => {
    const id = page.sel?.id;
    if (id && shownFor === id) void page.work.inTurn(async () => { if (page.sel?.id === id && shownFor === id) await run(id); }).catch((error: unknown) => {
      if (page.sel?.id === id) { paint(answers); showFailure(page, error); }
    });
  };

  choice.addEventListener("change", () => {
    if (station() || !choice.value) return paint(answers);
    if (choice.value === NONE) return change(id => send(id, null, false));
    const [provider_id, item_id] = JSON.parse(choice.value) as [string, string];
    change(id => send(id, { provider_id, item_id }, false));
  }, { signal: page.host.scope.signal });
  automatic.addEventListener("change", () => {
    const link = status?.link, on = automatic.checked;
    if (link) change(id => send(id, link, on));
  }, { signal: page.host.scope.signal });

  /** One new table per ask: the same ask sent again after a failure is the same request, under the name it was first given. */
  const asks = new Map<string, { readonly request_id: string; readonly title: string }>();
  return {
    reset() {
      asked += 1;
      status = null;
      shownFor = "";
      answers = 0;
      summary.hidden = button.hidden = true;
      show(false);
      automatic.checked = false;
      choice.replaceChildren();
      line.textContent = "";
    },
    load,
    async fill() {
      if (shownFor !== page.sel?.id) return;
      await page.request("POST", formPath(page.sel!.id, "/table/fill"), {});
      await load();
    },
    /** A new table of every answer so far, made by the plugin chosen in the list. */
    async make() {
      const target = station(), form = page.sel;
      if (!target || !form || shownFor !== form.id) return;
      const ask = JSON.stringify([form.id, target.provider_id]);
      const sent = asks.get(ask) ?? { request_id: crypto.randomUUID(), title: formTitle(form) + " · " + uiText.text("form.result.response-word") };
      asks.set(ask, sent);
      const { table, kind, added } = await page.request<{ table: FormTable; kind: string; added: number }>("POST", formPath(form.id, "/table/new"),
        { provider_id: target.provider_id, ...sent })
        .catch((error: unknown) => {
          // The table this ask made is gone again (the person deleted it half filled): the next press asks for another.
          if (statusOf(error) === 404) asks.delete(ask);
          throw error;
        });
      asks.delete(ask);
      placed({ verb: "created", title: table.title, object: { kind, id: table.item_id }, note: uiText.text("form.note.dataset-made", { count: added }) });
      if (page.sel?.id !== form.id) return;
      page.bench.removeAttribute("data-stage-new");
      choice.value = "";
      await load();
    },
  };
}
