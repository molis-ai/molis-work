import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FrameInteractionGate } from "./interaction-credential.js";
import { downloadPageBlob, printPageDocument } from "./links.js";
import { shellTopWindow } from "./port-rpc.js";
import type { FrameDown, FrameScope, FrameUp } from "./types.js";

type PageOutput = Extract<FrameUp, { type: "download" | "print" }>;

/** What the output does, and the words its card asks with; null for a message no page of ours sends. */
function outputOf(message: PageOutput, scope: FrameScope): { run(): void; title: string; act: string } | null {
  if (message.type === "print") {
    if (typeof message.html !== "string") return null;
    const { title } = new DOMParser().parseFromString(message.html, "text/html");
    return { run: () => printPageDocument(message.html, scope),
      title: title ? uiText.text("workbench.plugin-frame.print-ready", { title }) : uiText.text("workbench.plugin-frame.print-ready-untitled"), act: uiText.text("workbench.plugin-frame.print") };
  }
  const { files } = message;
  if (!Array.isArray(files) || !files.length
    || !files.every(file => file?.bytes instanceof ArrayBuffer && typeof file.filename === "string" && typeof file.mime === "string")) return null;
  return {
    run: () => { for (const { bytes, filename, mime } of files) downloadPageBlob(new Blob([bytes], { type: mime }), filename, scope); },
    title: files.length === 1 ? uiText.text("workbench.plugin-frame.file-ready", { name: files[0]!.filename }) : uiText.text("workbench.plugin-frame.files-ready", { count: files.length }),
    act: uiText.text("workbench.plugin-frame.save-file"),
  };
}

/**
 * A page's downloads and prints. With the press that asked for one still good it happens at once. When making it took longer than a press
 * lasts, the shell keeps it and asks for one more press on its own card, outside the frame, where a page cannot press; the page is told
 * which of the two became of it. A page nobody pressed in gets neither.
 */
export function pageOutput(port: MessagePort, scope: FrameScope, gate: Pick<FrameInteractionGate, "consume" | "takeUnusedPress">, plugin: () => string): (message: PageOutput) => void {
  let waiting: HTMLElement | null = null;
  scope.own(() => waiting?.remove());
  return message => {
    let answered = false;
    const answer = (result: { done: boolean; error?: string }) => {
      if (answered) return;
      answered = true;
      if (scope.alive) port.postMessage({ type: "output-done", id: message.id, ...result } satisfies FrameDown);
    };
    const refuse = () => answer({ done: false, error: uiText.text("workbench.plugin-frame.retry-output") });
    try {
      const output = outputOf(message, scope);
      if (!output) { refuse(); return; }
      if (gate.consume(message.credential)) { output.run(); answer({ done: true }); return; }
      const card = globalThis.molisPlacement?.card ?? (shellTopWindow() as (Window & Pick<typeof globalThis, "molisPlacement">) | null)?.molisPlacement?.card;
      if (!card || !gate.takeUnusedPress()) { refuse(); return; }
      waiting?.remove();
      waiting = card(output.title, uiText.text("workbench.plugin-frame.output-waits", { plugin: plugin() }), [{ label: output.act, primary: true, run() {
        try { output.run(); answer({ done: true }); } catch { refuse(); }
      } }], "stay", () => answer({ done: false }));
    } catch { refuse(); }
  };
}
