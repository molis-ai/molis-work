/** Overflow rows have the tool's translated name, but no key. Press the visible row, never the tucked button. */
export async function pressSideTool(page: { click(selector: string): Promise<unknown>; evaluate<T>(expression: string): Promise<T> }, key: string) {
  const selector = `[data-side-tool="${key}"]:not([hidden])`;
  const name = await page.evaluate<string | null>(`(() => {
    const tool = document.querySelector(${JSON.stringify(selector)});
    return tool?.hasAttribute('data-tucked') ? tool.ariaLabel : null;
  })()`);
  if (!name) return page.click(selector);
  await page.click("[data-side-more]");
  const menu = ".side-tools-menu:popover-open";
  const index = await page.evaluate<number>(`[...document.querySelector('${menu}').children].findIndex(item => item.textContent.trim() === ${JSON.stringify(name)})`);
  if (index < 0) throw new Error(`Missing tool in overflow menu: ${name}`);
  await page.click(`${menu} > button:nth-child(${index + 1})`);
}

/** Reloading the workspace can restore an expanded block. Pressing its tool again would close it. */
export async function openSideTool(page: Parameters<typeof pressSideTool>[0], key: string) {
  const fold = `[data-side-block="${key}"]:not([hidden]) [data-side-fold]`;
  const open = await page.evaluate(`document.body.dataset.sideOpen === 'true' && document.querySelector(${JSON.stringify(fold)})?.ariaExpanded === 'true'`);
  if (!open) await pressSideTool(page, key);
}

type TabPage = { click(selector: string): Promise<unknown>; evaluate(expression: string): Promise<unknown> };

/** The layout button can move another tab or create an empty pane. Use the tab's own menu for a particular copy. */
async function tabAction(page: TabPage, action: "beside" | "to-side", id?: string) {
  const selector = id ? `[data-tab-id="${id}"]` : "[data-titlebar-tabs] [data-tab-id][aria-current], [data-tab-pane].is-focused [data-tab-id][aria-current]";
  await page.evaluate(`(() => {
    const tab = [...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.checkVisibility());
    if (!tab) throw new Error("No visible tab for ${action}");
    tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 20 }));
  })()`);
  await page.click(`[data-tab-menu-action="${action}"]`);
}

export const moveTabToSide = (page: TabPage, id?: string) => tabAction(page, "to-side", id);
export const copyTabBeside = (page: TabPage) => tabAction(page, "beside");

/** Search is available from the workspace keyboard shortcut. */
export const openGlobalSearch = "document.dispatchEvent(new KeyboardEvent('keydown', {key:'k', code:'KeyK', metaKey:true, bubbles:true, cancelable:true}))";

type Workbench = Pick<NonNullable<Awaited<ReturnType<typeof import("./goal-browser.js").openGoalBrowser>>>, "click" | "waitFor" | "evaluate">;

/** The open conversation hides both the project circle and the tool strip. */
export async function foldConversation(browser: Workbench) {
  if (await browser.evaluate("document.querySelector('button[data-dialog-open]').ariaExpanded === 'true'")) {
    await browser.click("[data-assistant-panel-close]");
    await browser.waitFor("document.querySelector('[data-assistant-panel]').hidden");
  }
}

/** The project's matters over the input (⌥L), every one of them. */
export async function openWorkOverview(browser: Pick<Workbench, "click" | "evaluate">) {
  await browser.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'KeyL', key: 'l', altKey: true }))");
  if (await browser.evaluate("document.querySelector('[data-work-overview-open]')?.checkVisibility()")) await browser.click("[data-work-overview-open]");
}

export async function selectMatter(browser: Workbench, id: string, name: string) {
  await foldConversation(browser);
  await browser.click("[data-bar-menu=projects]");
  const row = `[data-project-matters] [data-ml-pick="${id}"]`;
  await browser.waitFor(`document.querySelector('[data-mainline-search]')?.checkVisibility() || !!document.querySelector('${row}')`);
  if (await browser.evaluate("document.querySelector('[data-mainline-search]')?.checkVisibility()")) {
    await browser.evaluate(`{ const input = document.querySelector('[data-mainline-search]');
      input.value = ${JSON.stringify(name)}; input.dispatchEvent(new Event('input', { bubbles: true })); }`);
  } else if (!await browser.evaluate(`document.querySelector('${row}').checkVisibility()`)) {
    const group = `[data-ml-group-section]:has([data-ml-pick="${id}"]) [data-ml-group-toggle][aria-expanded=false]`;
    await browser.click(group);
  }
  await browser.waitFor(`document.querySelector('${row}')?.checkVisibility()`);
  await browser.click(row);
  await browser.waitFor(`document.querySelector('[data-bar-menu=projects]').ariaLabel.includes(${JSON.stringify(name)})`);
}
