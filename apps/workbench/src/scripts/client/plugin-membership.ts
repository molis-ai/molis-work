/**
 * Adding a plugin to the project, or taking it away, without bringing the page back (specs/archive/plugin-picker-dock).
 *
 * The request is the one the market makes. Then the page that follows the project's plugins is brought in line with what the
 * server renders now: each tile of the switcher in place (so its colour, glyphs and buttons change where they stand), the
 * stage pages a plugin brings or takes along, the sections it has in the directory (Feed's sources), the rows it has in the
 * settings lists (Coding's), the Dock. The page is fetched once and only read; nothing is swapped wholesale, so nothing a client
 * holds (open panes, focus, scroll) is lost. A plugin whose pages fill when the project has it (Feed's) is told what the server
 * renders (molis-work:plugins-changed carries the page) and fills them itself.
 *
 * A page that cannot be read (the Host did not answer) leaves the switcher showing what was saved and says why; nothing is reloaded.
 * What cannot be brought in line in place ends the old way, once: the page-owner bootstrap appearing or leaving, a plugin that says it
 * could not fill its pages, or a result that does not match what the server renders. The page's state is saved and the page is loaded
 * again (the one reload left here; listed for review in batch 113 U line).
 *
 * `restored(stage)`: a project plugin that did not run was started again (restart, release from quarantine) from its stage. The stage
 * becomes the one the server draws now, in place (the same element, so the pane holding it keeps it), with the directory sections and
 * settings rows it brings; its view loads as every deferred page does.
 */
