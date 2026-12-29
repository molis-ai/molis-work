import { el, keyed } from "./stage.js";
import type { Put, Round } from "./types.js";

/**
 * How two of the person's matters bear on each other, under the reply that told them (122-3 ⑥): the same small drawing as under the circle, with the
 * same answers. The matters draw it and know how it stands now; the round keeps only which one it was.
 */
export function createRoundRelations(goOn: (words: string) => void) {
  const shown = new Map<HTMLElement, { update(): void; destroy(): void }>();
  return {
    draw(node: HTMLElement, round: Round, here: boolean, put: Put): void {
      for (const [slot, card] of shown) if (!slot.isConnected) { card.destroy(); shown.delete(slot); }
      const matters = globalThis.molisWorkMatters?.relations;
      // Another project's matters are not on this page.
      if (!matters || !here) return;
      for (const id of round.relations ?? []) {
        const slot = keyed(node, "data-entry", "relation:" + id, () => el("div", "assistant-relation"));
        put(slot);
        if (!shown.has(slot)) shown.set(slot, matters.mount(slot, id, "reply", goOn));
      }
    },
    dispose(): void { for (const card of shown.values()) card.destroy(); shown.clear(); },
  };
}
