import path from "node:path";
import type { HomeStoreDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

export type { HomeStoreDeclaration };

/** A registered store: the declaration and who owns it (a plugin's id, or the package directory of any other owner). */
export interface HomeStore extends HomeStoreDeclaration {
  readonly owner: string;
}

export interface HomeStoreRegistry<Store extends HomeStore = HomeStore> {
  readonly stores: readonly Store[];
  get(storePath: string): Store | undefined;
  /** Where each store is in `homeDirectory`, in registry order. */
  paths(homeDirectory: string): string[];
  /** The library file of a store that is one: `<home>/<path>/<file>`. */
  libraryPath(homeDirectory: string, store: HomeStore): string;
}

const SEGMENT = /^[a-z][a-z0-9.-]*$/u;

/**
 * The Home's stores in one place. A path is refused when it is not a plain relative path of one or two segments (the second
 * only under `config/`), when two owners register it, or when one store would lie inside another.
 */
export function homeStoreRegistry<Store extends HomeStore>(stores: readonly Store[]): HomeStoreRegistry<Store> {
  const byPath = new Map<string, Store>();
  for (const store of stores) {
    const segments = store.path.split("/");
    if (!segments.every(segment => SEGMENT.test(segment)) || segments.length > 2 || (segments.length === 2 && segments[0] !== "config")) {
      throw new Error(`Invalid Home store path: ${JSON.stringify(store.path)}`);
    }
    if (store.library && segments.length !== 1) throw new Error(`Home library ${store.path} requires a top-level directory`);
    const taken = byPath.get(store.path);
    if (taken) throw new Error(`Duplicate Home store ${store.path} (${taken.owner}, ${store.owner})`);
    byPath.set(store.path, Object.freeze({ ...store }));
  }
  if (byPath.has("config")) throw new Error("Only individual files can be registered under config/");
  const registered = Object.freeze([...byPath.values()]);
  return {
    stores: registered,
    get: storePath => byPath.get(storePath),
    paths: homeDirectory => registered.map(store => path.join(homeDirectory, ...store.path.split("/"))),
    libraryPath: (homeDirectory, store) => path.join(homeDirectory, store.path, store.library?.file ?? `${store.path}.db`),
  };
}
