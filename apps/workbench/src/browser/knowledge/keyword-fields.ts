/** One editable string per keyword. Empty rows remove an item. The last row accepts another keyword.
 * Self-contained so the sidebar and the settings module use the same editor. */
export function keywordFields(create: () => {
  name: string; className: string; rows: number; value: string; dataset: Record<string, string | undefined>;
  setAttribute(name: string, value: string): void; addEventListener(type: "input", handler: () => void): void;
}, label: string, words: readonly string[], changed?: () => void) {
  const fields: ReturnType<typeof create>[] = [];
  const add = (word: string) => {
    const input = create();
    input.name = "keywords";
    input.className = "mw-textarea";
    input.rows = 1;
    input.value = word;
    input.dataset.knowledgeField = "keywords";
    input.setAttribute("aria-label", label);
    input.addEventListener("input", () => {
      if (input === fields.at(-1) && input.value.length) add("");
      changed?.();
    });
    fields.push(input);
  };
  for (const word of words) add(word);
  add("");
  return () => fields.map(input => input.value.trim()).filter(Boolean);
}
