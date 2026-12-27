import type { ActionExecutionContext, ActionView, WorkflowAppendResult, WorkflowItemRef, WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { actionReferenceOf, readPages } from "@molis-ai/molis-work-plugin-sdk";
import type { FormRecord, FormSubmissionRecord } from "./contract.js";
import { formResultsTable } from "./fillpage.js";
import { formErrors, notify, type FormStore, type FormStores } from "./store.js";

/** The table a form's answers go to, whichever plugin keeps it. */
export interface FormTable { readonly provider_id: string; readonly item_id: string; readonly title: string }
/** `automatic`: a new answer goes in as it arrives. The person turns it on. */
export interface FormTableLink extends FormTable { readonly automatic: boolean }

/**
 * What the results page shows: the table in use and how many answers it still lacks, and where else they could go.
 * `stopped`: the plugin that keeps the table cannot be asked now. `missing`: it can, and the table is gone.
 */
export interface FormTableStatus {
  readonly link: (FormTableLink & { readonly state: "ready" | "stopped" | "missing" }) | null;
  readonly waiting: number;
  readonly tables: readonly (FormTable & { readonly provider_title: string })[];
  /** Where a new table can be made of the answers. */
  readonly stations: readonly { readonly provider_id: string; readonly title: string }[];
}

interface TableStation { readonly provider_id: string; readonly title: string; readonly list: ActionView; readonly append: ActionView; readonly create?: ActionView }

/** Every plugin in this space whose content station takes rows, found by what it declares. */
async function tableStations(directory: PluginActionDirectory): Promise<TableStation[]> {
  const found = new Map<string, Partial<Record<string, ActionView>>>();
  for (const view of await directory.discover()) {
    const station = view.action.workflow_content;
    if (!station || !view.availability.available) continue;
    const key = JSON.stringify([view.provider.provider_id, station.id]);
    found.set(key, { ...found.get(key), [station.role]: view });
  }
  return [...found.values()].flatMap(({ list, append, create }) => list && append ? [{ provider_id: append.provider.provider_id, title: append.provider.title, list, append, ...(create ? { create } : {}) }] : []);
}

export interface FormTables {
  status(formId: string, caller: ActionExecutionContext): Promise<FormTableStatus>;
  link(formId: string, target: Pick<FormTable, "provider_id" | "item_id"> | null, automatic: boolean, caller: ActionExecutionContext): Promise<void>;
  /** A new table of every answer so far. The form's first one is also where the next answers can go; keep a previous choice unless the table is gone. */
  make(formId: string, input: { provider_id: string; title: string; request_id?: string }, caller: ActionExecutionContext): Promise<{ table: FormTable; kind: string; added: number }>;
  /** Puts in the answers the table lacks, each once however often this runs. */
  fill(formId: string): Promise<{ added: number }>;
  /** After an answer is in: the ones waiting go to the table when the person asked for that. An answer is never lost or refused for the table's sake. */
  follow(formId: string): Promise<void>;
}

/** What the person is told outside the page: that answers asked to go in by themselves no longer do, and when that is over. */
export interface FormTableNotices {
  /** `first`: the answer that has waited longest, which is what tells one time it stopped from the next. */
  stopped(form: Pick<FormRecord, "id" | "title">, table: FormTable, first: string): Promise<void>;
  over(formId: string): Promise<void>;
}

/** The table's plugin is asked as the person who asked this one, so a table they may not write stays as it is. */
export function createFormTables(stores: FormStores, directory: PluginActionDirectory | undefined, notices?: FormTableNotices): FormTables {
  const { read, write } = stores;
  const stations = async () => directory ? tableStations(directory) : [];
  const itemsOf = async (station: TableStation, caller: ActionExecutionContext) => {
    const items: WorkflowStartItem[] = [];
    for await (const page of readPages(request => directory!.invoke<Page<WorkflowStartItem>>(actionReferenceOf(station.list), request), caller.execution_signal ?? caller.signal ?? new AbortController().signal)) items.push(...page.items);
    return items;
  };
  const put = async (station: TableStation, item_id: string, form: FormRecord, submissions: readonly FormSubmissionRecord[], whole = false) =>
    submissions.length ? (await directory!.invoke<WorkflowAppendResult>(actionReferenceOf(station.append), { item_id, ...appendedRows(form, submissions, whole) })).added : 0;
  const recorded = async (formId: string, run: (store: FormStore) => void) => {
    await write(run);
    notify(stores, formId, ["self"]);
  };
  const fill = async (formId: string) => {
    const { form, link, submissions } = read(store => store.waitingAnswers(formId));
    if (!link) throw formErrors.table_unavailable("The form has no table", { key: "form.error.table-none" });
    if (!submissions.length) return { added: 0 };
    const station = (await stations()).find(item => item.provider_id === link.provider_id);
    if (!station) throw formErrors.table_unavailable("The table's plugin cannot be asked now", { key: "form.table.stopped" });
    const added = await put(station, link.item_id, form, submissions);
    await recorded(formId, store => store.answersInTable(formId, link, submissions.map(submission => submission.id)));
    await notices?.over(formId);
    return { added };
  };
  return {
    fill,
    async status(formId, caller) {
      const { link, waiting } = read(store => { const link = store.tableLink(formId); return { link, waiting: link ? store.waitingAnswers(formId).submissions.length : 0 }; });
      const available = await stations(), answering = new Set<string>();
      // One plugin that cannot list its tables now does not hide the others'.
      const listed = await Promise.allSettled(available.map(async station => {
        const items = await itemsOf(station, caller);
        answering.add(station.provider_id);
        return items.map(item => ({ provider_id: station.provider_id, item_id: item.item_id, title: item.title, provider_title: station.title }));
      }));
      const tables = listed.flatMap(result => result.status === "fulfilled" ? result.value : []);
      const shown = link && tables.find(table => table.provider_id === link.provider_id && table.item_id === link.item_id);
      return {
        link: link && { ...link, title: shown?.title ?? link.title,
          state: shown ? "ready" : answering.has(link.provider_id) ? "missing" : "stopped" },
        waiting,
        tables,
        stations: available.filter(station => station.create).map(({ provider_id, title }) => ({ provider_id, title })),
      };
    },
    async link(formId, target, automatic, caller) {
      const current = read(store => store.tableLink(formId));
      let next: FormTableLink | null = null;
      const same = target && current?.provider_id === target.provider_id && current.item_id === target.item_id;
      // Turning it off never needs the table. Choosing one, or letting answers in by themselves, needs a caller who could put them there.
      if (same && (current.automatic || !automatic)) next = { ...current, automatic };
      else if (target) {
        const station = (await stations()).find(item => item.provider_id === target.provider_id);
        if (!station) throw formErrors.table_unavailable("The table's plugin cannot be asked now", { key: "form.table.stopped" });
        const table = (await itemsOf(station, caller)).find(item => item.item_id === target.item_id);
        if (!table) throw formErrors.table_unavailable("The chosen table is not here", { key: "form.table.missing" });
        next = { ...target, title: table.title, automatic };
      }
      await recorded(formId, store => store.linkTable(formId, next));
      if (!same || !next?.automatic) await notices?.over(formId);
      if (next?.automatic) await this.follow(formId);
    },
    async make(formId, { provider_id, title, request_id }, caller) {
      const { form, submissions, link } = read(store => ({ form: store.get(formId), submissions: store.listSubmissions(formId), link: store.tableLink(formId) }));
      const available = await stations(), station = available.find(item => item.provider_id === provider_id);
      if (!station?.create) throw formErrors.table_unavailable("The chosen plugin cannot make a table now", { key: "form.table.stopped" });
      // Only a successful listing can confirm deletion. An unreachable table stays selected.
      const previous = link && available.find(item => item.provider_id === link.provider_id);
      const missing = link && previous && await itemsOf(previous, caller).then(items => !items.some(item => item.item_id === link.item_id), () => false);
      const made = await directory!.invoke<WorkflowItemRef>(actionReferenceOf(station.create), { title, ...(request_id ? { request_id } : {}) });
      const table = { provider_id, item_id: made.subject.id, title: made.title }, added = await put(station, table.item_id, form, submissions, true);
      await recorded(formId, store => {
        const current = store.tableLink(formId);
        if (link && !missing) return;
        if (current?.provider_id !== link?.provider_id || current?.item_id !== link?.item_id || current?.automatic !== link?.automatic) return;
        store.linkTable(formId, { ...table, automatic: false });
        store.answersInTable(formId, table, submissions.map(submission => submission.id));
      });
      return { table, kind: made.subject.kind, added };
    },
    async follow(formId) {
      const link = read(store => store.tableLink(formId));
      if (!link?.automatic) return;
      try { await fill(formId); }
      // The answer is in. The results page says how many wait for the table and offers to put them in; nobody watches that page, so it is told too.
      catch {
        const { form, submissions: [first] } = read(store => store.waitingAnswers(formId));
        if (first) await notices?.stopped(form, link, first.id);
      }
    },
  };
}

/**
 * The answers as rows named by their own ids: a request id is one form's own, and another form in the same table may use it too. When an
 * answer came and from where goes into a table made of them (`whole`), and otherwise only where the table keeps it.
 */
function appendedRows(form: FormRecord, submissions: readonly FormSubmissionRecord[], whole: boolean) {
  const { keys, header, rows, facts, row_keys } = formResultsTable(form, submissions);
  return { columns: keys.slice(1).map((key, index) => ({ key, title: header[index + 1]!, ...(facts.includes(key) && !whole ? { optional: true } : {}) })),
    rows: rows.map((cells, index) => ({ key: row_keys[index]!, cells: cells.slice(1) })) };
}
