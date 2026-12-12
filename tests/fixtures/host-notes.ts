/** Decode both delivery paths in a captured provider request: an app steer and a pinned source hit. */
export function hostNotes(messages: string): Array<Record<string, any>> {
  const notes: Array<Record<string, any>> = [];
  function visit(value: unknown): void {
    if (typeof value === "string" && value.includes("BEGIN_HOST_")) {
      const lines = value.split("\n");
      for (const [i, line] of lines.entries()) {
        if (line.startsWith("BEGIN_HOST_")) {
          const end = lines[i + 2];
          if (end?.startsWith("END_" + line.slice(6))) notes.push(JSON.parse(lines[i + 1]!));
        } else if (line.startsWith("{") && line.includes("BEGIN_HOST_")) visit(JSON.parse(line));
      }
    } else if (value && typeof value === "object") Object.values(value).forEach(visit);
  }
  visit(JSON.parse(messages));
  return notes;
}
