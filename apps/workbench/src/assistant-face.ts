import type { AssistantColor, AssistantFace, AssistantShape, AssistantShown } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { CATEGORY_COLORS, icon } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The Assistant's look (117-6): one flat shape and two eyes, which are the wordmark's caret stood up and split in two. Each outline starts at
 * the top and runs clockwise on a field of 208, so one turns into another point by point; `eyes` is how far up the eyes sit.
 */
export const ASSISTANT_OUTLINES: Readonly<Record<AssistantShape, { readonly outline: string; readonly eyes: number }>> = {
  disc: { outline: "M0-92A92 92 0 0 1 0 92A92 92 0 0 1 0-92Z", eyes: -16 },
  clover: { outline: "M0-61.8A44.7 44.7 0 1 1 61.8 0A44.7 44.7 0 1 1 0 61.8A44.7 44.7 0 1 1-61.8 0A44.7 44.7 0 1 1 0-61.8Z", eyes: -8 },
  tile: { outline: "M0-78C74.4-78 78-74.4 78 0C78 74.4 74.4 78 0 78C-74.4 78-78 74.4-78 0C-78-74.4-74.4-78 0-78Z", eyes: -18 },
  pot: { outline: "M0-92H36Q46-92 43-81C37-60 90-44 90 10C90 58 60 92 28 92H-28C-60 92-90 58-90 10C-90-44-37-60-43-81Q-46-92-36-92Z", eyes: 2 },
  bloom: { outline: "M0-97.8A28.8 28.8 0 0 1 28.8-69.5A28.8 28.8 0 0 1 69.2-69.2A28.8 28.8 0 0 1 69.5-28.8A28.8 28.8 0 0 1 97.8 0A28.8 28.8 0 0 1 69.5 28.8A28.8 28.8 0 0 1 69.2 69.2A28.8 28.8 0 0 1 28.8 69.5A28.8 28.8 0 0 1 0 97.8A28.8 28.8 0 0 1-28.8 69.5A28.8 28.8 0 0 1-69.2 69.2A28.8 28.8 0 0 1-69.5 28.8A28.8 28.8 0 0 1-97.8 0A28.8 28.8 0 0 1-69.5-28.8A28.8 28.8 0 0 1-69.2-69.2A28.8 28.8 0 0 1-28.8-69.5A28.8 28.8 0 0 1 0-97.8Z", eyes: -10 },
  leaf: { outline: "M0-102C60-74 86-16 60 42C46 74 24 92 0 98C-24 92-46 74-60 42C-86-16-60-74 0-102Z", eyes: -4 },
  cell: { outline: "M0-97Q6-97 12-93L75-57Q87-50 87-36V36Q87 50 75 57L12 93Q0 100-12 93L-75 57Q-87 50-87 36V-36Q-87-50-75-57L-12-93Q-6-97 0-97Z", eyes: -16 },
  pebble: { outline: "M0-87.9C23-87.5 44.5-77.1 62.1-62.1C79.7-47.2 95.2-25.3 96.5 0C97.9 25.3 82.2 49.8 61.9 61.9C41.5 73.9 21.2 77.6 0 80.8C-21.2 84-47.8 83.4-68 68C-88.1 52.5-96.2 24.1-92 0C-87.8-24.1-76-44.3-60.6-60.6C-45.2-76.9-23-88.3 0-87.9Z", eyes: -16 },
};

export const assistantTint = (color: AssistantColor): string => CATEGORY_COLORS[color];
/** The skin's paper on a dark shape, its ink on a light one: the shape keeps its colour in both themes, so the eyes do too. */
export function assistantEyes(color: AssistantColor): string {
  const [red, green, blue] = [1, 3, 5].map(at => Number.parseInt(CATEGORY_COLORS[color].slice(at, at + 2), 16) / 255) as [number, number, number];
  return .299 * red + .587 * green + .114 * blue < .47 ? "#fffaf2" : "#2a2420";
}

export const assistantPictureHref = (sha256: string): string => "/api/assistant/picture?of=" + sha256;

/** Its face as the page's `assistant` icon, so whatever draws an icon by name draws it. The colours stand on the shapes themselves: an icon's own line and fill do not reach them. */
export function assistantSymbol({ face, picture }: Pick<AssistantShown, "face" | "picture">): string | undefined {
  if (!face) return undefined;
  if (picture) return `<symbol id="icon-assistant" viewBox="0 0 24 24"><clipPath id="assistant-round"><circle cx="12" cy="12" r="11"/></clipPath><image href="${assistantPictureHref(picture)}" x="1" y="1" width="22" height="22" preserveAspectRatio="xMidYMid slice" clip-path="url(#assistant-round)"/></symbol>`;
  const { outline, eyes } = ASSISTANT_OUTLINES[face.shape], eye = `stroke="none" fill="${assistantEyes(face.color)}" y="${eyes - 22}" width="15" height="44" rx="7.5"`;
  return `<symbol id="icon-assistant" viewBox="-112 -112 224 224"><path stroke="none" fill="${assistantTint(face.color)}" d="${outline}"/><rect x="-30" ${eye}/><rect x="15" ${eye}/></symbol>`;
}

/** The shape by itself, for a row of them to choose from. */
export const renderAssistantOutline = (shape: AssistantShape): string =>
  `<svg viewBox="-104 -104 208 208" aria-hidden="true"><path d="${ASSISTANT_OUTLINES[shape].outline}"/></svg>`;

export const renderAssistantShape = ({ shape, color }: AssistantFace): string => {
  const { outline, eyes } = ASSISTANT_OUTLINES[shape];
  return `<svg viewBox="-104 -104 208 208" aria-hidden="true"><path d="${outline}" fill="${assistantTint(color)}"/><g fill="${assistantEyes(color)}" transform="translate(0 ${eyes})"><rect x="-26.5" y="-20" width="11" height="40" rx="5.5"/><rect x="15.5" y="-20" width="11" height="40" rx="5.5"/></g></svg>`;
};

/** Its face wherever it stands; before anybody met it, the platform's own mark. It is always beside its name, so a screen reader passes it over. */
export function renderAssistantFace({ face, picture }: Pick<AssistantShown, "face" | "picture">): string {
  if (!face) return icon("assistant");
  return `<span class="mw-assistant-face" aria-hidden="true">${picture ? `<img src="${assistantPictureHref(picture)}" alt="">` : renderAssistantShape(face)}</span>`;
}