export const PLUGIN_MEMBERSHIP_FACTORY_SCRIPT = `(host) => {
  const { route, translate: readText, projectId, saveUiState, showToast } = host;
  const rail = (root = document) => root.querySelector('.plugin-rail-items');
  const tiles = (root = document) => [...(rail(root)?.querySelectorAll('.plugin-rail-tile') || [])];
  const tileOf = (id, root = document) => tiles(root).find((tile) => tile.dataset.pluginTile === id) || null;
  const owned = (root = document) => new Set(tiles(root).filter((tile) => !tile.classList.contains('is-available')).map((tile) => tile.dataset.pluginTile));
  let rendered = owned(), revision = document.body.dataset.projectPluginRevision;
  const nameOf = (id) => tileOf(id)?.querySelector('.plugin-rail-item > span')?.textContent || id;
  // The way out when the page cannot be brought in line in place (see above); a page that cannot be read never takes it.
  const reload = () => { try { saveUiState?.(); } catch { /* Best-effort UI snapshot before reload. */ } location.reload(); };
  const RETAINED_KEY = projectId ? 'molis-work:plugin-retained:' + projectId : '';
  const TOAST_KEY = projectId ? 'molis-work:plugin-toast:' + projectId : '';
  const readRetained = () => {
    if (!RETAINED_KEY) return new Set();
    try { const raw = JSON.parse(sessionStorage.getItem(RETAINED_KEY) || '[]'); return new Set(Array.isArray(raw) ? raw.filter((id) => typeof id === 'string') : []); } catch { /* best-effort storage */ return new Set(); }
  };
  const writeRetained = (set) => {
    if (!RETAINED_KEY) return;
    try { if (set.size) sessionStorage.setItem(RETAINED_KEY, JSON.stringify([...set])); else sessionStorage.removeItem(RETAINED_KEY); } catch { /* best-effort storage */ }
  };
  const paintRetained = () => {
    const retained = readRetained();
    const label = readText("workbench.plugin-membership.data-kept");
    for (const tile of tiles()) {
      const keep = tile.classList.contains('is-available') && retained.has(tile.dataset.pluginTile);
      tile.classList.toggle('is-retained', keep);
      const item = tile.querySelector(':scope > .plugin-rail-item');
      let badge = item?.querySelector(':scope > .plugin-rail-retained') || null;
      if (!keep) { badge?.remove(); continue; }
      if (item && !badge) { badge = document.createElement('span'); badge.className = 'mw-badge plugin-rail-retained'; badge.dataset.pluginRetained = ''; item.append(badge); }
      if (badge && badge.textContent !== label) badge.textContent = label;
    }
  };
  const showReceipt = (r) => {
    if (!r) return;
    const list = (r.also || []).join(readText("common.list.separator")), k = r.kind;
    if (k === 'removed') {
      const base = readText("workbench.plugin-membership.removed-data-stays", { name: r.name });
      showToast?.(list ? base + ' ' + readText("workbench.plugin-membership.also-removed-list", { list }) : base, false, { label: readText("workbench.plugin-membership.undo"), onClick: () => void change(r.id, 'add') });
    } else if (k === 'readded') {
      const base = readText("workbench.plugin-membership.readded-data-back", { name: r.name });
      showToast?.(list ? base + ' ' + readText("workbench.plugin-membership.also-added-list", { list }) : base, false);
    } else if (list) {
      showToast?.(readText(k === 'ar' ? "workbench.plugin-membership.also-removed-list" : "workbench.plugin-membership.also-added-list", { list }));
    }
  };
  const keys = (nodes, key) => [...nodes].map(key).join(',');
  // The settings lists (global, and the project's) and their rows: what is loaded into the pages beside them is not theirs.
  const LISTS = ['settings', 'project-settings'];
  const rowsOf = (root, list) => [...root.querySelectorAll('[data-directory-panel="' + list + '"] [data-settings-section]')];

  /* The parts of the page that depend on the project's plugins, as the page shows them: once brought in line they are the server's; if they differ, load again.
     A removed plugin's side tab, kept and marked by the page itself, is not one of them. */
  const unfollowed = (root) => [
    keys(tiles(root), (tile) => tile.dataset.pluginTile),
    keys(root.querySelectorAll('.directory-content-scroll > *'), (node) => node.dataset.pluginSection || node.dataset.directoryPanel || node.className),
    keys(LISTS.flatMap((list) => rowsOf(root, list)), (node) => node.dataset.settingsSection),
    keys(root.querySelectorAll('[data-side-tab]:not([data-side-removed])'), (node) => node.dataset.sideTab),
  ].join('|');
  // A plugin's stage page. The workbench moves the pages it shows out of the pool, so "there" means anywhere on the page.
  // A stage is a surface not inside another one, on both sides: one a plugin's stage hosts sits in that stage, not directly in the pool.
  const topLevel = (node) => !node.parentElement?.closest('[data-work-surface]');
  const poolOf = (root) => [...root.querySelectorAll('[data-surface-pool] [data-work-surface]')].filter(topLevel);
  const stageOf = (root, id) => poolOf(root).find((node) => node.dataset.workSurface === id) || null;
  const livePage = (id) => [...document.querySelectorAll('[data-work-surface="' + CSS.escape(id) + '"]')].filter(topLevel);

  const attrs = (live, next, keep = []) => {
    for (const attr of [...live.attributes]) if (!keep.includes(attr.name) && !next.hasAttribute(attr.name)) live.removeAttribute(attr.name);
    for (const attr of [...next.attributes]) if (!keep.includes(attr.name) && live.getAttribute(attr.name) !== attr.value) live.setAttribute(attr.name, attr.value);
  };
  // What the client owns on a tile (being asked, busy, retained-data badge) is left alone; everything else follows the server.
  const OWN = ['is-confirming', 'is-busy', 'is-retained'];
  const patchTile = (live, next) => {
    const classes = new Set([...live.classList].filter((name) => OWN.includes(name)));
    next.classList.forEach((name) => { if (!OWN.includes(name)) classes.add(name); });
    live.className = [...classes].join(' ');
    attrs(live, next, ['class']);
    const entry = live.querySelector(':scope > .plugin-rail-item'), entryNext = next.querySelector(':scope > .plugin-rail-item');
    if (entry && entryNext) attrs(entry, entryNext, ['class', 'tabindex']);
    const buttons = [...live.querySelectorAll(':scope > .plugin-rail-ops > button')], buttonsNext = [...next.querySelectorAll(':scope > .plugin-rail-ops > button')];
    buttons.forEach((button, index) => {
      const mate = buttonsNext[index]; if (!mate) return;
      attrs(button, mate, ['class']);
      button.className = mate.className;
      const words = button.querySelector('.mw-sr-only'), wordsNext = mate.querySelector('.mw-sr-only');
      if (words && wordsNext) words.textContent = wordsNext.textContent;
    });
  };
  // The stage pages that came with a plugin are put in the pool (they load their client when first shown, as every deferred
  // page does); the ones that went with a plugin are taken out. Pages the page already has are never replaced.
  const stageKey = node => node.dataset.pluginOwner && node.dataset.pluginContribution && node.dataset.pluginSurface
    ? [node.dataset.pluginOwner, node.dataset.pluginContribution, node.dataset.pluginSurface].join(":") : node.dataset.workSurface;
  const ownerStages = (root, id) => [...root.querySelectorAll('[data-work-surface]')].filter(node => node.dataset.pluginSlot === "workbench.main" ? node.dataset.pluginClient === id : topLevel(node) && node.dataset.workSurface === id);
  const patchStages = (next, came, gone) => {
    const livePool = document.querySelector('[data-surface-pool]'); if (!livePool) return;
    for (const id of gone) {
      const keys = new Set(ownerStages(next, id).map(stageKey));
      ownerStages(document, id).forEach(node => { if (!keys.has(stageKey(node))) { host.untrackSurface?.(node); node.remove(); } });
    }
    for (const id of came) {
      const keys = new Set(ownerStages(document, id).map(stageKey));
      for (const theirs of ownerStages(next, id)) {
        if (keys.has(stageKey(theirs))) continue;
        const node = document.importNode(theirs, true); livePool.append(node); host.trackSurface?.(node); keys.add(stageKey(node));
      }
    }
  };
  // The sections a plugin has in the directory (Feed's, with its source directory), keyed by plugin; each goes where the server puts it.
  const sectionsOf = (root) => [...(root.querySelector('.directory-content-scroll')?.children || [])].filter((node) => node.dataset?.pluginSection);
  const patchSections = (next) => {
    const scroll = document.querySelector('.directory-content-scroll');
    if (!scroll) return;
    const theirs = sectionsOf(next);
    const has = (list, key) => list.some((node) => node.dataset.pluginSection === key);
    sectionsOf(document).forEach((node) => { if (!has(theirs, node.dataset.pluginSection)) node.remove(); });
    theirs.forEach((node, index) => {
      if (has(sectionsOf(document), node.dataset.pluginSection)) return;
      const later = theirs.slice(index + 1).map((other) => sectionsOf(document).find((mine) => mine.dataset.pluginSection === other.dataset.pluginSection)).find(Boolean);
      scroll.insertBefore(document.importNode(node, true), later || null);
    });
  };
  // The rows of the settings lists a plugin brings (Coding's), per list and keyed by section; each goes where the server puts it,
  // and a list that was showing a row that went falls back to its first.
  const patchRows = (next) => {
    const left = [];
    for (const list of LISTS) {
      const theirs = rowsOf(next, list);
      const has = (rows, key) => rows.some((row) => row.dataset.settingsSection === key);
      rowsOf(document, list).forEach((row) => { if (!has(theirs, row.dataset.settingsSection)) { left.push(row.dataset.settingsSection); row.remove(); } });
      theirs.forEach((row, index) => {
        const mine = rowsOf(document, list);
        if (has(mine, row.dataset.settingsSection)) return;
        const after = mine.find((other) => other.dataset.settingsSection === theirs[index - 1]?.dataset.settingsSection);
        const node = document.importNode(row, true);
        if (after) after.after(node); else mine[0]?.before(node);
      });
    }
    left.forEach((section) => host.leaveSettingsSection?.(section));
  };
  // A dialog's choices can say what a plugin makes possible (a plugin offers Codex natively only when Coding is here).
  const patchChoices = (next) => {
    const liveDialogs = [...document.querySelectorAll('dialog')], nextDialogs = [...next.querySelectorAll('dialog')];
    if (liveDialogs.length !== nextDialogs.length) return;
    liveDialogs.forEach((dialog, index) => {
      const mine = [...dialog.querySelectorAll('option')], theirs = [...nextDialogs[index].querySelectorAll('option')];
      if (mine.length === theirs.length) mine.forEach((option, at) => { if (option.value === theirs[at].value) attrs(option, theirs[at], ['selected']); });
    });
  };
  // Shell-drawn plugin styles live in their own link tags so a plugin arriving or leaving brings or takes its sheet in place.
  const patchShellStyles = async (next) => {
    const wanted = new Map([...next.querySelectorAll('link[data-plugin-shell-style]')].map((link) => [link.dataset.pluginShellStyle, link]));
    document.querySelectorAll('link[data-plugin-shell-style]').forEach((link) => {
      if (!wanted.has(link.dataset.pluginShellStyle)) link.remove();
    });
    const pending = [];
    for (const [id, link] of wanted) {
      if (document.querySelector('link[data-plugin-shell-style="' + CSS.escape(id) + '"]')) continue;
      const node = document.importNode(link, true);
      pending.push(new Promise((done) => { node.addEventListener('load', done, { once: true }); node.addEventListener('error', done, { once: true }); }));
      document.head.append(node);
    }
    if (pending.length) await Promise.all(pending);
  };
  const fetchPage = async () => {
    const html=await molisWorkRequest(route('/')+(document.body.dataset.desktopShell==='true'?'?desktop=1':''),{as:'text',headers:{accept:'text/html'}});
    return new DOMParser().parseFromString(html,'text/html');
  };

  const follow = async (pluginId, adding, quiet) => {
    const next = await fetchPage();
    const ownerBoundaryChanged = Boolean(document.getElementById('molis-work-data')) !== Boolean(next.getElementById('molis-work-data'));
    const after = owned(next);
    const came = [...after].filter((id) => !rendered.has(id)), gone = [...rendered].filter((id) => !after.has(id));
    const name = nameOf(pluginId);
    const retained = readRetained();
    const wasRetained = retained.has(pluginId);
    gone.forEach((id) => retained.add(id));
    came.forEach((id) => retained.delete(id));
    writeRetained(retained);
    const also = [...came, ...gone].filter((id) => id !== pluginId).map(nameOf);
    const kind = quiet ? (also.length ? (adding ? 'aa' : 'ar') : '')
      : adding ? (wasRetained ? 'readded' : also.length ? 'aa' : '')
      : (gone.includes(pluginId) ? 'removed' : also.length ? 'ar' : '');
    const receipt = kind ? { kind, id: pluginId, name, also } : null;
    const reloadAfter = () => {
      if (receipt && TOAST_KEY) try { sessionStorage.setItem(TOAST_KEY, JSON.stringify(receipt)); } catch { /* best-effort storage */ }
      reload();
    };
    // What leaves is left first: a pane showing it goes back to where it was.
    gone.forEach((id) => host.leavePlugin?.(id));
    if (ownerBoundaryChanged) { reloadAfter(); return; }
    await patchShellStyles(next);
    const nextTiles = tiles(next);
    tiles().forEach((tile) => { const mate = nextTiles.find((other) => other.dataset.pluginTile === tile.dataset.pluginTile); if (mate) patchTile(tile, mate); });
    paintRetained();
    patchStages(next, came, gone); patchSections(next); patchRows(next); patchChoices(next);
    host.directoryChanged?.();
    // The plugins whose pages fill when the project has them fill them now (they are given the page the server renders, and
    // say so if they could not).
    const detail = { came, gone, next, failed: false };
    document.dispatchEvent(new CustomEvent('molis-work:plugins-changed', { detail }));
    if (detail.failed) { reloadAfter(); return; }
    const same = (a, b) => [...a].sort().join() === [...b].sort().join();
    // What the page has must now be what the server renders; if it is not, no half-way: load it again.
    if (!same(owned(), after) || unfollowed(document) !== unfollowed(next) || [...came, ...gone].some((id) => Boolean(stageOf(next, id)) !== (livePage(id).length > 0))) { reloadAfter(); return; }
    rendered = after; revision = next.body.dataset.projectPluginRevision;
    try { saveUiState?.(); } catch { /* Best-effort UI snapshot before membership refresh. */ }
    showReceipt(receipt);
  };

  const save = async (target, pluginId, adding, expectedRevision) => {
    if (!target || !expectedRevision) return { error: readText("workbench.plugin-membership.refresh-the-project-s-plugins-before-making-another"), readbackRequired: true };
    try {
      return { result: await molisWorkRequest('/api/settings/projects/'+encodeURIComponent(target)+'/plugins',{
        method: adding ? 'POST' : 'DELETE', body: { plugin_id: pluginId, expected_revision: expectedRevision }, fallback: readText(adding ? "workbench.plugin-membership.could-not-add-plugin" : "workbench.plugin-membership.could-not-remove-plugin"),
      }) };
    } catch (error) {
      const details = error.body?.details;
      if (details?.committed === true) return { error, result: details.membership ?? details.committed_membership, readbackRequired: !details.membership };
      return { error, readbackRequired: error.code === 'actions.conflict' };
    }
  };
  // Keep the saved selection visible even while the running pages still need a refresh.
  const showSaved = (snapshot) => {
    for (const tile of tiles()) {
      const toggle = tile.querySelector('[data-plugin-toggle]');
      if (!toggle) continue;
      const id = tile.dataset.pluginTile;
      const added = snapshot.plugins.includes(id);
      tile.classList.toggle('is-available', !added);
      const state = added ? 'added' : 'available';
      if (toggle.dataset.state === state) continue;
      toggle.dataset.state = state;
      tile.querySelector('.rail-beside').disabled = !added;
      toggle.title = readText(added ? "workbench.immersive-shell.turn-off-project-its-data-stays-comes-back" : "workbench.immersive-shell.add-project");
      const label = readText(added ? "workbench.immersive-shell.remove-name" : "workbench.immersive-shell.add-name", { name: nameOf(id) });
      toggle.setAttribute('aria-label', label);
      const words = toggle.querySelector('.mw-sr-only');
      if (words) words.textContent = label;
    }
  };
  const run = async (pluginId, action, quiet, expectedRevision) => {
    const adding = action === 'add';
    const tile = tileOf(pluginId);
    const available = tile?.classList.contains('is-available');
    tile?.classList.add('is-busy');
    // The tile answers at once; the server confirms, or the tile goes back.
    tile?.classList.toggle('is-available', !adding);
    try {
      const outcome = await save(projectId, pluginId, adding, expectedRevision);
      if (outcome.result) {
        revision = outcome.readbackRequired ? undefined : outcome.result.revision;
        if (outcome.error) showSaved(outcome.result);
        else {
          try { await follow(pluginId, adding, quiet); }
          catch (error) { if (Array.isArray(outcome.result?.plugins)) showSaved(outcome.result); if (!quiet) showToast?.(error, true); }
        }
      } else {
        tile?.classList.toggle('is-available', available);
        if (outcome.readbackRequired && revision === expectedRevision) revision = undefined;
      }
      if (outcome.error && !quiet) showToast?.(outcome.error, true);
      return outcome;
    } finally { tile?.classList.remove('is-busy'); }
  };
  // A queued click keeps the observation it was drawn from. The market has its own project list observation.
  let chain = Promise.resolve();
  const change = (pluginId, action, { quiet, expectedRevision = revision } = {}) => {
    const operation = chain.then(() => run(pluginId, action, quiet, expectedRevision));
    chain = operation.catch(() => undefined);
    return operation;
  };
  const restored = async (stage) => {
    const next = await fetchPage();
    await patchShellStyles(next);
    const mate = poolOf(next).find((node) => node.dataset.workSurface === stage.dataset.workSurface);
    if (mate) {
      // What the workspace set on the stage where it shows it stays; what the server draws now is added, the placeholder's mark goes.
      stage.removeAttribute('data-project-plugin-unavailable');
      for (const attr of [...mate.attributes]) if (attr.name !== 'hidden' && attr.name !== 'class' && stage.getAttribute(attr.name) !== attr.value) stage.setAttribute(attr.name, attr.value);
      stage.classList.add(...mate.classList);
      stage.replaceChildren(...[...mate.childNodes].map((node) => document.importNode(node, true)));
    }
    patchSections(next); patchRows(next);
    host.directoryChanged?.();
  };
  paintRetained();
  if (TOAST_KEY) {
    try {
      const pending = sessionStorage.getItem(TOAST_KEY);
      if (pending) { sessionStorage.removeItem(TOAST_KEY); const parsed = JSON.parse(pending); queueMicrotask(() => showReceipt(parsed)); }
    } catch { /* best-effort storage */ }
  }
  return { change, save, restored };
}`;
