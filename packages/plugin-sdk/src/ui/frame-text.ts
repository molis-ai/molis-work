import type { OwnedTextRef, TextArgs, TextDateOptions, TextDateStyle, TextNumberStyle, UiFormatTool, UiSayOptions, UiSayTool, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

// Built-in clients read the Workbench frame's language tools lazily on call so factories can load
// before installLanguageText runs (PFT-02). Standalone callers resolve #ui-text directly to text.js.
export * from "./text.js";

type FrameTextGlobals = typeof globalThis & {
  t: UiTextTool;
  say: UiSayTool;
  format: UiFormatTool;
};

const frameText = (): FrameTextGlobals => globalThis as FrameTextGlobals;

export const t: UiTextTool = /* @__PURE__ */ Object.assign(
  (key: string, args?: TextArgs) => frameText().t(key, args),
  { text: (key: string, args?: TextArgs) => frameText().t.text(key, args) },
);

export const say: UiSayTool = /* @__PURE__ */ Object.assign(
  (ref: OwnedTextRef, options?: UiSayOptions) => frameText().say(ref, options),
  { text: (ref: OwnedTextRef, options?: UiSayOptions) => frameText().say.text(ref, options) },
);

export const format: UiFormatTool = {
  date: (at: string, style: TextDateStyle, options?: TextDateOptions) => frameText().format.date(at, style, options),
  number: (value: number, style?: TextNumberStyle) => frameText().format.number(value, style),
  list: /* @__PURE__ */ Object.assign(
    (items: readonly string[]) => frameText().format.list(items),
    { text: (items: readonly string[]) => frameText().format.list.text(items) },
  ),
};
