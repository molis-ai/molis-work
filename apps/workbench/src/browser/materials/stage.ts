import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialsKit } from "./reader.js";

export function mountMaterialsStage(host: { route(path: string): string; kit: MaterialsKit }) {
  const readText = globalThis.t.text;
  const post = <T>(path: string, body: unknown) =>
    molisWorkRequest<T>(host.route(path), { body, fallback: readText("workbench.settings-page.that-did-not-finish") });
  const { renderFilePreview, materialsReader } = host.kit;
  const mountMaterials = (root: HTMLElement | null) => {
    if (!root) return null;
    const $ = (selector: string) => root.querySelector<HTMLElement>(selector);
    const body = $("[data-materials-stage-body]"),
      title = $("[data-materials-stage-title]"),
      meta = $("[data-materials-stage-meta]");
    if (!body || !title || !meta) return null;
    const render = (file: FileContent) => {
      const type = file.media_type || "text/plain";
      if (
        file.encoding === "base64" &&
        /^image\/(png|jpeg|gif|webp|avif)$/.test(type) &&
        typeof file.data === "string" &&
        /^[A-Za-z0-9+/=\s]+$/.test(file.data)
      ) {
        const img = document.createElement("img");
        img.alt = file.title || "";
        img.src = "data:" + type + ";base64," + file.data.replace(/\s+/g, "");
        body.replaceChildren(img);
        return;
      }
      if (file.encoding === "base64") {
        body.innerHTML = '<p class="side-files-note">' + esc(readText("workbench.materials-stage.no-preview", { type })) + "</p>";
        return;
      }
      body.innerHTML = renderFilePreview({ ...file, truncated: false }, { escape: esc, text: readText });
    };
    const reader = materialsReader({
      name: "stage-materials",
      ports: true,
      esc,
      body,
      tools: $("[data-stage-materials-tools]")!,
      held: $("[data-stage-materials-held]")!,
      problem: $("[data-stage-materials-problem]")!,
      post,
      renderFile: render,
    });
    let current = "",
      disposed = false;
    const show = async (id: string) => {
      const at = id.indexOf(":"),
        request = (current = id);
      delete root.dataset.assistantContext;
      if (at < 1) {
        reader.close();
        delete root.dataset.assistantContext;
        body.innerHTML = '<p class="side-files-problem">' + esc(readText("workbench.materials-stage.outside")) + "</p>";
        return;
      }
      const path = id.slice(at + 1).split("/"),
        subject = { kind: "workspace_file", id };
      title.textContent = path.at(-1) || readText("workbench.settings-agent-diagnostics.file");
      meta.textContent = path.slice(0, -1).join(" / ");
      reader.close();
      body.innerHTML = '<p class="side-files-note">' + esc(readText("workbench.assistant-tabs.loading")) + "</p>";
      body.scrollTop = 0;
      try {
        const file = await molisWorkRequest<FileContent>(host.route("/api/materials/content?id=" + encodeURIComponent(id)), {
          fallback: readText("workbench.side-panel-files.file-could-not-be-read"),
        });
        if (disposed || current !== request || !root.isConnected) return;
        // What the person is looking at, for the Assistant and for the tab workspace's check that the file is shown.
        root.dataset.assistantContext = JSON.stringify({
          plugin_id: "system.materials",
          object: { kind: subject.kind, id, title: file.title || title.textContent },
        });
        if (
          await reader.open({
            item: { subject, title: file.title },
            file,
            isCurrent: () => !disposed && current === request && root.isConnected,
          })
        )
          return;
        if (!disposed && current === request && root.isConnected) render(file);
      } catch (error) {
        if (disposed || current !== request || !root.isConnected) return;
        current = "";
        delete root.dataset.assistantContext;
        body.innerHTML = '<p class="side-files-problem"></p>';
        molisWorkRequest.show(body.querySelector("p")!, error, globalThis.t.text("workbench.side-panel-files.file-could-not-be-read"));
        root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      }
    };
    const onSelect = (event: Event) => {
      const detail = (event as CustomEvent<{ itemId?: string }>).detail || {};
      if (!detail.itemId || detail.itemId === current) return;
      void show(detail.itemId);
    };
    root.addEventListener("molis-work:select-item", onSelect);
    return {
      dispose() {
        disposed = true;
        current = "";
        root.removeEventListener("molis-work:select-item", onSelect);
        reader.dispose();
      },
    };
  };
  mountMaterials(document.querySelector('[data-work-surface="materials"]:not([data-pane-clone])'));
  return { mountClone: mountMaterials };
}
