import assert from "node:assert/strict";
import test from "node:test";
import { parse, type AtRule, type Node, type Rule } from "postcss";
import {
  CRAFT_FINISH_STYLES,
  FIELD_FOCUS_FORCED_COLORS,
  MICRO_INTERACTION_STYLES,
  PRIMITIVE_PLUGIN_STYLES,
  PRIMITIVE_STYLES,
  VISUAL_FOUNDATION_STYLES,
} from "@molis-ai/molis-work-design-system";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkPluginBaseStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
} from "../apps/workbench/dist/page-assets.js";

// P2-12: `[aria-invalid="true"]:focus-visible` retains its 2px red focus outline under workbench/settings
// CRAFT_FINISH_STYLES, and `@media (forced-colors: active)` restores a visible Highlight focus outline for
// every field whose resting focus ring relies on border-color or box-shadow.

interface ParsedRule {
  readonly order: number;
  readonly selector: string;
  readonly media: readonly string[];
  readonly decls: ReadonlyMap<string, string>;
}

function collectRules(css: string): ParsedRule[] {
  const root = parse(css);
  const rules: ParsedRule[] = [];
  let order = 0;
  const mediaStackFor = (node: Node): string[] => {
    const media: string[] = [];
    let current = node.parent;
    while (current) {
      if (current.type === "atrule" && (current as AtRule).name.toLowerCase() === "media") {
        media.unshift((current as AtRule).params.replace(/\s+/g, " ").trim());
      }
      current = current.parent;
    }
    return media;
  };
  root.walkRules((rule: Rule) => {
    const decls = new Map<string, string>();
    for (const child of rule.nodes ?? []) {
      if (child.type === "decl") decls.set(child.prop.toLowerCase(), child.value.replace(/\s+/g, " ").trim());
    }
    rules.push({
      order: order++,
      selector: rule.selector.replace(/\s+/g, " ").trim(),
      media: mediaStackFor(rule),
      decls,
    });
  });
  return rules;
}

const isOutlineHidden = (rule: ParsedRule) => {
  const outline = rule.decls.get("outline");
  return outline === "none" || outline === "0";
};

const isForcedColorsHighlight = (rule: ParsedRule) =>
  rule.media.some(m => /^\(\s*forced-colors\s*:\s*active\s*\)$/i.test(m))
  && rule.decls.get("outline") === "2px solid Highlight"
  && rule.decls.get("outline-offset") === "1px";

test("P2-12 CRAFT_FINISH_STYLES excludes aria-invalid fields and groups from its FIELD_FOCUS outline reset", () => {
  assert.equal(FIELD_FOCUS_FORCED_COLORS, "outline: 2px solid Highlight; outline-offset: 1px");
  const rules = collectRules(CRAFT_FINISH_STYLES);
  const fieldResetRules = rules.filter(
    rule => rule.media.length === 0 && isOutlineHidden(rule) && /\.(?:mw-input|mw-textarea|mw-select|mw-input-group)\b/.test(rule.selector),
  );
  assert.ok(fieldResetRules.length > 0, "expected CRAFT_FINISH_STYLES to keep its FIELD_FOCUS rule");
  for (const rule of fieldResetRules) {
    if (rule.selector.includes(".mw-input,") || rule.selector.includes(".mw-textarea") || rule.selector.includes(".mw-select")) {
      assert.match(
        rule.selector,
        /:not\([^)]*\[aria-invalid="true"\][^)]*\):focus-visible/,
        `CRAFT_FINISH_STYLES FIELD_FOCUS selector must exclude [aria-invalid="true"]: ${rule.selector}`,
      );
    }
    if (rule.selector.includes(".mw-input-group") && rule.selector.includes(":focus-within")) {
      assert.match(
        rule.selector,
        /\.mw-input-group:not\(:has\(\[aria-invalid="true"\]\)\):focus-within/,
        `CRAFT_FINISH_STYLES group FIELD_FOCUS selector must exclude invalid children: ${rule.selector}`,
      );
    }
  }
});

