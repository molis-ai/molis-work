import { PERSONAL_SPACE_PROJECT_ID } from './personal-space.js';
import type {LocalWebCatalogRunner} from './web-project-settings.js';
type Catalog=Parameters<Parameters<LocalWebCatalogRunner>[1]>[0];

/** Membership and recycle decisions are reusable only at the exact same committed catalog stamp. */
export function cachedSyncCatalog<T>(read: (catalog: Catalog) => T) {
  const cache = new WeakMap<Catalog, { stamp: string; value: T }>();
  return (catalog: Catalog): T => {
    const stamp = catalog.catalogDataStamp?.() ?? null;
    const prior = cache.get(catalog);
    if (stamp !== null && prior?.stamp === stamp) return prior.value;
    const value = read(catalog);
    if (stamp !== null && stamp === catalog.catalogDataStamp()) cache.set(catalog, { stamp, value });
    return value;
  };
}
export const projectSyncCatalog = cachedSyncCatalog(catalog => [
  ...catalog.listPartitions().map(p => ({project_id:p.project_id,display_name:p.display_name,database_path:p.database_path,recycled:false})),
  ...catalog.recycle.list().map(p => ({project_id:p.project_id,display_name:p.display_name,database_path:p.database_path,recycled:true})),
]);
export const projectSyncMap = cachedSyncCatalog(catalog => new Map(projectSyncCatalog(catalog).map(row => [row.project_id, row])));

export const teamProjectSyncMap = cachedSyncCatalog(catalog => new Map(projectSyncCatalog(catalog)
  .filter(row => row.project_id !== PERSONAL_SPACE_PROJECT_ID).map(row => [row.project_id, row])));
