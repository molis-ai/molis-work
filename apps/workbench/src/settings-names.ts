import {
  ASSISTANT_COLORS, ASSISTANT_MANNERS, ASSISTANT_NAME_CHARS, ASSISTANT_SHAPES, type AssistantColor, type AssistantIdentity, type AssistantManner, type AssistantShape,
} from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { escapeHtml, icon, renderSettingsSection, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantTint, renderAssistantFace, renderAssistantOutline } from "./assistant-face.js";

const SHAPE_WORD = {
  disc: "workbench.names.shape-disc", clover: "workbench.names.shape-clover", tile: "workbench.names.shape-tile", pot: "workbench.names.shape-pot",
  bloom: "workbench.names.shape-bloom", leaf: "workbench.names.shape-leaf", cell: "workbench.names.shape-cell", pebble: "workbench.names.shape-pebble",
} as const satisfies Record<AssistantShape, string>;
const COLOR_WORD = {
  red: "workbench.names.color-red", orange: "workbench.names.color-orange", yellow: "workbench.names.color-yellow", olive: "workbench.names.color-olive",
  green: "workbench.names.color-green", cyan: "workbench.names.color-cyan", bay: "workbench.names.color-bay", blue: "workbench.names.color-blue",
  blueberry: "workbench.names.color-blueberry", aubergine: "workbench.names.color-aubergine", pomegranate: "workbench.names.color-pomegranate", clay: "workbench.names.color-clay",
} as const satisfies Record<AssistantColor, string>;
export const MANNER_WORD = {
  direct: ["workbench.names.manner-direct", "workbench.names.manner-direct-says"],
  gentle: ["workbench.names.manner-gentle", "workbench.names.manner-gentle-says"],
  lively: ["workbench.names.manner-lively", "workbench.names.manner-lively-says"],
} as const satisfies Record<AssistantManner, readonly [string, string]>;

/** One stop for the keyboard in each row: what is chosen, or the first when nothing is. */
const radio = (chosen: boolean, reachable: boolean) => `type="button" role="radio" aria-checked="${chosen}" tabindex="${chosen || reachable ? 0 : -1}"`;

/** Eight shapes, a picture of the person's own, twelve colours: the same rows in the first meeting and in Settings. */
export function renderLookPicker({ face, picture }: Pick<AssistantIdentity, "face" | "picture">): string {
  const shape = picture ? undefined : face?.shape;
  return `<div class="mw-look-shapes" role="radiogroup" aria-label="${t("workbench.names.shape")}">${
    ASSISTANT_SHAPES.map((one, at) => `<button ${radio(shape === one, !shape && at === 0)} data-look="shape:${one}" aria-label="${t(SHAPE_WORD[one])}">${renderAssistantOutline(one)}</button>`).join("")}
    <label class="mw-look-picture" title="${t("workbench.names.own-picture")}"${picture ? " data-chosen" : ""}>${icon("image")}<input type="file" accept="image/*" data-look-file aria-label="${t("workbench.names.own-picture")}"></label></div>
  <div class="mw-look-colors" role="radiogroup" aria-label="${t("workbench.names.color")}">${
    ASSISTANT_COLORS.map((one, at) => `<button ${radio(face?.color === one, !face && at === 0)} data-look="color:${one}" aria-label="${t(COLOR_WORD[one])}" style="--look:${assistantTint(one)}"></button>`).join("")}</div>`;
}

export const renderMannerPicker = (manner: AssistantManner): string => `<div class="mw-manners" role="radiogroup" aria-label="${t("workbench.names.manner")}">${
  ASSISTANT_MANNERS.map(one => `<button ${radio(manner === one, false)} data-manner="${one}"><small>${t(MANNER_WORD[one][0])}</small><span>${t(MANNER_WORD[one][1])}</span></button>`).join("")}</div>`;

/** Settings › Names before it is read: the page fills it itself (`browser/settings/names/entry.ts`). */
export const renderNamesSettings = (memoryHref: string): string => `<section class="settings-document names-settings" data-names-settings data-memory-href="${escapeHtml(memoryHref)}" aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${t("workbench.names.title")}</h1></header>
    <div data-names-body aria-live="polite"><p class="mw-settings-section__note">${t("workbench.names.reading")}</p></div>
  </section>`;

const nameField = (field: "name" | "call", value: string, label: string, placeholder: string) =>
  `<input class="names-field names-field--${field}" data-mw-plain-input data-names="${field}" maxlength="${ASSISTANT_NAME_CHARS}" autocomplete="off" spellcheck="false" value="${escapeHtml(value)}" aria-label="${label}" placeholder="${placeholder}">`;

/** `about`: what the person said of themselves, as memories keep it. None while that cannot be read. */
export function renderNamesBody(identity: AssistantIdentity, about: readonly { readonly memory_id: string; readonly text: string }[] | null, memoryHref: string): string {
  const { name, face, manner, call } = identity;
  return `<div class="names-head"><span class="names-face" data-names-face>${face ? renderAssistantFace(identity) : '<i class="names-caret"></i>'}</span>
      <div>${nameField("name", name, t("workbench.names.name"), t("workbench.names.no-name"))}
        <p class="mw-settings-section__note">${name ? t("workbench.names.name-about") : t("workbench.names.no-name-about")}
          <button type="button" class="names-meet" data-names-meet>${name || face ? t("workbench.names.meet-again") : t("workbench.names.meet")}</button></p></div></div>
    ${renderSettingsSection({ title: t.text("workbench.names.look"), id: "names-look-title", body: renderLookPicker(identity) })}
    ${renderSettingsSection({ title: t.text("workbench.names.manner"), id: "names-manner-title", body: renderMannerPicker(manner) })}
    ${renderSettingsSection({ title: t.text("workbench.names.you"), id: "names-you-title", lead: `<a class="mw-btn mw-btn--ghost mw-btn--sm" href="${escapeHtml(memoryHref)}">${t("workbench.names.see-memory")}</a>`,
      body: `<dl class="names-you"><div><dt>${t("workbench.names.call")}</dt><dd>${nameField("call", call, t("workbench.names.call-label"), t("workbench.names.call-label"))}</dd></div>
        <div><dt>${t("workbench.names.about")}</dt><dd>${about === null ? `<p class="mw-settings-section__note">${t("workbench.names.about-unread")}</p>` : about.map(one => `<p>${escapeHtml(one.text)}</p>`).join("")}
          <form data-names-add><input class="names-field" data-mw-plain-input name="said" autocomplete="off" aria-label="${t("workbench.names.say-more")}" placeholder="${t("workbench.names.say-more")}"></form></dd></div></dl>` })}`;
}
