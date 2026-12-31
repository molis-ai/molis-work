import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test, { after } from "node:test";
import { decodePng } from "../scripts/visual/png.mjs";
import { VISUAL_FOUNDATION_STYLES } from "@molis-ai/molis-work-design-system";
import { renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ChromeHarness, type ChromePage } from "@molis-ai/molis-work-test-kit/browser";
import {
  renderMolisWorkArrivalStylesheet,
  renderMolisWorkPluginBaseStylesheet,
  renderMolisWorkSettingsStylesheet,
  renderMolisWorkWorkbenchStylesheet,
} from "../apps/workbench/dist/page-assets.js";

// P2-12 real browser computed-style regression: verifies Blink cascade, specificity, `:focus-visible`,
// `[aria-invalid="true"]` danger focus outlines, and `@media (forced-colors: active)` Highlight focus
// fallbacks across workbench, settings, arrival, plugin-frame, and standalone design-system sheets.

const directory = await mkdtemp(join(tmpdir(), "focus-a11y-e2e-"));
const harness = await ChromeHarness.start(directory);
after(async () => {
  await harness?.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});
const skip = harness ? false : "this machine has no Chrome";

interface FocusStyle {
  readonly id: string;
  readonly matchesFocusVisible: boolean;
  readonly outlineStyle: string;
  readonly outlineWidth: string;
  readonly outlineOffset: string;
  readonly outlineColor: string;
  readonly borderColor: string;
}

interface SurfaceCase {
  readonly name: string;
  readonly bodyClass: string;
  readonly sheet: () => string;
  readonly includeOtpAndPlain: boolean;
  readonly includeLoginSheetGroup: boolean;
}

const SURFACES: readonly SurfaceCase[] = [
  {
    name: "workbench",
    bodyClass: "immersive-workbench",
    sheet: renderMolisWorkWorkbenchStylesheet,
    includeOtpAndPlain: true,
    includeLoginSheetGroup: false,
  },
  {
    name: "settings",
    bodyClass: "settings-page project-preferences-page",
    sheet: renderMolisWorkSettingsStylesheet,
    includeOtpAndPlain: true,
    includeLoginSheetGroup: false,
  },
  {
    name: "arrival",
    bodyClass: "arrival-page immersive-workbench",
    sheet: renderMolisWorkArrivalStylesheet,
    includeOtpAndPlain: true,
    includeLoginSheetGroup: true,
  },
  {
    name: "plugin-base-workbench",
    bodyClass: "immersive-workbench",
    sheet: renderMolisWorkPluginBaseStylesheet,
    includeOtpAndPlain: false,
    includeLoginSheetGroup: false,
  },
  {
    name: "plugin-base-settings",
    bodyClass: "settings-page project-preferences-page",
    sheet: renderMolisWorkPluginBaseStylesheet,
    includeOtpAndPlain: false,
    includeLoginSheetGroup: false,
  },
  {
    name: "visual-foundation",
    bodyClass: "",
    sheet: () => VISUAL_FOUNDATION_STYLES,
    includeOtpAndPlain: false,
    includeLoginSheetGroup: false,
  },
];

let pageIndex = 0;

