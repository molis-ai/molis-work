import assert from "node:assert/strict";
import { installedAppearanceChoices } from "@molis-ai/molis-work-service-appearance";

export function luminance(color: string | number[]): number {
  const channels = typeof color === "string" ? color.match(/[\d.]+/gu)?.map(Number) ?? [] : color;
  assert.ok(channels.length >= 3, JSON.stringify(color));
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
    const value = channels[index]! / 255;
    return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
}

export function assertReadable(ink: string | number[], background: string | number[], context = "") {
  const a = luminance(ink), b = luminance(background);
  assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, JSON.stringify({ context, ink, background }));
}

/** Measure the visible numbers on their opaque backgrounds, leaving the device preference alone. */
export async function assertNumberContrast(evaluate: <T>(expression: string) => Promise<T>, origin: string, ...selectors: string[]) {
  const skins = installedAppearanceChoices().skins.map(({ ref }) => `${ref.id}@${ref.revision}`);
  assert.ok(skins.length >= 5);
  const samples = await evaluate<{ selector: string; name: string; ground: string; ink: string }[]>(`(async () => {
    const sheet = document.createElement("link"), root = document.documentElement;
    sheet.rel = "stylesheet";
    sheet.href = ${JSON.stringify(origin + "/assets/ui-skin/folio-1.css")};
    const { uiSkin, resolvedTheme } = root.dataset, samples = [];
    try {
      await new Promise((resolve, reject) => { sheet.onload = resolve; sheet.onerror = reject; document.head.append(sheet); });
      for (const skin of ${JSON.stringify(skins)}) for (const theme of ["light", "dark"]) {
        root.dataset.uiSkin = skin;
        root.dataset.resolvedTheme = theme;
        for (const selector of ${JSON.stringify(selectors)}) {
          const number = document.querySelector(selector);
          if (!number?.checkVisibility()) throw Error("Missing number " + selector);
          const style = getComputedStyle(number);
          samples.push({ selector, name: skin + " " + theme, ground: style.backgroundColor, ink: style.color });
        }
      }
      return samples;
    } finally {
      for (const [key, value] of Object.entries({ uiSkin, resolvedTheme })) {
        if (value === undefined) delete root.dataset[key];
        else root.dataset[key] = value;
      }
      sheet.remove();
    }
  })()`);
  for (const selector of selectors) {
    const rows = samples.filter(sample => sample.selector === selector);
    assert.equal(new Set(rows.map(({ ground, ink }) => ground + ink)).size, skins.length * 2, selector);
    for (const { name, ground, ink } of rows) {
      assert.ok(ground.startsWith("rgb(") && ink.startsWith("rgb("), `${name} ${selector} ${ground} ${ink}`);
      assertReadable(ink, ground, `${name} ${selector}`);
    }
  }
}
