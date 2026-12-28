/** Stable choices shared by the library page and its workbench directory. */
export const UNFILED = "unclassified";
export const OWN_SOURCES = { manual: "cognia.source.manual", knowledge: "cognia.source.knowledge" } as const;
export const ownSource = (id: string): id is keyof typeof OWN_SOURCES => Object.hasOwn(OWN_SOURCES, id);
