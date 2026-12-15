interface PersonalSearch {
  open(trigger: HTMLElement): void;
  close(target: HTMLElement): void;
  isOpen(): boolean;
  handleKeyboard(event: KeyboardEvent): boolean;
}

declare global {
  var __CHOOSER_SEARCH__: PersonalSearch | null | undefined;
}

interface SearchHost {
  translate: typeof globalThis.t.text;
  home: true;
  projectId: string;
  route(path: string): string;
  itemTabs: string[];
  setMobileView(): void;
  noteSearchActivity(): void;
}

/** The same search factory as the main workbench, supplied only on the first press. */
export function install(createSearch: (host: SearchHost) => PersonalSearch | null) {
  const entries: { id: string; accepts_objects: boolean }[] = JSON.parse(
    document.querySelector("script[data-plugin-directory]")?.textContent || "[]",
  );
  globalThis.__CHOOSER_SEARCH__ = createSearch({
    translate: globalThis.t.text,
    home: true,
    projectId: "",
    route: (path) => path,
    itemTabs: entries.filter((entry) => entry.accepts_objects).map((entry) => entry.id),
    setMobileView: () => {},
    noteSearchActivity: () => {},
  });
}
