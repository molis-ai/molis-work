import type { BlueprintLibraryResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { bar, btn, chip, errorLine, esc, glyph, layer, layerHead, layerRow, opens, pick, picks, primary, say, sideCard, size, spoken, token, type Step } from "./parts.js";
import { directories, directory, sourceIcons, sourceName, type Sources } from "./selection.js";
import { failureText, native, type Page, type Progress, type Selection, type Source, type Space } from "./state.js";

export type Pack = BlueprintLibraryResult["packs"][number];
export interface AskHost { selection: Selection; page: Page; progress: Progress; sources: Sources; packs(): readonly Pack[]; space(): Space | null; words(ref: Pack["title"]): string;
  /** A folder chosen now is for a scene that goes on with it. */
  planAhead(): boolean }

/** A row that only chooses files opens the system chooser itself: the inputs stay in the page, out of sight. */
export const picker = (kind: "directory" | "files" | "chat") =>
  `<input id="ob-pick-${kind}" class="mw-sr-only" type="file" multiple tabindex="-1" aria-hidden="true" data-upload="${kind}"${kind === "directory" ? " webkitdirectory directory" : ""}>`;

/** A press that opens a folder and goes on with it, from any step. In a web page it needs the chooser beside it. */
export const folderPick = { "data-open-folder": true, ...(native ? { "data-bring": "custom" } : { "data-choose": "directory" }) };
export const folderInput = () => native ? "" : picker("directory");

export function folderName(selection: Selection, source: Source): string {
  if (!directory(source)) return (source.metadata?.files[0]?.path ?? "").split("/")[0] || sourceName(source.kind);
  const path = selection.grants[source.kind]?.path ?? source.path ?? "";
  return path.split("/").filter(Boolean).pop() ?? sourceName(source.kind);
}

/** What a source is called where it stands in a sentence, a chip or the list of materials. */
export function sourceLabel({ selection, sources }: Pick<AskHost, "selection" | "sources">, source: Source): string {
  if (directory(source) || source.kind === "directory") return folderName(selection, source);
  const files = source.metadata?.files ?? [];
  if (source.kind === "files" || source.kind === "chat") return files.length === 1 ? files[0]!.path : say("workbench.arrange.files-n", { n: files.length || (source.references?.length ?? 0) });
  if (source.kind === "browser") return (source.url || source.text?.trim().split("\n")[0] || sourceName("browser")).slice(0, 60);
  if (source.kind === "mail") return sources.mailConnections(source).find(one => one.connection_id === source.connection_id)?.account_label || sources.mailTitle(source);
  return sourceName(source.kind);
}

function broughtChip(host: AskHost, source: Source): string {
  const { sources } = host, label = sourceLabel(host, source), accounts = sources.mailConnections(source);
  const html = source.kind !== "mail" ? undefined : `${accounts.length > 1 ? token(label, { "data-mail-account": true, title: say("workbench.arrange.press-to-change") }) : esc(label)} · ${
    token(say("workbench.context-onboarding.last-n-n", { n: source.days === 7 ? 7 : 30 }), { "data-mail-days": true, title: say("workbench.arrange.press-to-change") })}`;
  return chip({ label, html, icon: sourceIcons[source.kind], remove: { label: say("workbench.context-onboarding.remove-source", { name: label }), attrs: { "data-remove": source.kind } } });
}

function sourceMenu({ selection, sources }: AskHost): string {
  const mail = selection.source("mail"), connected = sources.mailConnections(mail).length > 0;
  const folders = native ? [
    layerRow({ icon: "folder", label: say("workbench.arrange.source.folder"), note: say("workbench.arrange.source.folder-note"), attrs: { "data-bring": "custom" } }),
  ] : [layerRow({ icon: "folder", label: say("workbench.arrange.source.folder"), note: say("workbench.arrange.source.folder-note"), attrs: { "data-choose": "directory" } })];
  const more = [
    ...(native ? directories.filter(kind => kind !== "custom").map(kind => layerRow({ icon: "folder", label: sourceName(kind), note: selection.grants[kind]?.path, attrs: { "data-bring": kind } })) : []),
    layerRow({ icon: "mail", label: say("workbench.arrange.source.mail"), note: connected || sources.mailConfigured(mail) ? say("workbench.arrange.source.mail-note") : say("workbench.arrange.source.mail-missing"),
      attrs: { "data-bring": "mail", disabled: !connected && !sources.mailConfigured(mail) } }),
    layerRow({ icon: "globe", label: say("workbench.arrange.source.page"), note: say("workbench.arrange.source.page-note"), attrs: { "data-bring": "browser" } }),
    layerRow({ icon: "message", label: say("workbench.context-onboarding.chat-history"), note: say("workbench.arrange.source.chat-note"), attrs: { "data-choose": "chat" } }),
    ...(selection.existing() ? [layerRow({ icon: "history", label: say("workbench.arrange.source.sessions"), note: selection.sessions?.allowed
      ? say("workbench.context-onboarding.sessions-n", { n: selection.sessions.readable }) : say("workbench.arrange.source.sessions-note"), attrs: { "data-bring": "sessions" } })] : []),
  ];
  return layer("ob-sources", say("workbench.arrange.bring"),
    layerRow({ icon: "file", label: say("workbench.arrange.source.files"), attrs: { "data-choose": "files" } }) + folders.join("") + layerHead(say("workbench.arrange.source.more")) + more.join(""));
}

const pageField = (source: Source) => `<div class="ob-page-text"><label class="ob-label" for="ob-page-text">${esc(say("workbench.context-onboarding.page-text"))}</label>
  <textarea class="mw-textarea" id="ob-page-text" rows="4" data-source-field="text" placeholder="${esc(say("workbench.context-onboarding.copy-content-need-page-paste-here"))}">${esc(source.text ?? "")}</textarea>
  <input type="url" class="mw-input" id="ob-page-url" data-source-field="url" aria-label="${esc(say("workbench.context-onboarding.page-address-optional"))}" placeholder="${esc(say("workbench.context-onboarding.page-address-optional"))}" value="${esc(source.url ?? "")}">
  <p class="ob-quiet">${esc(say("workbench.context-onboarding.only-pasted-text-used-other-tabs-history-never"))}</p>${btn({ label: say("workbench.arrange.source.page-done"), size: "sm", attrs: { "data-action": "page-done" } })}</div>`;

const sessionsPermit = () => `<div class="ob-page-text"><p>${esc(say("workbench.context-onboarding.sessions-permit-off"))}</p><p class="ob-quiet">${esc(say("workbench.context-onboarding.sessions-permit-note"))}</p>${
  btn({ label: say("workbench.context-onboarding.sessions-permit-allow"), icon: "shield", size: "sm", attrs: { "data-action": "sessions-permit" } })}</div>`;

/** A large folder is counted first; how far, and a way to stop with what is there. */
function counting({ progress: { counting: now, pausedScan, pausedUploads }, selection }: AskHost, paused: Source | null): string {
  if (now?.saving) return `<p class="ob-quiet" role="status">${esc(say("workbench.context-onboarding.list-large-being-saved"))}</p>`;
  if (now) return `<div class="ob-count" role="status">${now.nativeDir ? "" : bar(now.done, now.total, say("workbench.context-onboarding.count"))}<p class="ob-quiet">${esc(say(now.nativeDir ? "workbench.context-onboarding.counting-folder-progress" : "workbench.context-onboarding.seen-done-total-keeping-kept-size",
    { done: now.done, total: now.total, kept: now.kept, size: size(now.bytes) }))}</p>${btn({ label: say("workbench.context-onboarding.stop-counting"), size: "sm", attrs: { "data-action": "stop-scan" } })}</div>`;
  const upload = [...pausedUploads.keys()].find(kind => selection.source(kind)?.selected);
  if (!pausedScan && !paused && !upload) return "";
  return `<div class="ob-count"><p class="ob-quiet">${esc(say("workbench.context-onboarding.partial-scan-saved-note"))}</p>${btn({ label: say("workbench.context-onboarding.continue-counting"), size: "sm",
    attrs: { "data-action": "continue-scan", "data-kind": pausedScan?.kind ?? paused?.kind ?? upload } })}</div>`;
}

export function askView(host: AskHost, pausedFolder: Source | null): Step {
  const { selection, page, progress, sources } = host, journey = selection.journey!, name = journey.project_title ?? "";
  const brought = selection.picked().filter(source => source.kind !== "browser" || page.adding !== "browser");
  const browser = selection.source("browser"), wish = journey.wish ?? "", tidy = page.tidy, existing = selection.existing();
  const heading = tidy ? say("workbench.arrange.ask.tidy", { name }) : existing ? say("workbench.arrange.ask.add", { name }) : document.body.dataset.onboardingMode === "first_run" ? say("workbench.arrange.ask.first") : say("workbench.arrange.ask.new");
  const ready = Boolean(wish.trim()) || brought.some(sources.ready);
  const compose = `<div class="ob-compose" data-ob-drop><textarea data-fit id="ob-wish" rows="3" aria-label="${esc(heading)}" placeholder="${esc(say(tidy ? "workbench.arrange.ask.tidy-example" : "workbench.arrange.ask.example"))}">${esc(wish)}</textarea>${
    brought.length ? `<div class="ob-brought">${brought.map(source => broughtChip(host, source)).join("")}</div>` : ""}<div class="ob-compose__foot">${
    tidy ? "" : `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-slot="button" aria-label="${esc(say("workbench.arrange.bring"))}" title="${esc(say("workbench.arrange.bring"))}"${Object.entries(opens("ob-sources")).map(([key, value]) => value === true ? " " + key : ` ${key}="${value}"`).join("")}>${glyph("plus")}</button>${
      brought.length ? "" : `<span class="ob-quiet ob-hint">${esc(say("workbench.arrange.ask.hint"))}</span>`}`}<span class="ob-grow"></span>${
    primary(say("workbench.arrange.start"), "begin", { disabled: !ready || page.busy || !!progress.counting })}</div></div>`;
  const side = page.adding === "browser" && browser ? pageField(browser) : selection.sessions && !selection.sessions.allowed && !selection.sessions.error && selection.source("sessions")?.selected ? sessionsPermit() : "";
  const pending = journey.oauth_status === "pending" ? `<div class="ob-notice" role="status"><span>${esc(say("workbench.context-onboarding.finish-mail-authorization-browser", { provider: sources.mailAccountTitle(selection.source("mail")) }))}</span>${
    btn({ label: say("workbench.arrange.source.mail-skip"), size: "sm", attrs: { "data-action": "skip-auth" } })}</div>` : "";
  const resume = selection.config.resume && selection.config.resume.id !== journey.id && !wish && !brought.length ? `<p class="ob-resume">${glyph("history")}<span>${esc(selection.config.resume.title
    ? say("workbench.arrange.resume-named", { title: selection.config.resume.title }) : say("workbench.arrange.resume"))}</span>${btn({ variant: "link", size: "sm", label: say("workbench.arrange.resume-go"), attrs: { "data-action": "resume" } })}</p>` : "";
  const quick = tidy ? picks(heading, [say("workbench.arrange.tidy.finish"), say("workbench.arrange.tidy.next"), say("workbench.arrange.tidy.slim")].map(words => pick({ label: words, on: false, small: true, start: true, attrs: { "data-wish": words } }))) : "";
  const left = spoken(esc(heading), tidy ? say("workbench.arrange.ask.tidy-sub") : "", compose + quick + side + counting(host, pausedFolder) + pending + errorLine(page.error ? failureText(page.error) : "") + resume)
    + (tidy ? "" : sourceMenu(host) + (native ? "" : picker("directory")) + picker("files") + picker("chat"));
  return { id: "ask", view: tidy ? "tidy" : "ask", left, right: tidy ? stateCard(host.space()) : packList(host), back: document.body.dataset.onboardingMode === "first_run" && !existing };
}

function packList({ packs, words, selection }: AskHost): string {
  const row = (icon: string, title: string, note: string, data: string) => `<button type="button" class="ob-pack" ${data}><span class="ob-pack__mark">${glyph(icon)}</span><span><strong>${esc(title)}</strong><small>${esc(note)}</small></span>${glyph("chevron-right")}</button>`;
  const rows = packs().map(pack => row("grid", words(pack.title), words(pack.work), `data-pack="${esc(pack.source.plugin_id)}"`));
  if (!selection.existing() && document.body.dataset.onboardingMode !== "first_run") {
    rows.push(row("folder", say("workbench.arrange.open-folder"), say("workbench.arrange.open-folder-note"), native ? 'data-bring="custom" data-open-folder' : 'data-choose="directory" data-open-folder'));
  }
  return rows.length ? sideCard(say("workbench.arrange.packs"), `<div class="ob-packs">${rows.join("")}</div>`, "is-open") : "";
}

/** The project as it is now, said the way the person would look at it: what is open, who helps, nothing else. */
export function stateCard(space: Space | null): string {
  if (!space) return sideCard(say("workbench.arrange.tidy.now"), `<div class="ob-plan"><p class="ob-quiet" role="status">${esc(say("workbench.arrange.tidy.reading"))}</p></div>`);
  return sideCard(say("workbench.arrange.tidy.now"), `<div class="ob-plan"><p>${esc(space.plugins.length ? say("workbench.arrange.tidy.open-n", { n: space.plugins.length }) : say("workbench.arrange.tidy.open-none"))} ${
    space.plugins.map(plugin => chip({ label: plugin.name })).join(" ")}</p><p>${esc(space.roles.length ? say("workbench.arrange.tidy.roles", { roles: globalThis.format.list(space.roles) }) : say("workbench.arrange.tidy.roles-none"))}</p></div>`);
}
