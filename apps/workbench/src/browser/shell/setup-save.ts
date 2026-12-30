import type { BlueprintOpening } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { shownPlugin } from "../../tab-workspace-core.js";
import { openingOf, type WorkspaceLike } from "../../tab-workspace-opening.js";

/** What the view needs of the page it saves (browser/setup-save.ts). */
export interface SetupSaveHost {
  route(path: string): string;
  /** The project's name, to start the setup's from. */
  title: string;
  /** How the panes stand now; null where there is only the home. */
  opening(): BlueprintOpening | null;
  /** The name of what one pane shows. */
  shownIn(pane: string): string;
}
export interface SetupSaveClient { open(host: SetupSaveHost): void }
declare global {
  var molisWorkSetupSave: SetupSaveClient | undefined;
}

let loading: Promise<SetupSaveClient> | null = null;
/** Fetched the first time the person saves a project's setup. */
const load = () => (loading ??= new Promise((resolve, reject) => {
  const script = document.createElement("script");
  script.src = "/assets/molis-work-setup-save.js";
  script.onload = () => resolve(globalThis.molisWorkSetupSave!);
  script.onerror = () => { script.remove(); loading = null; reject(new Error("Setup view did not load")); };
  document.head.append(script);
}));

interface SetupSaveShell {
  route(path: string): string;
  title: string;
  state(): WorkspaceLike | null;
  titleOf(plugin: string): string;
  /** The panel it was pressed in goes away first. */
  close(): void;
  failed(problem: unknown): void;
}

/** 「把这套摆法存下来」 in the project panel, and the same place reached from the Assistant's offer (`?save-setup`). */
export function bindSetupSave(shell: SetupSaveShell): void {
  const shownIn = (id: string) => {
    const plugin = shownPlugin(shell.state()?.panes.find(pane => pane.id === id)) as string;
    return plugin === "home" ? globalThis.t.text("workbench.setups.opening.home") : shell.titleOf(plugin);
  };
  const open = () => {
    shell.close();
    void load().then(client => client.open({ route: shell.route, title: shell.title, shownIn, opening: () => { const state = shell.state(); return state ? openingOf(state) : null; } }), shell.failed);
  };
  document.addEventListener("click", event => { if ((event.target as Element).closest?.("[data-setup-save-open]")) open(); });
  const url = new URL(location.href);
  if (!url.searchParams.has("save-setup")) return;
  url.searchParams.delete("save-setup");
  history.replaceState(history.state, "", url);
  open();
}