async function openSurface(surface: SurfaceCase): Promise<ChromePage> {
  const css = surface.sheet().replace(/@font-face\s*\{[^}]*\}/g, "");
  const file = join(directory, `focus-${pageIndex++}-${surface.name}.html`);
  await writeFile(
    file,
    `<!doctype html><html lang="zh" data-theme="light" data-resolved-theme="light" data-ui-skin="garden-pottery@1"><head><meta charset="utf-8"><style>${css}
      html, body { margin: 0; padding: 16px; display: block; }
      .probe-red { outline: 2px solid var(--red); }
      .probe-ring { border: 1px solid var(--control-ring); }
      .probe-highlight { outline: 2px solid Highlight; }
    </style></head><body class="${surface.bodyClass}" data-ui-skin="garden-pottery@1">
      <span id="probe-red" class="probe-red"></span>
      <span id="probe-ring" class="probe-ring"></span>
      <span id="probe-highlight" class="probe-highlight"></span>
      <button type="button" id="start-btn">Start</button>
      <!-- A standalone action in a row, not a grid item stretched by the settings page. -->
      <div>${renderButton({ label: "Go", size: "md", attrs: { id: "medium-action" } })}</div>
      <input id="valid-input" class="mw-input" type="text" value="ok">
      <input id="invalid-input" class="mw-input" type="text" aria-invalid="true" value="bad">
      <textarea id="valid-textarea" class="mw-textarea">ok</textarea>
      <textarea id="invalid-textarea" class="mw-textarea" aria-invalid="true">bad</textarea>
      <select id="valid-select" class="mw-select"><option>A</option></select>
      <select id="invalid-select" class="mw-select" aria-invalid="true"><option>A</option></select>
      <button type="button" id="valid-picker" class="mw-select mw-select-picker__trigger" role="combobox">A</button>
      <button type="button" id="invalid-picker" class="mw-select mw-select-picker__trigger" role="combobox" aria-invalid="true">A</button>
      <button type="button" id="invalid-custom-picker" class="mw-select-picker__trigger custom-select" role="combobox" aria-invalid="true">A</button>
      <div id="valid-group" class="mw-input-group"><input id="valid-group-input" class="mw-input" type="text" value="ok"></div>
      <div id="invalid-group" class="mw-input-group"><input id="invalid-group-input" class="mw-input" type="text" aria-invalid="true" value="bad"></div>
      <div id="valid-number" class="mw-number"><input id="valid-number-input" class="mw-input" type="number" value="1"></div>
      <div id="invalid-number" class="mw-number"><input id="invalid-number-input" class="mw-input" type="number" aria-invalid="true" value="1"></div>
      <input id="otp-cell" class="mw-otp__cell" type="text" maxlength="1" value="1">
      <input id="plain-field" class="mw-input" data-plain-field type="text" value="title">
      ${surface.includeLoginSheetGroup ? '<div class="login-sheet"><div id="login-invalid-group" class="mw-input-group"><input id="login-invalid-group-input" class="mw-input" type="password" aria-invalid="true" value="x"></div></div>' : ""}
    </body></html>`,
  );
  const page = await harness!.page();
  await page.viewport(1024, 900);
  await page.command("Page.navigate", { url: pathToFileURL(file).href });
  await page.wait("document.readyState === 'complete' && Boolean(document.getElementById('plain-field'))");
  return page;
}

