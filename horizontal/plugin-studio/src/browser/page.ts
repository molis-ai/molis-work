import type { UiPluginClientHost } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, icon, type PluginIconName, renderButton, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";

export type StudioHost = UiPluginClientHost<HTMLElement, HTMLDialogElement, HTMLMediaElement>;

const STUDIO_PROVIDER = "system.plugin-studio";
/** A word as it is read. The frame's own `t` answers HTML: what goes into markup here is escaped where it is put there, and the rest is said as it is. */
export const t: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
export { escapeHtml as esc, icon };

/** The Studio's own actions, by the part of their name after `plugin_builder.`. */
export type StudioCalls = <Output>(action: string, input: Record<string, unknown>) => Promise<Output>;
export const studioCalls = (host: StudioHost): StudioCalls => (action, input) => host.invokeAction({ provider_id: STUDIO_PROVIDER, capability_id: `plugin_builder.${action}` }, input);

/** A button that asks the page for something: `act` names it, `value` says which. */
export const press = (act: string, label: string, options: Omit<Partial<MwButtonOptions>, "label" | "attrs"> & { readonly value?: string; readonly attrs?: Record<string, string | boolean | undefined> } = {}): string => {
  const { value, attrs, ...rest } = options;
  return renderButton({ variant: "ghost", size: "sm", ...rest, label, attrs: { "data-act": act, ...(value === undefined ? {} : { "data-value": value }), ...attrs } });
};
export const glyph = (name: PluginIconName): string => icon(name);
/** A region of the page that is drawn again by what changed in it (`paintReading`). */
export const key = (name: string): string => `data-reading-key="${escapeHtml(name)}"`;
