import type { ActionExecutionContext, ActionView, WorkflowAppendResult, WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { actionReferenceOf, readPages } from "@molis-ai/molis-work-plugin-sdk";
import type { FormRecord, FormSubmissionRecord } from "./contract.js";
import { formResultsTable } from "./fillpage.js";
import { formErrors, notify, type FormStores } from "./store.js";

/** The table a form's answers go to, whichever plugin keeps it. */
export interface FormTable { readonly provider_id: string; readonly item_id: string; readonly title: string }
/** `automatic`: a new answer goes in as it arrives. The person turns it on. */
export interface FormTableLink extends FormTable { readonly automatic: boolean }

/**
 * What the results page shows: the table in use and how many answers it still lacks, and where else they could go.
 * `stopped`: the plugin that keeps the table is not in use here. `missing`: the plugin is, and the table is gone.
 */
export interface FormTableStatus {
  readonly link: (FormTableLink & { readonly state: "ready" | "stopped" | "missing" }) | null;
  readonly waiting: number;
  readonly tables: readonly (FormTable & { readonly provider_title: string })[];
  /** Where a new table can be made of the answers. */
  readonly stations: readonly { readonly station: string; readonly provider_id: string; readonly title: string }[];
}

interface TableStation { readonly provider_id: string; readonly station: string; readonly title: string; readonly list: ActionView; readonly append: ActionView; readonly receives: boolean }

/** Every plugin in this space whose content station takes rows, found by what it declares. */
async function tableStations(directory: PluginActionDirectory): Promise<TableStation[]> {
  const found = new Map<string, Partial<Record<string, ActionView>>>();
  for (const view of await directory.discover()) {
    const station = view.action.workflow_content;
    if (!station || !view.availability.available) continue;
    const key = JSON.stringify([view.provider.provider_id, station.id]);
    found.set(key, { ...found.get(key), [station.role]: view });
  }
  return [...found.values()].flatMap(({ list, append, receive }) => list && append ? [{ provider_id: append.provider.provider_id, station: append.action.workflow_content!.id,
    title: append.provider.title, list, append, receives: Boolean(receive) }] : []);
}

export interface FormTables {
  status(formId: string, caller: ActionExecutionContext): Promise<FormTableStatus>;
  link(formId: string, target: Pick<FormTable, "provider_id" | "item_id"> | null, automatic: boolean, caller: ActionExecutionContext): Promise<void>;
  /** Puts in the answers the table lacks, each once however often this runs. */
  fill(formId: string, caller: ActionExecutionContext): Promise<{ added: number }>;
  /** After an answer is in: the ones waiting go to the table when the person asked for that. An answer is never lost or refused for the table's sake. */
  follow(formId: string, caller: ActionExecutionContext): Promise<void>;
}

/** The table's plugin is asked as the person who asked this one, so a table they may not write stays as it is. */
export function createFormTables(stores: FormStores, directory: PluginActionDirectory | undefined): FormTables {
  const { read, write } = stores;
  const stations = async () => directory ? tableStations(directory) : [];
  const itemsOf = async (station: TableStation, caller: ActionExecutionContext) => {
    const items: WorkflowStartItem[] = [];
    for await (const page of readPages(request => directory!.invoke<Page<WorkflowStartItem>>(actionReferenceOf(station.list), request), caller.execution_signal ?? caller.signal ?? new AbortController().signal)) items.push(...page.items);
    return items;
  };
  const fill = async (formId: string, caller: ActionExecutionContext) => {
    const { form, link, submissions } = read(store => store.waitingAnswers(formId));
    if (!link) throw formErrors.table_unavailable("The form has no table", { key: "form.error.table-none" });
    if (!submissions.length) return { added: 0 };
    const station = (await stations()).find(item => item.provider_id === link.provider_id);
    if (!station) throw formErrors.table_unavailable("The table's plugin is not in use here", { key: "form.table.stopped" });
    const { added } = await directory!.invoke<WorkflowAppendResult>(actionReferenceOf(station.append), { item_id: link.item_id, ...appendedRows(form, submissions) });
    await caller.beforeEffect();
    await write(caller, store => store.answersInTable(formId, link, submissions.map(submission => submission.id)));
    notify(stores, caller, formId, ["self"]);
    return { added };
  };
  return {
    fill,
    async status(formId, caller) {
      const { link, waiting } = read(store => { const link = store.tableLink(formId); return { link, waiting: link ? store.waitingAnswers(formId).submissions.length : 0 }; });
      const available = await stations();
      const tables = (await Promise.all(available.map(async station => (await itemsOf(station, caller))
        .map(item => ({ provider_id: station.provider_id, item_id: item.item_id, title: item.title, provider_title: station.title }))))).flat();
      const shown = link && tables.find(table => table.provider_id === link.provider_id && table.item_id === link.item_id);
      return {
        link: link && { ...link, title: shown?.title ?? link.title,
          state: shown ? "ready" : available.some(station => station.provider_id === link.provider_id) ? "missing" : "stopped" },
        waiting,
        tables,
        stations: available.filter(station => station.receives).map(({ station, provider_id, title }) => ({ station, provider_id, title })),
      };
    },
    async link(formId, target, automatic, caller) {
      const current = read(store => store.tableLink(formId));
      let next: FormTableLink | null = null;
      if (target && current?.provider_id === target.provider_id && current.item_id === target.item_id) next = { ...current, automatic };
      else if (target) {
        const station = (await stations()).find(item => item.provider_id === target.provider_id);
        const table = station && (await itemsOf(station, caller)).find(item => item.item_id === target.item_id);
        if (!table) throw formErrors.table_unavailable("The chosen table is not here", { key: "form.table.missing" });
        next = { ...target, title: table.title, automatic };
      }
      await caller.beforeEffect();
      await write(caller, store => store.linkTable(formId, next));
      notify(stores, caller, formId, ["self"]);
      if (next?.automatic) await this.follow(formId, caller);
    },
    async follow(formId, caller) {
      if (!read(store => store.tableLink(formId)?.automatic)) return;
      try { await fill(formId, caller); }
      catch { /* The answer is in. The results page says how many wait for the table and offers to put them in. */ }
    },
  };
}

/** The answers as rows named by their own ids. When they came and from where goes in only where the table already keeps it. */
function appendedRows(form: FormRecord, submissions: readonly FormSubmissionRecord[]) {
  const { keys, header, rows, facts } = formResultsTable(form, submissions);
  return { columns: keys.map((key, index) => ({ key, title: header[index]!, ...(facts.includes(key) ? { optional: true } : {}) })), rows: rows.map(cells => ({ key: cells[0]!, cells })) };
}
