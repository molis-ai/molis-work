import { BASELINE_SKIN, renderSkinScope } from "@molis-ai/molis-work-design-system";

// The board opens in the skin a new Home wears, whatever this Home has chosen; the choice stays on <html> and one press shows it.
const { id, revision } = BASELINE_SKIN.ref;
export const studio = { scope: `${id}@${revision}`, css: renderSkinScope(BASELINE_SKIN) };
