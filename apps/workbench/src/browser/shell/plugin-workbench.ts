import { isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { readRefusedResponse } from "@molis-ai/molis-work-ui-host";
import { pluginsOn, toastFailure } from "../browser-utils.js";
import { downloadPageBlob, responseFileName } from "../plugin-frame/links.js";
import { bindAttachTarget, createHandoff, createWorks } from "./plugin-clients.js";
import {
  bindPortInput,
  continueFromArtifact,
  createEventRecovery,
  openArtifactFileWithHandler,
  renderArtifactFileHandlers,
} from "./plugin-event-recovery.js";
import { paintMarketUpdateCount, syncMarketProjectMenu } from "./plugin-membership.js";
import type { MarketHost } from "./ports.js";

interface MarketProject {
  project_id: string;
  display_name: string;
  revision?: string;
  plugins: string[];
  canManagePlugins?: boolean;
}
interface MarketUpdate {
  plugin_id: string;
}
interface MarketCtx {
  el: HTMLElement;
  sel: HTMLSelectElement;
  trig: HTMLButtonElement;
  pop: HTMLElement;
  lbl: HTMLElement;
  opts: HTMLElement;
  chk: HTMLTemplateElement;
  stat: HTMLElement;
  retry: HTMLButtonElement;
  link: HTMLElement | null;
  cnt: HTMLElement | null;
  host: MarketHost;
  rec: ReturnType<typeof createEventRecovery>;
  projs: MarketProject[] | null;
  upds: MarketUpdate[] | null | undefined;
  req: Promise<void> | null;
  updReq: Promise<void> | null;
  busy: boolean;
  dirty: boolean;
  rev: number;
  reading: boolean;
  intent: string;
}

const listOf = (value: string) => (value || "").split(" ").filter(Boolean);

function marketNameOf(market: HTMLElement, id: string) {
  const card = market.querySelector<HTMLElement>('[data-market-plugin="' + id + '"]');
  const heading = card && card.querySelector("h3");
  return heading ? heading.textContent : id;
}

function paintMarketCard(
  card: HTMLElement,
  m: MarketCtx,
  current: MarketProject | undefined,
  addedIds: string[],
  onlyAdded: boolean,
  query: string,
) {
  const added = addedIds.includes(card.dataset.marketPlugin!);
  card.hidden =
    (onlyAdded && !added) ||
    !(card.querySelector("h3")!.textContent + " " + card.querySelector("p")!.textContent)
      .toLocaleLowerCase()
      .includes(query);
  const button = card.querySelector<HTMLButtonElement>("[data-market-add]")!;
  button.disabled = !current?.revision || current.canManagePlugins !== true || m.busy || m.dirty;
  button.dataset.marketMembership = added ? "added" : "available";
  button.textContent = added
    ? globalThis.t.text("workbench.plugin-workbench.remove")
    : globalThis.t.text("workbench.plugin-workbench.add");
  const currentProject = m.sel.value === m.host.projectId;
  const openButton = card.querySelector<HTMLButtonElement>("[data-market-open]")!;
  openButton.hidden = !added || !currentProject;
  openButton.disabled = m.busy;
  button.classList.toggle("mw-btn--ghost", added);
  button.classList.toggle("mw-btn--secondary", !added);
  button.setAttribute(
    "aria-label",
    globalThis.t.text(added ? "workbench.plugin-workbench.remove-named" : "workbench.plugin-workbench.add-named", {
      name: card.querySelector("h3")!.textContent || "",
    }),
  );
  // What the operation brings or takes: said on the button before it is pressed, and only when there is something to say.
  const needs = listOf(card.dataset.marketNeeds!),
    neededBy = listOf(card.dataset.marketNeededBy!);
  const namesOf = (ids: string[]) => globalThis.listArg(ids.map((id) => marketNameOf(m.el, id)));
  const removingAlso = neededBy.filter((id) => addedIds.includes(id));
  const addingNeeds = needs.filter((id) => !addedIds.includes(id));
  const addingDependents = neededBy.filter((id) => !addedIds.includes(id));
  const title = added
    ? removingAlso.length
      ? globalThis.t.text("workbench.plugin-workbench.removing-also-removes-list", { list: namesOf(removingAlso) })
      : ""
    : [
        addingNeeds.length
          ? globalThis.t.text("workbench.plugin-workbench.also-adds-list", { list: namesOf(addingNeeds) })
          : "",
        addingDependents.length
          ? globalThis.t.text("workbench.plugin-workbench.plugins-that-depend-not-added-list", {
              list: namesOf(addingDependents),
            })
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
  if (current?.canManagePlugins === false) button.title = globalThis.t.text("common.error.team-policy-denied");
  else if (title) button.title = title;
  else button.removeAttribute("title");
  const update = added && currentProject ? m.upds?.find((item) => item.plugin_id === card.dataset.marketPlugin) : null;
  const upgradeButton = card.querySelector<HTMLButtonElement>("[data-market-upgrade]")!;
  upgradeButton.dataset.marketUpgrade = update?.plugin_id || "";
  upgradeButton.hidden = !update;
  upgradeButton.disabled = !current || m.busy || m.dirty || !update;
  const version = card.querySelector<HTMLElement>("[data-market-version]")!;
  if (update) {
    version.hidden = false;
    version.textContent = globalThis.t.text("workbench.plugin-workbench.upgrade-available");
    upgradeButton.textContent = globalThis.t.text("workbench.plugin-workbench.upgrade");
    upgradeButton.title = globalThis.t.text(
      "workbench.plugin-workbench.existing-data-granted-permissions-will-be-preserved",
    );
  } else {
    version.hidden = true;
    version.textContent = "";
  }
  return !card.hidden;
}

function filterMarketCatalog(m: MarketCtx) {
  const { el: market, sel, host } = m;
  m.rec.scope(Boolean(host.projectId) && sel.value === host.projectId);
  const current = m.projs?.find((project) => project.project_id === sel.value);
  const query = market.querySelector<HTMLInputElement>("[data-market-search]")!.value.trim().toLocaleLowerCase();
  const onlyAdded =
    market.querySelector<HTMLElement>('[data-market-scope][aria-pressed="true"]')?.dataset.marketScope === "added";
  const addedIds = current?.plugins ?? [];
  paintMarketUpdateCount(m.link, m.cnt, m.upds);
  const installed = market.querySelector<HTMLElement>("[data-market-installed-row]")!;
  installed.replaceChildren(
    ...addedIds.flatMap((id) => {
      const card = market.querySelector<HTMLElement>('[data-market-plugin="' + id + '"]');
      if (!card) return [];
      const item = document.createElement("button");
      const name = card.querySelector("h3")!.textContent;
      item.type = "button";
      item.className = "plugin-market-installed-item";
      item.dataset.marketFocus = id;
      item.append(card.querySelector<HTMLElement>(".plugin-market-icon")!.cloneNode(true), name);
      return [item];
    }),
  );
  const total = market.querySelector<HTMLElement>("[data-market-installed-count]");
  if (total) total.textContent = String(installed.childElementCount);
  market.querySelector<HTMLElement>("[data-market-installed]")!.hidden =
    installed.childElementCount === 0 || Boolean(query);
  let count = 0;
  market.querySelectorAll<HTMLElement>("[data-market-plugin]").forEach((card) => {
    if (paintMarketCard(card, m, current, addedIds, onlyAdded, query)) count++;
  });
  market.querySelector<HTMLElement>("[data-market-empty]")!.hidden = count > 0;
  market.querySelector<HTMLElement>("[data-market-catalog]")!.hidden = count === 0;
  syncMarketProjectMenu(m.sel, m.lbl, m.trig, m.pop, m.opts, m.chk);
}

async function toggleMarketMembership(button: HTMLButtonElement, m: MarketCtx, loadMarket: () => Promise<void> | null) {
  const { el: market, sel, stat, retry, host } = m;
  const project = m.projs!.find((row) => row.project_id === sel.value)!;
  const targetProject = project.project_id,
    expectedRevision = project.revision,
    pluginId = button.dataset.marketAdd!;
  const removing = button.dataset.marketMembership === "added";
  const beforeIds = project.plugins;
  const clickedCard = button.closest<HTMLElement>("[data-market-plugin]");
  const clickedNeededBy = clickedCard ? listOf(clickedCard.dataset.marketNeededBy!) : [];
  m.intent = "";
  retry.hidden = true;
  m.busy = true;
  sel.disabled = true;
  filterMarketCatalog(m);
  stat.textContent = removing
    ? globalThis.t.text("workbench.plugin-workbench.removing")
    : globalThis.t.text("workbench.plugin-workbench.adding");
  try {
    const { result, error, readbackRequired } =
      targetProject === host.projectId
        ? await host.membership.change(pluginId, removing ? "remove" : "add", { quiet: true, expectedRevision })
        : await host.membership.save(targetProject, pluginId, !removing, expectedRevision);
    if (result) Object.assign(project, { plugins: result.plugins, revision: result.revision });
    if (error) {
      if ((error as { code?: string }).code === "TEAM_POLICY_DENIED") project.canManagePlugins = false;
      if (readbackRequired) {
        project.revision = undefined;
        m.dirty = true;
        retry.hidden = false;
      }
      if ((error as { code?: string }).code === "actions.conflict")
        m.intent = globalThis.t.text(
          removing
            ? "workbench.plugin-workbench.conflict-remove-intent"
            : "workbench.plugin-workbench.conflict-add-intent",
          { name: marketNameOf(market, pluginId), project: project.display_name },
        );
      molisWorkRequest.show(stat, error);
      if (m.intent) stat.prepend(m.intent + " · ");
      if (readbackRequired || result) stat.parentElement!.scrollIntoView({ block: "nearest" });
      return;
    }
    // What went or came with it, from the plugin list before and after (not from the directory: the service decides); a plugin
    // that depends on it is not added with it, and the line says so when it happened.
    const also = (
      removing
        ? beforeIds.filter((id) => !result!.plugins.includes(id))
        : result!.plugins.filter((id) => !beforeIds.includes(id))
    ).filter((id) => id !== pluginId);
    const namesOf = (ids: string[]) => globalThis.listArg(ids.map((id) => marketNameOf(market, id)));
    const came =
      targetProject === host.projectId || !also.length
        ? ""
        : globalThis.t.text(
            removing ? "workbench.plugin-workbench.also-removed-list" : "workbench.plugin-workbench.also-added-list",
            { list: namesOf(also) },
          );
    const missingIds = removing ? [] : clickedNeededBy.filter((id) => !result!.plugins.includes(id));
    const missing = missingIds.length
      ? globalThis.t.text("workbench.plugin-workbench.plugins-that-depend-not-added-list", {
          list: namesOf(missingIds),
        })
      : "";
    const note = [came, missing]
      .filter(Boolean)
      .map((part) => globalThis.t.text("workbench.plugin-workbench.relation-note", { note: part }))
      .join("");
    const receipt =
      targetProject === PERSONAL_SPACE_PROJECT_ID
        ? globalThis.t.text(
            removing ? "workbench.plugin-workbench.removed-from-personal" : "workbench.plugin-workbench.added-to-personal",
          )
        : globalThis.t.text(
            removing ? "workbench.plugin-workbench.removed-from-project" : "workbench.plugin-workbench.added-to-project",
            { project: project.display_name },
          );
    stat.textContent = receipt + note;
    if (!removing) window.molisCraft?.land(clickedCard);
  } catch (error) {
    molisWorkRequest.show(stat, error);
  } finally {
    m.busy = false;
    sel.disabled = !m.projs?.length;
    filterMarketCatalog(m);
    if (m.dirty && retry.hidden) void loadMarket();
  }
}

async function upgradeMarketPlugin(pluginId: string, m: MarketCtx, loadMarket: () => Promise<void> | null) {
  m.busy = true;
  m.sel.disabled = true;
  filterMarketCatalog(m);
  m.stat.textContent = globalThis.t.text("workbench.plugin-workbench.upgrading-plugin");
  try {
    await molisWorkRequest(m.host.route("/api/plugins/" + encodeURIComponent(pluginId) + "/upgrade"), {
      body: {},
      fallback: globalThis.t.text("workbench.plugin-workbench.plugin-upgrade-failed"),
    });
    m.upds = m.upds?.filter((item) => item.plugin_id !== pluginId);
    m.stat.textContent = globalThis.t.text("workbench.plugin-workbench.upgraded");
    filterMarketCatalog(m);
  } catch (error) {
    molisWorkRequest.show(m.stat, error);
  } finally {
    m.busy = false;
    m.sel.disabled = !m.projs?.length;
    filterMarketCatalog(m);
    if (m.dirty) void loadMarket();
  }
}

function bindMarketEvents(m: MarketCtx, loadMarket: () => Promise<void> | null, placeProjectMenu: () => void) {
  const { el: market, sel, trig, pop, opts, host } = m;
  const { projectId, setMobileView, openPlugin } = host;
  const filter = () => filterMarketCatalog(m);
  document.addEventListener("molis-work:plugins-changed", () => {
    m.rev++;
    m.dirty = true;
    filter();
    if (!m.busy) void loadMarket();
  });
  market.addEventListener("input", filter);
  market.addEventListener("change", filter);
  // The dock bell opens this project's notifications, and the list only shows them for the current project.
  document.addEventListener("molis-work:plugin-events-reveal", () => {
    if (
      m.busy ||
      !projectId ||
      sel.value === projectId ||
      !m.projs?.some((project) => project.project_id === projectId)
    )
      return;
    sel.value = projectId;
    filter();
  });
  pop.addEventListener("toggle", () => {
    requestAnimationFrame(() => {
      const open = pop.matches(":popover-open");
      trig.setAttribute("aria-expanded", String(open));
      if (open) placeProjectMenu();
    });
  });
  pop.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [...opts.querySelectorAll("button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? index + 1 : index - 1;
    const target = buttons[Math.max(0, Math.min(buttons.length - 1, next < 0 ? 0 : next))];
    if (target) {
      event.preventDefault();
      target.focus();
    }
  });
  market
    .querySelector<HTMLElement>(".plugin-market-body")!
    .addEventListener("scroll", placeProjectMenu, { passive: true });
  addEventListener("resize", placeProjectMenu);
  market.addEventListener("click", async (event) => {
    const target = event.target as HTMLElement;
    const open = target.closest<HTMLElement>("[data-market-open]");
    if (open) {
      openPlugin?.(open.dataset.marketOpen!);
      if (matchMedia("(max-width: 600px)").matches) setMobileView("document");
      return;
    }
    const chosen = target.closest<HTMLElement>("[data-market-project-option]");
    if (chosen) {
      sel.value = chosen.dataset.marketProjectOption!;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      pop.hidePopover();
      return;
    }
    if (target.closest<HTMLButtonElement>("[data-market-retry]")) {
      void loadMarket();
      return;
    }
    const scope = target.closest<HTMLElement>("[data-market-scope]");
    if (scope) {
      market.querySelectorAll<HTMLElement>("[data-market-scope]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button === scope));
        button.classList.toggle("is-current", button === scope);
      });
      filter();
      return;
    }
    const installedItem = target.closest<HTMLElement>("[data-market-focus]");
    if (installedItem) {
      const card = market.querySelector<HTMLElement>('[data-market-plugin="' + installedItem.dataset.marketFocus + '"]');
      card?.focus({ preventScroll: true });
      card?.scrollIntoView({
        block: "nearest",
        behavior: isCraftStill() ? "auto" : "smooth",
      });
      return;
    }
    const upgrade = target.closest<HTMLButtonElement>("[data-market-upgrade]");
    if (upgrade?.dataset.marketUpgrade && !upgrade.disabled && !m.busy) {
      await upgradeMarketPlugin(upgrade.dataset.marketUpgrade, m, loadMarket);
      return;
    }
    const button = target.closest<HTMLButtonElement>("[data-market-add]");
    if (button && !button.disabled && !m.busy) await toggleMarketMembership(button, m, loadMarket);
  });
}

function createMarketController(host: MarketHost) {
  const { route, translate: readText, projectId } = host;
  const market = document.querySelector<HTMLElement>('[data-work-surface="market"]')!;
  const link = document.querySelector<HTMLElement>('[data-global-menu] [data-plugin-id="market"]');
  const m: MarketCtx = {
    el: market,
    sel: market.querySelector<HTMLSelectElement>("[data-market-project]")!,
    trig: market.querySelector<HTMLButtonElement>("[data-market-project-trigger]")!,
    pop: market.querySelector<HTMLElement>("[data-market-project-popover]")!,
    lbl: market.querySelector<HTMLElement>("[data-market-project-label]")!,
    opts: market.querySelector<HTMLElement>("[data-market-project-options]")!,
    chk: market.querySelector<HTMLTemplateElement>("[data-market-project-check]")!,
    stat: market.querySelector<HTMLElement>("[data-market-status]")!,
    retry: market.querySelector<HTMLButtonElement>("[data-market-retry]")!,
    link,
    cnt: link?.querySelector<HTMLElement>("[data-market-update-count]") ?? null,
    host,
    rec: createEventRecovery(host, market),
    projs: null,
    upds: null,
    req: null,
    updReq: null,
    busy: false,
    dirty: true,
    rev: 0,
    reading: false,
    intent: "",
  };
  const placeProjectMenu = () => {
    const box = m.trig.getBoundingClientRect();
    const width = Math.max(box.width, 220);
    m.pop.style.top = box.bottom + 6 + "px";
    m.pop.style.left = Math.max(12, Math.min(box.right - width, innerWidth - width - 12)) + "px";
    m.pop.style.right = "auto";
    m.pop.style.bottom = "auto";
    m.pop.style.width = width + "px";
  };
  const refreshUpdates = () => {
    if (m.updReq) return m.updReq;
    m.updReq = (async () => {
      try {
        if (!projectId) {
          m.upds = [];
          return;
        }
        const response = await molisWorkRequest<{ updates: MarketUpdate[] }>(route("/api/plugins/runtime/updates"), {
          fallback: globalThis.t.text("workbench.plugin-workbench.could-not-check-plugin-updates"),
        });
        if (!Array.isArray(response.updates))
          throw new Error(globalThis.t.text("workbench.plugin-workbench.could-not-check-plugin-updates"));
        m.upds = response.updates;
      } catch (error) {
        m.upds = null;
        throw error;
      } finally {
        paintMarketUpdateCount(m.link, m.cnt, m.upds);
      }
    })().finally(() => {
      m.updReq = null;
    });
    return m.updReq;
  };
  const loadMarket = (): Promise<void> | null => {
    if (m.req || m.busy) return m.req;
    const revision = m.rev,
      selectedProject = m.sel.value;
    // The first read and a retry say they are reading. Following a change in the background leaves the line alone: it may be
    // the receipt of what the person just did, and clearing it moves every card under the pointer.
    m.reading ||= !m.projs || !m.retry.hidden;
    m.dirty = true;
    m.sel.disabled = true;
    m.retry.hidden = true;
    if (m.reading) m.stat.textContent = globalThis.t.text("workbench.plugin-workbench.loading-projects");
    m.req = (async () => {
      try {
        const latest = (
          await molisWorkRequest<{ projects: MarketProject[] }>("/api/settings/project-plugins", {
            fallback: globalThis.t.text("workbench.plugin-workbench.could-not-load-project-plugins"),
          })
        ).projects.map(pluginsOn);
        let updateError;
        try {
          await refreshUpdates();
        } catch (error) {
          updateError = error;
        }
        if (revision !== m.rev) return;
        m.projs = latest;
        m.dirty = false;
        m.sel.replaceChildren(...m.projs.map((project) => new Option(project.display_name, project.project_id)));
        if (m.projs.some((project) => project.project_id === selectedProject)) m.sel.value = selectedProject;
        else if (m.projs.some((project) => project.project_id === projectId)) m.sel.value = projectId;
        m.sel.disabled = !m.projs.length;
        if (m.intent)
          m.stat.textContent = readText(
            "workbench.plugin-workbench.review-the-current-plugins-before-trying-again-intent",
            { intent: m.intent },
          );
        else if (!m.projs.length)
          m.stat.textContent = readText("workbench.plugin-workbench.create-project-before-adding-plugins");
        else if (m.reading) m.stat.textContent = "";
        m.reading = false;
        if (updateError) {
          molisWorkRequest.show(m.stat, updateError);
          m.retry.hidden = false;
        }
        filterMarketCatalog(m);
      } catch (error) {
        if (revision === m.rev) {
          molisWorkRequest.show(m.stat, error);
          m.retry.hidden = false;
        }
      }
    })().finally(() => {
      m.req = null;
      m.sel.disabled = m.busy || !m.projs?.length;
      filterMarketCatalog(m);
      if (revision !== m.rev && !m.busy) void loadMarket();
    });
    filterMarketCatalog(m);
    return m.req;
  };
  bindMarketEvents(m, loadMarket, placeProjectMenu);
  void refreshUpdates().catch((error) => {
    molisWorkRequest.show(m.stat, error);
    m.retry.hidden = false;
  });
  return { loadMarket };
}

function bindArtifactEvents(
  host: MarketHost,
  shell: HTMLElement | null,
  detail: HTMLElement,
  artifactBase: string,
  inArtifactStage: (path: string) => boolean,
  loadArtifacts: (path?: string, refresh?: boolean) => Promise<void>,
) {
  const { route, translate: readText, setSurface, setMobileView, openTabItem, openPlugin } = host;
  // A version's file is fetched here, so its button shows the wait, the save is confirmed, and a failure offers the same save again.
  const pageOwner = {
    own: (release: () => void) => (
      addEventListener("pagehide", release, { once: true }), () => removeEventListener("pagehide", release)
    ),
  };
  const saveArtifactFile = (link: HTMLAnchorElement): Promise<void> =>
    globalThis.molisBusy(link, async () => {
      try {
        const response = await molisWorkRequest<Response>(link.href, { as: "response" });
        if (!response.ok) throw await readRefusedResponse(response, molisWorkRequest.text(null));
        downloadPageBlob(await response.blob(), responseFileName(response), pageOwner);
        window.molisToast?.(readText("workbench.browser-ui.download-started"), { duration: "short" });
      } catch (error) {
        toastFailure(error, undefined, { retry: () => void saveArtifactFile(link) });
      }
    });
  document.addEventListener("molis-work:plugins-changed", () => renderArtifactFileHandlers(detail));
  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const fileHandlerButton = target.closest<HTMLElement>("[data-artifact-file-open]");
    if (fileHandlerButton) return void openArtifactFileWithHandler(fileHandlerButton);
    const continueButton = target.closest<HTMLElement>("[data-artifact-continue]");
    if (continueButton) return void continueFromArtifact(continueButton as HTMLButtonElement, host);
    const retryButton = target.closest<HTMLButtonElement>("[data-artifact-retry]");
    if (retryButton) return void loadArtifacts(retryButton.dataset.artifactRetry);
    const download = target.closest<HTMLAnchorElement>("a[data-artifact-download]");
    if (download && event.button === 0 && !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) {
      event.preventDefault();
      if (download.getAttribute("aria-busy") !== "true") void saveArtifactFile(download);
      return;
    }
    const collapse = target.closest<HTMLElement>("[data-artifact-collapse]");
    if (collapse) {
      event.preventDefault();
      openPlugin?.("artifacts");
      return void loadArtifacts(artifactBase);
    }
    const link = target.closest<HTMLAnchorElement>("a[href]");
    if (
      !link ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      link.download ||
      link.target
    )
      return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || !inArtifactStage(url.pathname)) return;
    event.preventDefault();
    if (link.closest<HTMLElement>("[data-frame-block]") || event.detail > 1) return;
    setSurface("artifacts");
    openTabItem?.("artifacts", url.pathname, link.dataset.tabTitle || link.textContent?.trim());
    void loadArtifacts(url.pathname);
    if (matchMedia("(max-width: 600px)").matches) setMobileView(url.pathname === artifactBase ? "tree" : "document");
  });
  shell?.addEventListener("molis-work:select-item", (event) => {
    // A version's own path (/artifacts/versions/UUID, as search, the side panel and toasts give it) opens in this project.
    const raw = (event as CustomEvent).detail.itemId || artifactBase,
      path = !inArtifactStage(raw) && raw.startsWith("/artifacts") ? route(raw) : raw;
    if (inArtifactStage(path)) void loadArtifacts(path);
  });
}

