import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";

/** The Assistant answers synchronously. Only its first well-formed reply counts. */
export function cardTarget(object: SurfaceFocus["object"]): string | null {
  let target: string | null = null, answered = false;
  const reply = (id: unknown) => {
    if (answered || (id !== null && typeof id !== "string")) return;
    answered = true;
    target = id || null;
  };
  document.dispatchEvent(new CustomEvent("molis:assistant-card-target", { detail: { object, reply } }));
  return target;
}
