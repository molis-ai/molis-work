import { MATERIAL_PASTED_FIELD_HEADER } from "@molis-ai/molis-work-contracts/services/materials";
import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import { isAbort, required } from "./dom.js";
import type { Failure, LingguangPage, Reading, Spark } from "./types.js";

const uiText = globalThis.t;

/** Reading a file or a page into a spark: the progress dialog, the link question and the import. */
export function installMaterial(page: LingguangPage): void {
  const { el, s, request, api } = page;
  /** Read a file or a page with its progress shown; closing the dialog stops it. The reading, or null when stopped. */
  page.readMaterial = async (path, payload) => {
    const controller = new AbortController();
    const dialog = el.readingDialog;
    required(dialog, "[data-lingguang-reading-text]").textContent = uiText.text("lingguang.reading.loading");
    const onClose = () => controller.abort();
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    let result: Reading | null = null, failure: Failure | null = null;
    try {
      result = await molisWorkRequest.stream<Reading | null>(page.host.pluginRoute(path), { body: payload, ...(typeof payload.url === "string" ? { headers: { [MATERIAL_PASTED_FIELD_HEADER]: "url" } } : {}), signal: controller.signal, scope: page.life });
      if (!result) throw new Error(uiText.text("lingguang.reading.empty"));
    } catch (error) { failure = error as Failure; }
    finally { dialog.removeEventListener("close", onClose); if (dialog.open) dialog.close(); }
    if (failure) {
      if (isAbort(failure)) { page.showNote(uiText.text("lingguang.reading.stopped")); return null; }
      throw failure;
    }
    return result;
  };

  page.askLink = () => new Promise<string | null>((resolve) => {
    const dialog = el.linkDialog, input = required<HTMLInputElement>(dialog, "[data-lingguang-link-input]");
    input.value = "";
    dialog.returnValue = "cancel";
    const onClose = () => {
      dialog.removeEventListener("close", onClose);
      const value = input.value.trim();
      resolve(dialog.returnValue === "ok" && value ? value : null);
    };
    dialog.addEventListener("close", onClose);
    dialog.showModal();
    input.focus();
  });
  required(el.linkDialog, "[data-lingguang-link-cancel]").addEventListener("click", () => el.linkDialog.close("cancel"));

  /** A reading becomes one spark, its origin and anything it could not read said in it. */
  page.keepReading = async (reading, fallbackTitle, origin) => {
    const issues = reading.partial && reading.issues && reading.issues.length
      ? uiText.text("lingguang.reading.issues", { issues: reading.issues.join(uiText.text("lingguang.reading.issue-separator")) }) : "";
    const body = [reading.text, origin, issues].filter(Boolean).join("\n\n");
    // 80 characters, as lingguang.create counts a title: a cut by units could leave half of a two-unit character at the end.
    const payload = await request<{ spark: Spark }>("POST", api, { title: [...(reading.title || fallbackTitle)].slice(0, 80).join(""), body });
    s.picks = new Set([payload.spark.id]);
    await page.loadList();
    page.fillEditor(payload.spark);
    page.placed({ verb: "created", title: payload.spark.title, object: { kind: "lingguang_spark", id: payload.spark.id } });
    if (reading.partial) page.showNote(uiText.text("lingguang.reading.partial"));
  };

  el.fileInput.addEventListener("change", () => {
    const file = el.fileInput.files && el.fileInput.files[0];
    el.fileInput.value = "";
    if (!file) return;
    void (async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
      const reading = await page.readMaterial(`${api}/material`, { file_name: file.name, data_base64: btoa(binary) });
      if (reading) await page.keepReading(reading, file.name.replace(/\.[^.]+$/, ""), uiText.text("lingguang.reading.origin-file", { name: file.name }));
    })().catch((error: unknown) => page.showNote(messageOf(error), true));
  });
}