async function tabFocusAndMeasure(page: ChromePage, focusId: string, measureId = focusId): Promise<FocusStyle> {
  // Place focus on a preceding sentinel button then dispatch a real keyboard Tab so Blink activates :focus-visible.
  await page.evaluate(`(() => {
    const target = document.getElementById(${JSON.stringify(focusId)});
    let sentinel = document.getElementById("__tab-sentinel");
    if (!sentinel) {
      sentinel = document.createElement("button");
      sentinel.id = "__tab-sentinel";
      sentinel.type = "button";
      sentinel.textContent = "s";
    }
    target.before(sentinel);
    sentinel.focus();
  })()`);
  await page.command("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await page.command("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  return page.evaluate<FocusStyle>(`(() => {
    const focused = document.getElementById(${JSON.stringify(focusId)});
    const measured = document.getElementById(${JSON.stringify(measureId)});
    const s = getComputedStyle(measured);
    return {
      id: document.activeElement?.id ?? "",
      matchesFocusVisible: focused.matches(":focus-visible"),
      outlineStyle: s.outlineStyle,
      outlineWidth: s.outlineWidth,
      outlineOffset: s.outlineOffset,
      outlineColor: s.outlineColor,
      borderColor: s.borderColor,
    };
  })()`);
}

// Read the actual paint. Measuring just the DOM boxes misses a full-height ghost outline
// beside a compact primary action, since both answer to a finger across the same 44px.
test("single-line actions share a compact face across sizes, variants and states", { skip }, async () => {
  const page = await openSurface(SURFACES[0]!);
  const buttons = [
    renderButton({ label: "开始办" }),
    renderButton({ label: "不用", variant: "ghost" }),
    renderButton({ label: "这类别再提", variant: "ghost" }),
    renderButton({ label: "自定义首页", variant: "ghost", icon: "tune" }),
    renderButton({ label: "取消", variant: "secondary", size: "md" }),
    renderButton({ label: "继续", size: "lg", key: "↵" }),
    renderButton({ label: "删除", variant: "danger" }),
    renderButton({ label: "移到废纸篓", variant: "danger-outline", href: "/trash" }),
    renderButton({ label: "刷新", variant: "secondary", iconOnly: true, icon: "refresh", size: "icon" }),
    renderButton({ label: "正在保存", variant: "secondary", icon: "check", loading: true }),
    renderButton({ label: "停用", disabled: true }),
  ].join("");
  await page.evaluate(`(() => {
    const row = document.createElement('div');
    row.id = 'actions';
    row.style.cssText = 'position:fixed;inset:0;z-index:1;display:flex;flex-wrap:wrap;gap:4px;align-content:start;align-items:center;padding:16px;background:#789abc';
    row.innerHTML = ${JSON.stringify(buttons)};
    document.body.append(row);
  })()`);
  for (const [width, touch, theme] of [[390, false, "light"], [390, true, "light"], [600, false, "dark"], [1024, true, "dark"]] as const) {
    await page.viewport(width, 844);
    await page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
    await page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
    const boxes = await page.evaluate<{ label: string; x: number; y: number; w: number; h: number; hit: boolean }[]>(`(async () => {
      document.documentElement.dataset.resolvedTheme = "${theme}";
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Array.from(document.querySelector('#actions').children, el => {
        const { left, top, width, height } = el.getBoundingClientRect(), x = Math.floor(left + width / 2);
        return { label: el.textContent, x, y: top, w: width, h: height,
          hit: el.disabled || [top + 1, top + height - 1].every(y => el.contains(document.elementFromPoint(x, y))) };
      });
    })()`);
    assert.equal(boxes.length, 11);
    const shot = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" });
    const image = decodePng(Buffer.from(shot.data, "base64"));
    for (const { label, x, y, w, h, hit } of boxes) {
      const context = `${label} at ${width}, ${theme}, touch=${touch}: ${w} × ${h}`;
      assert.ok(hit, context);
      if (!touch) { assert.equal(h, 28, context); continue; }
      assert.ok(w >= 44 && h >= 44, context);
      // Sample the centre column against the empty margin on the same row. This includes
      // both the thin edge of an unfilled button and the full background of a filled one.
      const painted = Array.from({ length: h }, (_, i) => i).filter(i => {
        const start = 4 * (image.width * (y + i) + 1);
        return [0, 1, 2].some(c => image.data[start + c] !== image.data[start + 4 * (x - 1) + c]);
      });
      assert.deepEqual([painted.at(0), painted.at(-1)], [(h - 28) / 2, (h + 28) / 2 - 1], context);
    }
  }
});

for (const surface of SURFACES) {
  test(`RAC-551 (${surface.name}): the SDK's medium action stays compact with a mouse and reachable by touch`, { skip }, async () => {
    const page = await openSurface(surface);
    await page.viewport(390, 844);
    assert.ok(await page.evaluate("document.getElementById('medium-action').matches('.mw-btn.mw-btn--md')"));
    const actions = [
      renderButton({ label: "帮助", variant: "ghost", attrs: { id: "help-action" } }),
      renderButton({ label: "关闭", variant: "link" }),
      renderButton({ label: "查看", variant: "link", href: "/details" }),
    ].join("");
    await page.evaluate(`document.getElementById('medium-action').insertAdjacentHTML('afterend', ${JSON.stringify(actions)})`);
    for (const touch of [false, true]) {
      await page.command("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 1 });
      await page.wait(`matchMedia('(pointer: coarse)').matches === ${touch}`);
      const { width, height } = await page.evaluate<{ width: number; height: number }>(
        "document.getElementById('medium-action').getBoundingClientRect().toJSON()",
      );
      const other = await page.evaluate<number[]>("['medium-action','help-action'].map(id => { const el = document.getElementById(id); return matchMedia('(pointer: coarse)').matches ? el.clientHeight : el.offsetHeight; })");
      assert.deepEqual(other, [28, 28], "both fills and outlines stay compact");
      if (touch) {
        assert.ok(Math.min(width, height) >= 44, `target is ${width}×${height}`);
        const links = await page.evaluate<[string, boolean, boolean][]>(`Array.from(document.querySelectorAll('button.mw-btn--link, a.mw-btn--link[href]'), el => {
          const { left, top, width, height } = el.getBoundingClientRect();
          const hit = [top + 1, top + height - 1].every(y => el.contains(document.elementFromPoint(left + width / 2, y)));
          return [el.tagName, Math.min(width, height) >= 44, hit];
        })`);
        assert.deepEqual(links, [["BUTTON", true, true], ["A", true, true]], "both kinds of link action keep their full touch target");
      } else {
        assert.equal(height, 28);
        assert.ok(width < 44, `the short label starts below the touch floor, measured ${width}×${height}`);
      }
    }
  });

  test(`P2-12 (${surface.name}): invalid fields keep 2px red focus outline and forced-colors restores Highlight focus`, { timeout: 60_000, skip }, async () => {
    const page = await openSurface(surface);

    const probes = await page.evaluate<{ red: string; ring: string }>(`({
      red: getComputedStyle(document.getElementById("probe-red")).outlineColor,
      ring: getComputedStyle(document.getElementById("probe-ring")).borderTopColor,
    })`);

    // 1. Normal mode: valid fields preserve FIELD_FOCUS (thin --control-ring edge, no outer outline).
    for (const [focusId, measureId] of [
      ["valid-input", "valid-input"],
      ["valid-textarea", "valid-textarea"],
      ["valid-select", "valid-select"],
      ["valid-group-input", "valid-group"],
      ["valid-number-input", "valid-number"],
    ] as const) {
      const style = await tabFocusAndMeasure(page, focusId, measureId);
      assert.equal(style.id, focusId, `${surface.name} ${focusId} should receive keyboard focus`);
      assert.equal(style.matchesFocusVisible, true, `${surface.name} ${focusId} should match :focus-visible`);
      assert.equal(style.outlineStyle, "none", `${surface.name} valid ${measureId} should keep FIELD_FOCUS outline: none`);
      assert.equal(style.borderColor, probes.ring, `${surface.name} valid ${measureId} should keep --control-ring border`);
    }

    // 2. Normal mode: invalid fields retain CONTAINED_FOCUS_DANGER (2px solid var(--red), 1px offset).
    for (const [focusId, measureId] of [
      ["invalid-input", "invalid-input"],
      ["invalid-textarea", "invalid-textarea"],
      ["invalid-select", "invalid-select"],
      ["invalid-picker", "invalid-picker"],
      ["invalid-custom-picker", "invalid-custom-picker"],
      ["invalid-group-input", "invalid-group"],
      ["invalid-number-input", "invalid-number"],
      ...(surface.includeLoginSheetGroup ? ([["login-invalid-group-input", "login-invalid-group"]] as const) : []),
    ] as const) {
      const style = await tabFocusAndMeasure(page, focusId, measureId);
      assert.equal(style.id, focusId, `${surface.name} ${focusId} should receive keyboard focus`);
      assert.equal(style.matchesFocusVisible, true, `${surface.name} ${focusId} should match :focus-visible`);
      assert.equal(style.outlineStyle, "solid", `${surface.name} invalid ${measureId} must show a solid focus outline`);
      assert.equal(style.outlineWidth, "2px", `${surface.name} invalid ${measureId} must keep 2px danger outline`);
      assert.equal(style.outlineOffset, "1px", `${surface.name} invalid ${measureId} must keep 1px outline offset`);
      assert.equal(style.outlineColor, probes.red, `${surface.name} invalid ${measureId} must use var(--red) danger outline`);
    }

    // Grouped invalid inputs must not draw a double outline on the inner <input>.
    for (const innerId of ["invalid-group-input", "invalid-number-input"] as const) {
      const inner = await tabFocusAndMeasure(page, innerId, innerId);
      assert.equal(inner.outlineStyle, "none", `${surface.name} inner ${innerId} must not draw a double outline`);
    }

    // 3. Forced-colors mode: every field gets a visible 2px solid Highlight outline (1px offset), with no inner double ring.
    await page.command("Emulation.setEmulatedMedia", {
      features: [{ name: "forced-colors", value: "active" }],
    });
    const highlightColor = await page.evaluate<string>(`getComputedStyle(document.getElementById("probe-highlight")).outlineColor`);
    const forcedTargets: Array<readonly [string, string]> = [
      ["valid-input", "valid-input"],
      ["invalid-input", "invalid-input"],
      ["valid-textarea", "valid-textarea"],
      ["valid-select", "valid-select"],
      ["valid-picker", "valid-picker"],
      ["valid-group-input", "valid-group"],
      ["invalid-group-input", "invalid-group"],
      ["valid-number-input", "valid-number"],
      ["invalid-number-input", "invalid-number"],
      ...(surface.includeOtpAndPlain
        ? ([["otp-cell", "otp-cell"], ["plain-field", "plain-field"]] as const)
        : surface.name === "visual-foundation"
          ? ([["otp-cell", "otp-cell"]] as const)
          : []),
      ...(surface.includeLoginSheetGroup ? ([["login-invalid-group-input", "login-invalid-group"]] as const) : []),
    ];
    for (const [focusId, measureId] of forcedTargets) {
      const style = await tabFocusAndMeasure(page, focusId, measureId);
      assert.equal(style.id, focusId, `${surface.name} forced-colors ${focusId} focus`);
      assert.equal(style.matchesFocusVisible, true, `${surface.name} forced-colors ${focusId} :focus-visible`);
      assert.equal(style.outlineStyle, "solid", `${surface.name} forced-colors ${measureId} must show a solid focus outline`);
      assert.equal(style.outlineWidth, "2px", `${surface.name} forced-colors ${measureId} must show 2px outline`);
      assert.equal(style.outlineOffset, "1px", `${surface.name} forced-colors ${measureId} must keep 1px outline offset`);
      assert.equal(style.outlineColor, highlightColor, `${surface.name} forced-colors ${measureId} must use Highlight`);
    }
    for (const innerId of ["valid-group-input", "valid-number-input"] as const) {
      const inner = await tabFocusAndMeasure(page, innerId, innerId);
      assert.equal(inner.outlineStyle, "none", `${surface.name} forced-colors inner ${innerId} must not draw a double outline`);
    }
  });
}
