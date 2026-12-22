import type { FormTableStatus } from "../tables.js";
import { formPath, formTitle, showFailure, showNote, type FormPage } from "./status.js";

const uiText = globalThis.t;
type FormFile = { content: string; count: number };

/** What a choice in the list means: a table that is there, or a new one at a plugin that takes them. */
const tableValue = (table: { readonly provider_id: string; readonly item_id: string }) => JSON.stringify([table.provider_id, table.item_id]);
const newValue = (station: { readonly provider_id: string; readonly station: string }) => JSON.stringify(["new", station.provider_id, station.station]);

/** Where the answers go besides this form: into a table another plugin keeps, a new one or one that is there. */
export function createTableLink(page: FormPage) {
  const box = page.one("[data-form-table]")!, choice = page.one<HTMLSelectElement>("[data-form-table-target]")!, make = page.one<HTMLButtonElement>("[data-form-table-new]")!;
  const automatic = page.one<HTMLInputElement>("[data-form-table-automatic]")!, line = page.one("[data-form-table-state]")!, fill = page.one<HTMLButtonElement>("[data-form-table-fill]")!;
  let status: FormTableStatus | null = null, shownFor = "", asked = 0, sending = 0;
  const path = (tail = "") => formPath(page.sel!.id, "/table" + tail);
  const station = () => status?.stations.find(item => newValue(item) === choice.value);

  const paint = (answers: number) => {
    const { link = null, tables = [], stations = [], waiting = 0 } = status ?? {};
    box.hidden = !link && !stations.length && !tables.length;
    const several = new Set(tables.map(table => table.provider_id)).size > 1;
    const options = tables.map(table => new Option(several ? uiText.text("form.table.elsewhere", { title: table.title, plugin: table.provider_title }) : table.title, tableValue(table)));
    if (link && link.state !== "ready") options.unshift(new Option(uiText.text("form.table.gone-option", { title: link.title }), tableValue(link)));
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
    line.textContent = making ? answers ? "" : uiText.text("form.table.none-yet") : !link ? "" : link.state !== "ready" ? uiText.text(link.state === "stopped" ? "form.table.stopped" : "form.table.missing")
      : waiting ? uiText.text("form.table.waiting", { count: waiting }) : answers ? uiText.text("form.table.complete") : "";
  };
  let answers = 0;

  const load = async (count = answers, signal?: AbortSignal) => {
    const id = page.sel?.id, seq = ++asked;
    if (!id) return;
    answers = count;
    const next = await page.request<FormTableStatus>("GET", path(), undefined, signal);
    // While a choice is on its way its own answer says how things stand; one read meanwhile may be from before it.
    if (seq !== asked || sending || page.sel?.id !== id || signal?.aborted) return;
    status = next;
    paint(answers);
  };
  const send = async (target: { provider_id: string; item_id: string } | null, on: boolean) => {
    const id = page.sel?.id;
    sending += 1;
    try {
      const next = await page.request<FormTableStatus>("POST", path(), { target, automatic: on });
      if (page.sel?.id !== id) return;
      asked += 1;
      status = next;
      paint(answers);
    } finally { sending -= 1; }
  };
  /** A refused change leaves the choice as it was. */
  const change = (run: () => Promise<void>) => page.work.inTurn(run).catch((error: unknown) => { paint(answers); showFailure(page, error); });

  choice.addEventListener("change", () => {
    if (station() || !choice.value) return paint(answers);
    const [provider_id, item_id] = JSON.parse(choice.value) as [string, string];
    void change(() => send({ provider_id, item_id }, false));
  }, { signal: page.host.scope.signal });
  automatic.addEventListener("change", () => {
    const link = status?.link;
    if (link) void change(() => send(link, automatic.checked));
  }, { signal: page.host.scope.signal });

  let made = "";
  // The table just made of these answers is the one the next ones can go to.
  window.addEventListener("molis:placement-changed", event => {
    const { mode, from, to } = (event as CustomEvent<{ mode?: string; from?: { kind: string; id: string }; to?: { id: string; project_id?: string } }>).detail ?? {};
    if (mode !== "convert" || !made || from?.kind !== "form" || from.id !== page.sel?.id || !to) return;
    const provider_id = made;
    made = "";
    void change(async () => {
      choice.value = "";
      await send({ provider_id, item_id: to.id }, false);
      await page.request("POST", path("/fill"), {});
      await load();
    });
  }, { signal: page.host.scope.signal });

  return {
    load,
    async fill() {
      await page.request("POST", path("/fill"), {});
      await load();
    },
    /** A new table of every answer so far, made by the plugin chosen in the list. */
    async make() {
      const target = station(), form = page.sel;
      if (!target || !form) return;
      const table = await page.request<FormFile>("GET", formPath(form.id, "/results.csv?dataset=true"));
      if (!table.count) return showNote(page, uiText.text("form.table.none-yet"), true);
      made = target.provider_id;
      const title = formTitle(form) + " · " + uiText.text("form.result.response-word");
      window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "form", id: form.id }, station: target.station,
        title, payload: { title, body: table.content }, note: uiText.text("form.note.dataset-made", { count: table.count }) } }));
    },
  };
}
