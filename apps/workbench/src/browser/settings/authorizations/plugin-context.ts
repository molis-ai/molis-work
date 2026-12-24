import type { ObservationQueryInput, ObservationQueryOutput } from "@molis-ai/molis-work-contracts/services/observation";
import { PLUGIN_CONTEXT_ITEM_IDS, PLUGIN_CONTEXT_PROVIDER_ID, pluginContextCapability, type PluginContextItem, type PluginContextSettings } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { renderSettingRow, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { problem } from "./controls.js";

type PluginRow = PluginContextSettings["plugins"][number];
interface LastRead { readonly item: PluginContextItem; readonly at: string }

const API = "/api/settings/plugin-context";
/** Enough of the latest reads to tell each plugin's last one; a plugin none of them names shows none. */
const RECENT_READS = 500;
const ITEM_OF = new Map(PLUGIN_CONTEXT_ITEM_IDS.map(item => [pluginContextCapability(item) as string, item]));
const ITEM_WORD = {
  message: "workbench.plugin-context.message",
  conversation: "workbench.plugin-context.conversation",
  files: "workbench.plugin-context.files",
  materials: "workbench.plugin-context.materials",
  skills: "workbench.plugin-context.skills",
  page: "workbench.plugin-context.page",
  selection: "workbench.plugin-context.selection",
  object: "workbench.plugin-context.object",
  work: "workbench.plugin-context.work",
  role: "workbench.plugin-context.role",
  workspace: "workbench.plugin-context.workspace",
  plan: "workbench.plugin-context.plan",
} satisfies Record<PluginContextItem, string>;
const STATE_WORD = {
  on: "workbench.plugin-context-settings.state-on",
  some: "workbench.plugin-context-settings.state-some",
  off: "workbench.plugin-context-settings.state-off",
};

/**
 * 「插件能看到的工作内容」: one switch for every plugin, then each plugin's own, then its items; under it, whether each plugin's AI may use the
 * side panel's browser and the computer. Only what the person turned off is kept.
 */
export function pluginContextView(part: (name: string) => HTMLElement) {
  const ui = globalThis.t.text;
  const section = part("context"), all = part("context-all") as HTMLInputElement, hint = part("context-hint"), fold = part("context-plugins") as HTMLDetailsElement;
  const list = part("context-list"), records = part("context-records"), error = part("context-error"), panel = part("side-panel"), panelList = part("side-panel-list");
  let state: PluginContextSettings | null = null, reads: ReadonlyMap<string, LastRead> = new Map();
  let saving = false, readsAsked = false;

  const toggle = (name: string, checked: boolean, disabled: boolean, plugin_uuid: string, item?: PluginContextItem) => renderSettingRow({ name, label: true, className: "mw-setting-row--sub",
    control: renderSwitch({ checked, disabled, attrs: { "data-context-plugin": plugin_uuid, ...(item ? { "data-context-item": item } : {}) } }) });

  const summaryOf = ({ plugin_uuid, enabled, off }: PluginRow) => {
    const count = off.length, last = reads.get(plugin_uuid);
    const now = ui(STATE_WORD[!state!.enabled || !enabled || count === PLUGIN_CONTEXT_ITEM_IDS.length ? "off" : count ? "some" : "on"], { count });
    return last ? ui("workbench.plugin-context-settings.last-read", { state: now, item: ui(ITEM_WORD[last.item]), time: { kind: "date", at: last.at, style: "datetime" } }) : now;
  };

  /** Draws the rows again and leaves the keyboard on the switch it was on. */
  function redraw(box: HTMLElement, rows: string) {
    const focused = [...box.querySelectorAll("input")].indexOf(document.activeElement as HTMLInputElement);
    box.innerHTML = rows;
    if (focused >= 0) box.querySelectorAll("input")[focused]?.focus({ preventScroll: true });
  }

  function paint() {
    section.hidden = !state && error.hidden;
    if (!state) return;
    const { enabled, plugins } = state;
    all.checked = enabled;
    all.disabled = saving;
    hint.textContent = ui(enabled ? "workbench.plugin-context-settings.all-on" : "workbench.plugin-context-settings.all-off");
    const asking = plugins.filter(plugin => plugin.side_panel !== undefined);
    panel.hidden = !asking.length;
    redraw(panelList, asking.map(({ plugin_uuid, title, side_panel }) => renderSettingRow({ name: title, label: true,
      control: renderSwitch({ checked: side_panel, disabled: saving, attrs: { "data-context-plugin": plugin_uuid, "data-context-side-panel": true } }) })).join(""));
    if (!fold.open) return;
    const open = new Set([...list.querySelectorAll<HTMLDetailsElement>("details[open]")].map(node => node.dataset.pluginContext));
    // First what the person turned off, then the plugins that read lately, the rest by name as the Host lists them.
    const at = ({ plugin_uuid }: PluginRow) => reads.get(plugin_uuid)?.at ?? "", touched = ({ enabled, off }: PluginRow) => Number(!enabled || off.length > 0);
    redraw(list, [...plugins].sort((a, b) => touched(b) - touched(a) || at(b).localeCompare(at(a))).map(plugin => renderSettingRow({
      name: plugin.title, hint: summaryOf(plugin), attrs: { "data-plugin-context": plugin.plugin_uuid },
      fold: { label: ui("workbench.plugin-context-settings.adjust"), open: open.has(plugin.plugin_uuid), body: toggle(ui("workbench.plugin-context-settings.one"), plugin.enabled, saving || !enabled, plugin.plugin_uuid)
        + PLUGIN_CONTEXT_ITEM_IDS.map(item => toggle(ui(ITEM_WORD[item]), !plugin.off.includes(item), saving || !enabled || !plugin.enabled, plugin.plugin_uuid, item)).join("") },
    })).join(""));
  }

  async function save(body: { plugin_uuid?: string; item?: string; side_panel?: true; enabled: boolean }) {
    if (saving) return;
    saving = true;
    error.hidden = true;
    try { state = await molisWorkRequest<PluginContextSettings>(API, { method: "POST", body }); }
    catch (failure) { if (section.isConnected) problem(error, failure); }
    finally { saving = false; paint(); }
  }

  /** Who read what last, from the work records: they hold that a plugin read an item and when, never what it read. */
  async function readRecords() {
    if (!fold.open || readsAsked) return;
    readsAsked = true;
    const query: ObservationQueryInput = { use: "lookback", all_projects: true, provider_id: PLUGIN_CONTEXT_PROVIDER_ID, outcomes: ["succeeded"], newest_first: true, limit: RECENT_READS };
    let note = "";
    try {
      const found = await molisWorkRequest<ObservationQueryOutput>("/api/observation/records", { method: "POST", body: query }), latest = new Map<string, LastRead>();
      for (const record of found.records) {
        const plugin = record.subjects.find(subject => subject.kind === "plugin")?.id, item = ITEM_OF.get(String(record.detail.action));
        if (plugin && item && !record.detail.empty && !latest.has(plugin)) latest.set(plugin, { item, at: record.coalesced?.last_at ?? record.occurred_at });
      }
      reads = latest;
      if (found.recording.state === "paused") note = ui("workbench.plugin-context-settings.paused");
    } catch { note = ui("workbench.plugin-context-settings.records-unavailable"); }
    records.textContent = note;
    records.hidden = !note;
    if (section.isConnected) paint();
  }

  all.addEventListener("change", () => void save({ enabled: all.checked }));
  for (const box of [list, panelList]) box.addEventListener("change", event => {
    const input = event.target as HTMLInputElement, { contextPlugin: plugin_uuid, contextItem: item, contextSidePanel } = input.dataset;
    if (plugin_uuid) void save({ plugin_uuid, ...(item ? { item } : {}), ...(contextSidePanel === undefined ? {} : { side_panel: true as const }), enabled: input.checked });
  });
  fold.addEventListener("toggle", () => { paint(); void readRecords(); });

  return {
    read: () => molisWorkRequest<PluginContextSettings>(API),
    show(result: PromiseSettledResult<PluginContextSettings>) {
      if (saving) return;
      if (result.status === "fulfilled") { state = result.value; error.hidden = true; readsAsked = false; }
      else problem(error, result.reason);
      paint();
      void readRecords();
    },
  };
}
