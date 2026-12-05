// When each part on the board is for, and what it is not for. The words are in the board's locale pack
// (`workbench.catalog-board.use.<section>-when`, `-avoid`); a section listed here has the first, and the second where `avoid` is set.
// A rule belongs here only when DESIGN.md or the design skill already states it: the board repeats the rule beside the part, it does not make new ones.
export const CATALOG_USAGE: Readonly<Record<string, { readonly avoid?: true }>> = {
  button: { avoid: true },
  "button-group": { avoid: true },
  choice: { avoid: true },
  field: { avoid: true },
  groups: { avoid: true },
  form: { avoid: true },
  "drop-zone": { avoid: true },
  calendar: { avoid: true },
  tabs: { avoid: true },
  feedback: { avoid: true },
  "platform-feedback": { avoid: true },
  overlay: { avoid: true },
  menu: { avoid: true },
  badge: { avoid: true },
  "status-ring": { avoid: true },
  directory: { avoid: true },
  rows: { avoid: true },
  "data-table": { avoid: true },
  layout: { avoid: true },
  motion: { avoid: true },
  foundation: { avoid: true },
  composer: { avoid: true },
  "settings-rows": { avoid: true },
  "list-detail": {},
};
