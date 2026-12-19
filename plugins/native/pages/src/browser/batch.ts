import { pickedRecords } from "./context.js";
import { saveOpen } from "./document.js";
import { closeEditor } from "./editor.js";
import { readDocuments } from "./library.js";
import { ask } from "./notes.js";
import type { PagesPage } from "./page.js";
import { pageTail } from "./request.js";
import type { PagesRecord } from "./types.js";

const uiText = globalThis.t;

/** One request for each, in the order shown. What went through is read back even when a later one is refused. */
async function forEach(page: PagesPage, records: readonly PagesRecord[], send: (record: PagesRecord) => Promise<unknown>) {
  const sent: string[] = [];
  try {
    for (const record of records) {
      await saveOpen(page, record.id);
      await send(record);
      sent.push(record.id);
    }
  } finally { if (sent.length) await readDocuments(page, sent); }
}

/** Stars every picked document, or takes the star off when all of them have one. */
export function starPicked(page: PagesPage) {
  const records = pickedRecords(page), starred = records.some((record) => !record.starred);
  return forEach(page, records.filter((record) => record.starred !== starred), (record) => page.api("POST", pageTail(record.id), { starred }));
}

export function moveAll(page: PagesPage, ids: readonly string[], folderId: string) {
  const records = page.records.filter((record) => ids.includes(record.id) && (record.folder_id || "") !== folderId);
  return forEach(page, records, (record) => page.api("POST", pageTail(record.id), { folder_id: folderId }));
}

/** Asks once for all of them. After a refusal the same box tries again with the ones still here. */
export async function deletePicked(page: PagesPage) {
  const picked = pickedRecords(page);
  if (!picked.length) return;
  const message = picked.length === 1 ? uiText.text("pages.doc.delete-confirm") : uiText.text("pages.list.delete-confirm", { count: picked.length });
  await ask(page, message, uiText.text("pages.action.delete"), async () => {
    const gone: string[] = [];
    try {
      for (const { id } of pickedRecords(page)) {
        await page.api("POST", pageTail(id, "/delete"), {});
        if (page.sel?.id === id) closeEditor(page);
        gone.push(id);
      }
    } finally { if (gone.length) await readDocuments(page, gone); }
  });
}
