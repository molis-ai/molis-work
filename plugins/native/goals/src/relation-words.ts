/** Both the page and the server select a word by the saved relation type and the part being drawn. */
const OUT: Record<string, string> = {
  conflicts_with: "goals.relation-kind.conflicts-with.out",
  corrects: "goals.relation-kind.corrects.out",
  depends_on: "goals.relation-kind.depends-on.out",
  extends: "goals.relation-kind.extends.out",
  invalidates: "goals.relation-kind.invalidates.out",
  migrates_from: "goals.relation-kind.migrates-from.out",
  mitigates: "goals.relation-kind.mitigates.out",
  part_of: "goals.relation-kind.part-of.out",
  replaces: "goals.relation-kind.replaces.out",
};
const IN: Record<string, string> = {
  conflicts_with: "goals.relation-kind.conflicts-with.in",
  corrects: "goals.relation-kind.corrects.in",
  depends_on: "goals.relation-kind.depends-on.in",
  extends: "goals.relation-kind.extends.in",
  invalidates: "goals.relation-kind.invalidates.in",
  migrates_from: "goals.relation-kind.migrates-from.in",
  mitigates: "goals.relation-kind.mitigates.in",
  part_of: "goals.relation-kind.part-of.in",
  replaces: "goals.relation-kind.replaces.in",
};
const LABEL: Record<string, string> = {
  conflicts_with: "goals.relation-kind.conflicts-with.label",
  corrects: "goals.relation-kind.corrects.label",
  depends_on: "goals.relation-kind.depends-on.label",
  extends: "goals.relation-kind.extends.label",
  invalidates: "goals.relation-kind.invalidates.label",
  migrates_from: "goals.relation-kind.migrates-from.label",
  mitigates: "goals.relation-kind.mitigates.label",
  part_of: "goals.relation-kind.part-of.label",
  replaces: "goals.relation-kind.replaces.label",
};
const DESCRIPTION: Record<string, string> = {
  conflicts_with: "goals.relation-kind.conflicts-with.description",
  corrects: "goals.relation-kind.corrects.description",
  depends_on: "goals.relation-kind.depends-on.description",
  extends: "goals.relation-kind.extends.description",
  invalidates: "goals.relation-kind.invalidates.description",
  migrates_from: "goals.relation-kind.migrates-from.description",
  mitigates: "goals.relation-kind.mitigates.description",
  part_of: "goals.relation-kind.part-of.description",
  replaces: "goals.relation-kind.replaces.description",
};

export function relationWord(type: string, part: "out" | "in" | "label" | "description", readText: (key: string) => string): string {
  return readText(part === "out" ? OUT[type]! : part === "in" ? IN[type]! : part === "label" ? LABEL[type]! : DESCRIPTION[type]!);
}