test("P2-12 shipped stylesheets parse cleanly and emit forced-colors Highlight focus fallbacks after FIELD_FOCUS resets", () => {
  const sheets: ReadonlyArray<{
    readonly name: string;
    readonly css: string;
    readonly requiredForcedColorsTokens: readonly string[];
    readonly expectInvalidGroupRule: boolean;
  }> = [
    {
      name: "workbench",
      css: renderMolisWorkWorkbenchStylesheet(),
      requiredForcedColorsTokens: [
        ".mw-input",
        ".mw-textarea",
        ".mw-select",
        ".mw-select-picker__trigger",
        ".mw-input-group",
        ".mw-number",
        ".mw-otp__cell",
        "[data-plain-field]",
      ],
      expectInvalidGroupRule: true,
    },
    {
      name: "settings",
      css: renderMolisWorkSettingsStylesheet(),
      requiredForcedColorsTokens: [
        ".mw-input",
        ".mw-textarea",
        ".mw-select",
        ".mw-select-picker__trigger",
        ".mw-input-group",
        ".mw-number",
        ".mw-otp__cell",
        "[data-plain-field]",
      ],
      expectInvalidGroupRule: true,
    },
    {
      name: "arrival",
      css: renderMolisWorkArrivalStylesheet(),
      requiredForcedColorsTokens: [
        ".mw-input",
        ".mw-textarea",
        ".mw-select",
        ".mw-select-picker__trigger",
        ".mw-input-group",
        ".mw-number",
        ".mw-otp__cell",
        "[data-plain-field]",
      ],
      expectInvalidGroupRule: true,
    },
    {
      name: "plugin-base",
      css: renderMolisWorkPluginBaseStylesheet(),
      requiredForcedColorsTokens: [
        ".mw-input",
        ".mw-textarea",
        ".mw-select",
        ".mw-select-picker__trigger",
        ".mw-input-group",
        ".mw-number",
      ],
      expectInvalidGroupRule: true,
    },
    {
      name: "visual-foundation",
      css: VISUAL_FOUNDATION_STYLES,
      requiredForcedColorsTokens: [
        ".mw-input",
        ".mw-textarea",
        ".mw-select",
        ".mw-select-picker__trigger",
        ".mw-input-group",
        ".mw-number",
        ".mw-otp__cell",
      ],
      expectInvalidGroupRule: true,
    },
  ];

  for (const { name, css, requiredForcedColorsTokens, expectInvalidGroupRule } of sheets) {
    const rules = collectRules(css);
    const forcedRules = rules.filter(isForcedColorsHighlight);
    assert.ok(forcedRules.length > 0, `${name}: expected @media (forced-colors: active) Highlight focus rules`);
    for (const token of requiredForcedColorsTokens) {
      const matchingForced = forcedRules.filter(rule => rule.selector.includes(token));
      assert.ok(matchingForced.length > 0, `${name}: missing forced-colors Highlight focus rule for ${token}`);
      const lastForced = matchingForced.at(-1)!;
      const lastReset = rules
        .filter(rule => rule.media.length === 0 && isOutlineHidden(rule) && rule.selector.includes(token) && /:focus(?:-visible|-within)?/.test(rule.selector))
        .filter(rule => !rule.selector.includes(".mw-input-group .mw-input") && !rule.selector.includes(".mw-number .mw-input"))
        .at(-1);
      if (lastReset) {
        assert.ok(
          lastForced.order > lastReset.order || (name === "arrival" && lastReset.selector.startsWith(".login-sheet")),
          `${name}: forced-colors rule for ${token} must follow or out-specify its outline-hiding focus rule`,
        );
      }
    }
    if (expectInvalidGroupRule) {
      const invalidGroupFocus = rules.find(
        rule => rule.media.length === 0
          && rule.selector.includes(":focus-within")
          && rule.decls.get("outline") === "2px solid var(--red)"
          && rule.decls.get("outline-offset") === "1px",
      );
      assert.ok(invalidGroupFocus, `${name}: missing danger focus-within rule for invalid .mw-input-group/.mw-number`);
    }
  }

  // Verify standalone design-system exports carry their own forced-colors rules as well.
  for (const [label, css, token] of [
    ["PRIMITIVE_PLUGIN_STYLES", PRIMITIVE_PLUGIN_STYLES, ".mw-input"],
    ["PRIMITIVE_STYLES", PRIMITIVE_STYLES, ".mw-otp__cell"],
    ["MICRO_INTERACTION_STYLES", MICRO_INTERACTION_STYLES, "[data-plain-field]"],
    ["CRAFT_FINISH_STYLES", CRAFT_FINISH_STYLES, ".mw-select-picker__trigger"],
  ] as const) {
    const forced = collectRules(css).filter(rule => isForcedColorsHighlight(rule) && rule.selector.includes(token));
    assert.ok(forced.length > 0, `${label}: expected forced-colors Highlight focus rule containing ${token}`);
  }

  // Verify plugin-base trigger invalid focus rule follows its base (0,3,1) FIELD_FOCUS rule.
  const pluginRules = collectRules(renderMolisWorkPluginBaseStylesheet());
  const baseTrigger = pluginRules.find(
    rule => rule.media.length === 0 && rule.selector === "body.immersive-workbench .mw-select-picker__trigger:focus-visible",
  );
  const invalidTrigger = pluginRules.find(
    rule => rule.media.length === 0 && rule.selector === 'body.immersive-workbench .mw-select-picker__trigger[aria-invalid="true"]:focus-visible',
  );
  assert.ok(baseTrigger && invalidTrigger, "plugin-base must define both base and aria-invalid trigger focus rules");
  assert.ok(invalidTrigger.order > baseTrigger.order, "plugin-base invalid trigger focus rule must follow base rule");
  assert.equal(invalidTrigger.decls.get("outline"), "2px solid var(--red)");
});
