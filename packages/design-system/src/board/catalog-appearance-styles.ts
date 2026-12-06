// The board's look samples (`catalog-appearance-looks.ts`) over the rules of the look card and the specimen card, which the product serves
// (`styles/look-parts.ts`).
import { APPEARANCE_PARTS_STYLES } from "@molis-ai/molis-work-design-system";
import { lookRules } from "./catalog-appearance-looks.js";

export const APPEARANCE_BOARD_STYLES = `${lookRules()}${APPEARANCE_PARTS_STYLES}`;
