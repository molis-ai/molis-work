import assert from "node:assert/strict";
import test from "node:test";
import { terminalPalette } from "../apps/workbench/src/terminal-palette.js";
import { BASELINE_SKIN, CATEGORY_LABEL_KEYS, CRAFT_FINISH_STYLES } from "@molis-ai/molis-work-design-system";
import { parse } from "postcss";
import { CATEGORY_COLORS, CATEGORY_COLOR_IDS, categoryPickerStyles, STANDALONE_PAGE_COLORS } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";

const swatches = [
  "#6484CF", "#DF8055", "#397C62", "#BE567A", "#519EA7", "#DFAD48", "#9B72B1", "#D75F54",
  "#744F85", "#EDAA67", "#515591", "#DB809A", "#8F9C4F", "#477B99", "#A44950", "#7ABCA9",
  "#E9B69A", "#A8BB9A", "#C5ABCF", "#E8D293", "#AD7158", "#94AEBF", "#805C49", "#B58F9A",
];

test("the workbench and calendar offer the same named colors in garden order", () => {
  const labels = (file: string) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")).messages;
  const wb = labels("../apps/workbench/resources/locales/zh.json");
  const calendar = labels("../plugins/native/jelly/locales/zh.json");
  const names = "矢车菊 柿子 松绿 覆盆子 湖水 万寿菊 木槿 番茄 茄紫 枇杷 蓝莓 石竹 青橄榄 海湾蓝 石榴 海玻璃 杏粉 鼠尾草 丁香 奶油黄 陶土 雨蓝 榛果 蔷薇灰".split(" ");
  assert.deepEqual(CATEGORY_COLOR_IDS.map(id => CATEGORY_COLORS[id]), swatches);
  assert.deepEqual(CATEGORY_COLOR_IDS.map(id => wb[CATEGORY_LABEL_KEYS[id]]), names);
  assert.deepEqual(CATEGORY_COLOR_IDS.map(id => calendar["jelly.tone." + id]), names);
});

const channels = (color: string) => [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16));
function mix(color: string, paper: string, percent: number) {
  const bg = channels(paper);
  return "#" + channels(color).map((c, i) => Math.round((c * percent + bg[i]! * (100 - percent)) / 100)
    .toString(16).padStart(2, "0")).join("").toUpperCase();
}
function luminance(color: string) {
  return channels(color).map(x => x / 255)
    .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
    .reduce((total, x, i) => total + x * [0.2126, 0.7152, 0.0722][i]!, 0);
}
function contrast(a: string, b: string, minimum = 4.5) {
  const x = luminance(a), y = luminance(b);
  const ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  assert.ok(ratio >= minimum, `${a} over ${b} is ${ratio.toFixed(3)}, expected at least ${minimum}`);
}

for (const mode of ["light", "dark"] as const) {
  test(`Garden & Pottery ${mode}: status backgrounds, marks and type remain legible on their actual surfaces`, () => {
    const m = BASELINE_SKIN[mode];
    const hex = (key: string) => {
      const value = m[key];
      assert.equal(typeof value, "string", key);
      return value as string;
    };
    const light = mode === "light", percent = light ? 24 : 36, completed = light ? 11 : 17;
    assert.deepEqual(BASELINE_SKIN.ref, { id: "garden-pottery", revision: 1 });
    assert.deepEqual(["page", "popover", "ink", "ink-soft", "line", "accent"].map(hex), light
      ? ["#F7F1E7", "#FFF9F0", "#2A2420", "#6D625B", "#D8CEC1", "#A55D3B"]
      : ["#191A1D", "#242529", "#F4EDE4", "#C5B9AD", "#3D3F46", "#D68D68"]);
    const paper = hex("page");
    for (const role of ["desk", "nav-bg", "canvas", "paper", "panel", "surface"]) assert.equal(hex(role), paper, role);
    assert.equal(hex("nav-raised"), hex("popover"));
    assert.equal(hex("accent-soft"), mix(hex("accent"), paper, percent));
    for (const raw of swatches) {
      contrast(hex("text"), mix(raw, paper, percent));
      contrast(hex("text"), mix(raw, paper, completed));
    }
    for (const bg of ["page", "rail", "popover", "surface-soft"]) {
      for (const fg of ["ink", "muted", "accent-strong"]) contrast(hex(fg), hex(bg));
      for (const fg of ["line-strong", "accent"]) contrast(hex(fg), hex(bg), 3);
    }
    contrast(hex("accent"), hex("popover"));
    contrast(hex("accent-strong"), hex("accent-soft"));
    assert.equal(hex("hue-blue-soft"), light ? "#D4D7E1" : "#34405D");
    for (const [tone, role, raw] of [
      ["progress", "hue-blue", 0], ["attention", "amber", 5], ["hold", "hue-cyan", 4],
      ["blocked", "red", 14], ["done", "green", 2],
    ] as const) {
      assert.deepEqual(BASELINE_SKIN.shared["tone-" + tone], { role });
      assert.equal(hex(role + "-soft"), mix(swatches[raw]!, paper, tone === "done" ? completed : percent));
      contrast(hex(role), hex(role + "-soft"));
    }
    for (const [family, index] of Object.entries({
      gray: 23, brown: 22, orange: 1, yellow: 5, green: 2, mint: 15, cyan: 4,
      blue: 0, indigo: 10, purple: 6, pink: 3, red: 7, steel: 21, slate: 13,
    })) {
      const role = "hue-" + family;
      const bg = mix(swatches[index]!, paper, percent);
      assert.equal(hex(role + "-soft"), bg, family);
      contrast(hex(role), bg);
      contrast(hex(role + "-fill"), bg, 3);
    }
    for (const [name, index] of Object.entries({ slate: 0, blue: 13, ochre: 5, plum: 6, clay: 20 })) {
      const bg = mix(swatches[index]!, paper, percent);
      assert.equal(hex("mark-" + name + "-fill"), bg, name);
      contrast(hex("mark-" + name), bg);
    }
  });
}

