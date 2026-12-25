import { createGlobalSearch } from "../shell/global-search.js";

interface PersonalSearch {
  open(trigger: HTMLElement): void;
  close(target: HTMLElement): void;
  isOpen(): boolean;
  handleKeyboard(event: KeyboardEvent): boolean;
}

declare global {
  var __CHOOSER_SEARCH__: PersonalSearch | null | undefined;
}

  const entries: { id: string; accepts_objects: boolean }[] = JSON.parse(
    document.querySelector("script[data-plugin-directory]")?.textContent || "[]",
  );
  globalThis.__CHOOSER_SEARCH__ = createGlobalSearch({
    translate: globalThis.t.text,
    home: true,
    projectId: "",
    route: (path) => path,
    itemTabs: entries.filter((entry) => entry.accepts_objects).map((entry) => entry.id),
    setMobileView: () => {},
    noteSearchActivity: () => {},
    createProject: (name) => location.assign("/onboarding?mode=new-project&name=" + encodeURIComponent(name)),
  });
