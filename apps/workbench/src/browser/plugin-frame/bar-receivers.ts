import type { BarReceiver } from "./composer-bridge.js";

/**
 * Who the bar's one input can take words for. Framed pages (`composer-parent.ts`) and the platform's own pages (an external session) are
 * loaded apart and in either order, so whichever comes first makes the one registry both use.
 */
export interface BarReceivers {
  /** The page in front that takes words, or none. */
  front(): BarReceiver | null;
  /** Lists a receiver until the returned function runs. */
  offer(receiver: BarReceiver): () => void;
  /** Something about a listed receiver changed what the bar shows. */
  changed(): void;
}

function createBarReceivers(): BarReceivers {
  const receivers = new Set<BarReceiver>();
  let scheduled = 0, watching: MutationObserver | null = null;
  const changed = () => {
    if (scheduled) return;
    scheduled = requestAnimationFrame(() => { scheduled = 0; globalThis.molisBarReceiverChanged?.(); });
  };
  const watch = () => {
    const panes = document.querySelector(".tab-workspace-panes");
    if (receivers.size && panes && !watching) {
      watching = new MutationObserver(changed);
      watching.observe(panes, { attributes: true, subtree: true, attributeFilter: ["class", "hidden"] });
      const workspace = panes.closest(".tab-workspace");
      if (workspace) watching.observe(workspace, { attributes: true, attributeFilter: ["data-exclusive", "data-solo", "data-split-narrow"] });
    } else if (!receivers.size && watching) { watching.disconnect(); watching = null; }
  };
  return {
    front() {
      const pane = document.querySelector<HTMLElement>(".tab-workspace-panes > [data-tab-pane].is-focused:not([hidden])");
      let found: BarReceiver | null = null;
      for (const receiver of receivers) if (receiver.root.isConnected && (!pane || pane.contains(receiver.root)) && receiver.visible() && receiver.options.kind === "ai" && receiver.options.receiver?.()) found = receiver;
      return found;
    },
    offer(receiver) {
      receivers.add(receiver);
      watch();
      changed();
      return () => {
        if (!receivers.delete(receiver)) return;
        watch();
        changed();
      };
    },
    changed,
  };
}

export const barReceivers: BarReceivers = globalThis.molisBarReceivers ??= createBarReceivers();
