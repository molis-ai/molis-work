import assert from 'node:assert/strict';

/** Use the settings UI of an authenticated ChromeHarness page in the target personal space. */
export async function copyLocalProjectInBrowser(page, { origin, projectId, title, contentTitles, beforeConfirm }) {
  const dialog = '[data-sync-dialog][open]:last-of-type';
  const action = `${dialog} footer button:first-child`;
  const checkbox = `${dialog} input[type=checkbox][value=${JSON.stringify(projectId)}]`;
  const withinDialog = selector => `document.querySelector(${JSON.stringify(`${dialog} ${selector}`)})`;
  const hasText = (element, value) => `${element}?.textContent.includes(${value})`;
  const syncText = key => `globalThis.t?.text('workbench.settings-sync.${key}')`;
  const diagnostics = { describe: `Array.from(document.querySelectorAll('[role=alert]:not([hidden]), [data-sync-status]'), item => item.textContent).join(' | ')` };

  await page.command('Page.navigate', { url: `${origin}/settings/sync` });
  await page.wait("document.querySelector('[data-sync-tools]:not([hidden]) [data-sync-copy-local]')", diagnostics);
  await page.click('[data-sync-copy-local]');
  await page.wait(hasText(`document.querySelector(${JSON.stringify(checkbox)})?.labels[0]`, JSON.stringify(title)), diagnostics);
  await page.click(checkbox);
  assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll('${dialog} input:checked'), input => input.value)`), [projectId]);
  await page.wait(`${withinDialog('footer button:first-child')}?.textContent === ${syncText('copy-preview')}`, diagnostics);
  await page.click(action);
  await page.wait(`${withinDialog('h3')}?.textContent === ${JSON.stringify(title)}`, diagnostics);
  assert.deepEqual(await page.evaluate(`Array.from(document.querySelectorAll('${dialog} h3'), heading => heading.textContent)`), [title]);
  const preview = await page.evaluate(`Array.from(document.querySelectorAll('${dialog} p'), item => item.textContent)`);
  for (const contentTitle of contentTitles) {
    assert.ok(preview.some(line => line.startsWith(`${contentTitle} ·`)), `${contentTitle} absent from ${JSON.stringify(preview)}`);
  }
  await page.wait(`${withinDialog('footer button:first-child')}?.textContent === ${syncText('copy-confirm')}`, diagnostics);
  await beforeConfirm?.();
  await page.click(action);
  await page.wait(hasText(withinDialog('p'), syncText('copy-ready')), diagnostics);
}
