import { readClientPluginDirectory } from "../../client-directory.js";
import { createGlobalSearch } from "../shell/global-search.js";

declare global {
  var __CHOOSER_SEARCH__: ReturnType<typeof createGlobalSearch> | undefined;
}

globalThis.__CHOOSER_SEARCH__ = createGlobalSearch({
  home: true,
  projectId: "",
  route: (path) => path,
  itemTabs: readClientPluginDirectory(document).filter((entry) => entry.accepts_objects).map((entry) => entry.id),
  setMobileView: () => {},
  createProject: (name) => location.assign("/onboarding?mode=new-project&name=" + encodeURIComponent(name)),
});