function createArtifactController(host: MarketHost) {
  const { route, translate: readText } = host;
  const shell = document.querySelector<HTMLElement>("[data-artifact-stage-shell]");
  const directory = shell?.querySelector<HTMLElement>("[data-artifact-directory]")!;
  const detail = shell?.querySelector<HTMLElement>("[data-artifact-detail]")!;
  const workspace = detail?.parentElement,
    selection = detail?.dataset;
  const artifactBase = route("/artifacts"),
    artifactKey = "molis-work-artifact-selection:" + route("/");
  const inArtifactStage = (path: string) => path === artifactBase || path?.startsWith(artifactBase + "/");
  let artifactPath: string | null = null,
    artifactRequest: AbortController | null = null;
  try {
    const storedPath = sessionStorage.getItem(artifactKey);
    if (inArtifactStage(storedPath!)) artifactPath = storedPath;
  } catch {
    /* Ignore unavailable sessionStorage for last artifact path. */
  }
  // A write belongs to the fragment that submitted it, including in a cloned workspace pane.
  const refreshArtifactAfterWrite = (source: HTMLElement) => {
    const holder = source.closest<HTMLElement>("[data-artifact-detail]");
    const path = holder?.dataset.artifactFragmentPath,
      reference = source.dataset.artifactReference;
    return () => {
      if (
        !path ||
        !inArtifactStage(path) ||
        !source.isConnected ||
        source.closest<HTMLElement>("[data-artifact-detail]") !== holder ||
        holder.dataset.artifactFragmentPath !== path ||
        source.dataset.artifactReference !== reference
      )
        return;
      if (holder === detail) void loadArtifacts(path, true);
      else holder.dispatchEvent(new CustomEvent("molis-work:refresh-artifact-pane", { bubbles: true }));
    };
  };
  const showArtifacts = () => {
    const selected = Boolean(detail.querySelector<HTMLElement>("[data-artifact-id]"));
    shell?.setAttribute("data-expanded", String(selected));
    if (workspace) workspace.hidden = !selected;
    void loadArtifactWorks();
    showHandoff();
    renderArtifactFileHandlers(detail);
  };
  const loadArtifacts = async (path = artifactPath || artifactBase, refresh = false) => {
    if (!refresh && !artifactRequest && selection.artifactFragmentPath === path) {
      showArtifacts();
      return;
    }
    artifactRequest?.abort();
    const controller = (artifactRequest = new AbortController());
    delete selection.artifactFragmentPath;
    const message = document.createElement("p");
    message.textContent = readText("workbench.plugin-workbench.loading-artifacts");
    message.role = "status";
    if (workspace?.hidden && directory && directory.querySelector<HTMLButtonElement>("[data-artifact-retry]")) {
      directory.replaceChildren(message);
    } else {
      detail.replaceChildren(message);
    }
    try {
      const template = document.createElement("template");
      const fallback = readText("workbench.plugin-workbench.could-not-load-artifacts");
      template.innerHTML = await molisWorkRequest<string>(path, {
        as: "text",
        accept: [404],
        headers: { "x-molis-work-fragment": "artifact-workbench" },
        signal: controller.signal,
        fallback,
      });
      if (controller !== artifactRequest) return;
      const nextDirectory = template.content.querySelector<HTMLElement>("[data-artifact-directory]");
      const nextDetail = template.content.querySelector<HTMLElement>("[data-artifact-detail]");
      const language = nextDetail?.dataset.artifactFragmentLanguage;
      if (!nextDirectory || !language) throw new Error(fallback);
      // The page keeps its language for its whole life; a fragment in another one means another window switched, and this page reloads.
      const current = document.documentElement.dataset.uiLanguageTag;
      if (current && language !== current) throw new Error(readText("workbench.language.window-failed"));
      directory.replaceChildren(...nextDirectory.childNodes);
      detail.replaceChildren(...nextDetail.childNodes);
      selection.artifactFragmentPath = path;
      artifactPath = path;
      try {
        sessionStorage.setItem(artifactKey, path);
      } catch {
        /* Ignore sessionStorage write failure for last artifact path. */
      }
      showArtifacts();
    } catch (error) {
      if (controller.signal.aborted) return;
      delete selection.artifactFragmentPath;
      const box = document.createElement("div");
      box.className = "mw-empty mw-empty--error";
      box.setAttribute("role", "alert");
      molisWorkRequest.show(message, error);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-btn mw-btn--secondary mw-btn--sm";
      button.dataset.artifactRetry = path;
      button.textContent = readText("common.control.retry");
      box.append(message, button);
      if (workspace?.hidden && directory) directory.replaceChildren(box);
      else detail.replaceChildren(box);
    } finally {
      if (controller === artifactRequest) artifactRequest = null;
    }
  };
  bindAttachTarget(route, refreshArtifactAfterWrite);
  const loadArtifactWorks = createWorks(detail, route);
  const showHandoff = createHandoff(detail, host);
  bindPortInput(route, refreshArtifactAfterWrite);
  bindArtifactEvents(host, shell, detail, artifactBase, inArtifactStage, loadArtifacts);
  return {
    openArtifacts: () => {
      if (!artifactRequest)
        setTimeout(() => {
          if (!artifactRequest) void loadArtifacts();
        }, 0);
    },
    showHandoff,
  };
}

/** Workbench composes bundled project entries and exact Artifact contributions. */
export const createPluginWorkbench = (host: MarketHost) => {
  const market = createMarketController(host);
  const artifacts = createArtifactController(host);
  // Opening the library reads its last place only after the opening that showed it: a restore names its version in the same turn, and that read wins.
  return {
    open: (surface: string) => {
      if (surface === "market") void market.loadMarket();
      if (surface === "artifacts") artifacts.openArtifacts();
    },
    syncExecutors: (partitionId: string, offers: ReturnType<typeof host.executors>) => {
      if (partitionId === host.projectId) artifacts.showHandoff(offers);
    },
  };
};