for (const resolvedTheme of ["light", "dark"] as const) {
  test("terminal tracks " + resolvedTheme + " interface and preserves independent overrides", () => {
    const skin = BASELINE_SKIN[resolvedTheme];
    const opposite = resolvedTheme === "dark" ? "light" : "dark";
    const pinned = BASELINE_SKIN.terminal[opposite];
    const colors: Record<string, unknown> = { ...skin, ...pinned };
    const style = { color: "rgb(80, 86, 97)", getPropertyValue(name: string) { return String(colors[name.slice(2)] ?? ""); } };
    const follow = terminalPalette(style, { resolvedTheme, terminalTheme: "auto" }, false);
    assert.equal(follow.background, skin.paper);
    assert.equal(follow.foreground, skin.ink);
    assert.equal(follow.selectionBackground, skin["accent-soft"]);
    for (const hue of [follow.red, follow.yellow, follow.blue, follow.green, follow.cyan, follow.magenta]) {
      contrast(hue!, follow.background!);
    }
    const independent = terminalPalette(style, { resolvedTheme, terminalTheme: opposite }, false);
    assert.equal(independent.foreground, pinned["terminal-ink"]);
    assert.equal(independent.background, pinned.terminal);
    const plain = terminalPalette(style, { resolvedTheme, terminalTheme: opposite }, true);
    assert.equal(plain.foreground, style.color);
    assert.equal(plain.cursorAccent, skin.paper);
    assert.equal(plain.brightRed, skin["hue-red"]);
    colors["hue-blue"] = "#13579B";
    assert.equal(terminalPalette(style, { resolvedTheme, terminalTheme: "auto" }, false).blue, "#13579B");
  });
}

test("the picker ships all 24 usable channel values in the shared order", () => {
  const actual = new Map<string, string>();
  parse(categoryPickerStyles()).walkDecls(decl => {
    if (decl.prop.startsWith("--garden-")) actual.set(decl.prop.slice(9), decl.value);
  });
  assert.deepEqual([...actual.keys()], CATEGORY_COLOR_IDS);
  assert.deepEqual([...actual.values()], swatches);
});

test("offline HTML uses the default skin in both modes and keeps print light", () => {
  const modes = new Set<string>();
  parse(STANDALONE_PAGE_COLORS).walkRules(rule => {
    const dark = rule.parent?.type === "atrule";
    if (rule.parent?.type === "atrule") assert.equal(rule.parent.params, "screen and (prefers-color-scheme: dark)");
    const mode = dark ? "dark" : "light";
    const roles = new Map<string, string>();
    rule.walkDecls(decl => { roles.set(decl.prop, decl.value); });
    assert.equal(roles.get("color-scheme"), mode);
    for (const key of ["page", "popover", "ink", "muted", "action", "action-ink", "line-strong", "red", "accent-strong"]) {
      assert.equal(roles.get("--" + key), BASELINE_SKIN[mode][key], key);
    }
    contrast(roles.get("--action-ink")!, roles.get("--action")!);
    contrast(roles.get("--line-strong")!, roles.get("--popover")!, 3);
    modes.add(mode);
  });
  assert.equal(modes.size, 2);
});

test("P1-22 .assistant-side-action uses --accent-strong for WCAG AA text contrast", () => {
  const colors: string[] = [];
  parse(CRAFT_FINISH_STYLES).walkRules(/\.assistant-side-action$/u, rule => {
    rule.walkDecls("color", decl => {
      colors.push(decl.value);
    });
  });
  assert.ok(colors.length > 0, ".assistant-side-action declares a text color");
  assert.ok(colors.every(value => value.includes("--accent-strong")), `expected --accent-strong, got ${colors.join(", ")}`);
  assert.ok(colors.every(value => !/var\(--accent(?=[,)])/u.test(value)), `must not use low-contrast --accent for text: ${colors.join(", ")}`);
});
