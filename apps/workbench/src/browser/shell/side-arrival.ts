import { withSidePane } from "../../tab-workspace-ops.js";
import { createBarTools } from "./bar-menus.js";
import { createSidePane } from "./side-panel.js";

// The project list has no tab workspace, so its right column keeps a state of its own for as long as the page stands.
const ops = withSidePane({ create: () => ({}) }),
  state = ops.create();
createSidePane({
  ops,
  getState: () => state,
  place: () => ({
    url: (location.pathname + location.search).slice(0, 500),
    title: globalThis.t.text("workbench.home-plugin-page.home"),
  }),
});
// Its tools stand in the title bar: as many as there is room for, the rest behind the last one, as in a project.
createBarTools();
