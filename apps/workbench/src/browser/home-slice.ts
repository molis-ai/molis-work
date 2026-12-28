import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import type { SurfaceGroup, SurfaceItem } from "@molis-ai/molis-work-contracts/services/surface-composition";

export function replaceHomeRecent(all: SurfaceHomeDisplay, slice: SurfaceHomeDisplay, owner: string, partition: string | null): SurfaceHomeDisplay["recent"] {
  const otherSource = (source: { owner: string; partition: string | null }) => source.owner !== owner || source.partition !== partition;
  return slice.recent && { ...slice.recent,
    events: [...all.recent?.events.filter(otherSource) ?? [], ...slice.recent.events]
      .filter(event => Date.parse(event.occurred_at) >= Date.parse(slice.recent!.window.from))
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id)),
    issues: [...all.recent?.issues.filter(otherSource) ?? [], ...slice.recent.issues],
  };
}

/** Each installation owns its rows and text. A dual plugin's single overview and navigation still use the full directory's resolution. */
export function replaceHomeSlice(all: SurfaceHomeDisplay, slice: SurfaceHomeDisplay, owner: string, partition: string | null, source: "fresh" | "previous" = "fresh"): SurfaceHomeDisplay {
  const dual = (all.slice_partitions?.[owner]?.length ?? 0) > 1;
  const scope = partition === null ? "home" : "project";
  const overview = !dual || all.overview_partitions?.[owner] === partition;
  const ownsRow = (row: SurfaceHomeDisplay["display"]["rows"][number]) => row.owner === owner && (!dual || row.installation.scope === scope);
  const key = ({ kind, id }: SurfaceItem["subject"]) => JSON.stringify([kind, id]);
  const priorRows = new Map(all.display.rows.filter(row => row.owner === owner).map(row => [key(row.subject), row]));
  const keepItem = (item: SurfaceItem) => {
    if (item.owner_plugin_id !== owner) return true;
    const row = priorRows.get(key(item.subject));
    return row ? !ownsRow(row) : !overview;
  };
  const mergeItems = (before: readonly SurfaceItem[], after: readonly SurfaceItem[]) => {
    const retained = before.filter(keepItem);
    const taken = new Set(retained.map(item => key(item.subject)));
    return [...retained, ...after.filter(item => item.owner_plugin_id === owner && !taken.has(key(item.subject)))];
  };

  const added = slice.groups.filter(group => group.owner_plugin_id === owner && (group.kind !== "outline" || overview));
  const groups: SurfaceGroup[] = [];
  const used = new Set<SurfaceGroup>();
  for (const group of all.groups) {
    if (group.owner_plugin_id === owner) {
      const next = added.find(value => value.kind === group.kind);
      if (next) used.add(next);
      if (!dual) { if (next) groups.push(next); continue; }
      if (group.kind === "outline") { if (!overview || next) groups.push(overview ? next! : group); continue; }
      // Open/enable were resolved across both halves. A partial directory cannot decide which installation owns these controls.
      const card = overview ? next?.plugin_card : group.plugin_card;
      groups.push({ ...(overview && next ? next : group), plugin_card: { ...card, open: group.plugin_card?.open, enable: group.plugin_card?.enable },
        items: mergeItems(group.items, next?.items ?? []) });
    } else if (!group.owner_plugin_id) {
      const next = slice.groups.find(value => value.kind === group.kind && !value.owner_plugin_id);
      // One installation can reveal a failed read, but its recovery alone cannot vouch for all the others.
      const state = source === "fresh" && group.kind === "attention" && next?.state === "unreadable" ? next.state : group.state;
      groups.push({ ...group, state, items: mergeItems(group.items, next?.items ?? []) });
    } else groups.push(group);
  }
  groups.push(...added.filter(group => !used.has(group)));
  const recent = replaceHomeRecent(all, slice, owner, partition);
  return { ...all, ...(recent ? { recent } : {}), groups, corrections_revision: slice.corrections_revision,
    surface_text: [...all.surface_text?.filter(text => text.owner !== owner || dual && text.partition_id !== partition) ?? [], ...slice.surface_text ?? []],
    display: { owners: dual ? all.display.owners : { ...all.display.owners, ...slice.display.owners },
      shell_keys: dual ? all.display.shell_keys : { ...all.display.shell_keys, ...slice.display.shell_keys },
      rows: [...all.display.rows.filter(row => !ownsRow(row)), ...slice.display.rows.filter(ownsRow)] } };
}

/**
 * A page read again before every owner has answered: what an owner said last time stays until its new answer comes, instead of making way
 * for "being read". An owner in two installations is left as it came: its halves arrive one by one.
 */
export function keepWhileReading(before: SurfaceHomeDisplay | null, next: SurfaceHomeDisplay): SurfaceHomeDisplay {
  if (!before) return next;
  const said = new Set(before.groups.flatMap(group => group.kind === "plugin" && group.owner_plugin_id && (group.state === "ok" || group.state === "stale") ? [group.owner_plugin_id] : []));
  return next.groups.reduce((all, { kind, state, owner_plugin_id: owner }) => {
    const partitions = owner ? next.slice_partitions?.[owner] : undefined;
    if (kind !== "plugin" || state !== "reading" || !owner || !said.has(owner) || partitions?.length !== 1) return all;
    // Keep only the prior owner's rows. The new full read supplies the current waiting status.
    const kept = replaceHomeSlice(all, { ...before, recent: undefined }, owner, partitions[0]!, "previous");
    return { ...kept, corrections_revision: next.corrections_revision };
  }, next);
}
