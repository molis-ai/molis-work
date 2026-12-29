import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { codeOf, collectPages, statusOf, readStoredJson, writeStoredJson, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { FEED_CAPTURE_USE_ID, FEED_OPEN_OPTION_ID, FEED_PLUGIN_ID, INBOX_ADMIT_OPTION_ID } from "../constants.js";
import type { FeedOutRuleRecord } from "../projection.js";
import type { FeedPage } from "./factory.js";
import type { SourceReadback } from "./sources.js";

const uiText = globalThis.t;

type DraftJudgment = Pick<JudgmentRuleRecord, "id" | "updated_at">;
interface PendingEnable extends DraftJudgment { judgment: ActionReference }
interface RuleDraft {
  mode?: string; fields?: Record<string, string>; judgment?: DraftJudgment;
  enabling?: { input: string; request_id: string; authored?: PendingEnable };
}
interface RuleInput { mode: string; instructions: string; contains: string; judgment: ActionReference | null; name: string; admission: string }
interface Preview { samples: Array<{ item_id: string; title: string; input: string; matched: boolean }> }
type Words = { text_key?: string; text_args?: TextArgs };
interface Catalog { choices: Array<{ reference: ActionReference; title: string; available: boolean; reason?: string } & Words>; uses: Array<{ rule_id: string; enabled: boolean; available: boolean; code: string | null } & Words> }
const fields = ["data-feed-out-rule-name", "data-feed-out-rule-contains", "data-feed-rule-instructions", "data-feed-out-rule-function-key", "data-feed-out-rule-admission"];

/** Feed writes its judgment rule through five exact, provider-pinned authoring actions; a rule is live once saved (D-16), and a trial is optional. */
export function feedRules(page: FeedPage, reread: SourceReadback) {
  const { host, q, all } = page, drafts = new Map<string, RuleDraft>();
  // Returning to a source unlocks its form even while a save is still waiting for a reply.
  const submitting = new Set<string>();
  const key = (section: HTMLElement) => host.route("/") + ":feed-rule:" + section.dataset.feedOutRules;
  const state = (section: HTMLElement): RuleDraft => { const id = key(section); if (!drafts.has(id)) { const value = readStoredJson<RuleDraft | null>(id, null, "session"); drafts.set(id, value && typeof value === "object" ? value : {}); } return drafts.get(id)!; };
  const fieldValue = (section: HTMLElement, attr: string) => q<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("[" + attr + "]", section)?.value || "";
  const persist = (section: HTMLElement, draft: RuleDraft) => {
    if (drafts.get(key(section)) === draft) writeStoredJson(key(section), draft, "session");
  };
  const remember = (section: HTMLElement): RuleDraft => {
    // A receipt for the previous edit may still arrive after the person comes back.
    const draft = { ...state(section) };
    drafts.set(key(section), draft);
    draft.mode = section.dataset.ruleMode || "keyword";
    draft.fields = Object.fromEntries(fields.map(attr => [attr, fieldValue(section, attr)]));
    persist(section, draft);
    return draft;
  };
  const status = (section: HTMLElement, message: unknown) => { const node = q("[data-feed-rule-status]", section); if (!node) return; node.hidden = !message; node.dataset.error = String(Boolean(message) && typeof message !== "string"); if (typeof message === "string") node.textContent = message; else molisWorkRequest.show(node, message); };
  const mode = (section: HTMLElement, next: string) => { section.dataset.ruleMode = next; all("[data-feed-rule-mode]", section).forEach(button => button.setAttribute("aria-pressed", String(button.dataset.feedRuleMode === next))); all("[data-feed-rule-field]", section).forEach(field => field.hidden = field.dataset.feedRuleField !== next); };
  const authoring = (name: "list" | "get" | "create" | "update" | "preview") => ({ capability_id: "functions.authoring." + name, provider_id: "system.functions" });
  // Neither of these asks whether the person is still here: saving a rule is a write and runs to its end. A preview asks after each.
  const requireAuthoring = async (name: "preview" | "update") => {
    const available = await host.actionAvailability(authoring(name));
    if (!available.available) {
      const details = available as { code?: string; reason?: string; text_key?: string; text_args?: TextArgs };
      throw Object.assign(new Error(details.reason || details.code || "Action unavailable"), {
        code: details.code || "actions.unavailable",
        text_key: details.text_key ?? "feed.rule-authoring.original-judgment-capability-unavailable-choose-again",
        ...(details.text_args ? { text_args: details.text_args } : {}),
      });
    }
  };
  const action = <T>(name: Parameters<typeof authoring>[0], input: unknown): Promise<T> => host.invokeAction<T>(authoring(name), input);
  const catalog = async (section: HTMLElement) => {
    const select = q<HTMLSelectElement>("[data-feed-out-rule-function-key]", section); if (!select) return;
    const check = page.guard(), sequence = String(Number(select.dataset.catalogRequest || 0) + 1);
    select.dataset.catalogRequest = sequence; section.dataset.catalogState = "loading";
    try {
      const result = await page.api<Catalog>("/out-rules/judgments"); check(); if (!section.isConnected || !select.isConnected || select.dataset.catalogRequest !== sequence) return;
      section.dataset.catalogState = "loaded";
      const selected = select.value || state(section).fields?.["data-feed-out-rule-function-key"] || "";
      select.replaceChildren(new Option(uiText.text("feed.ui.choose-a-rule"), ""));
      result.choices.forEach(choice => { const option = new Option(choice.title + (choice.available ? "" : " · " + (choice.text_key ? uiText.text(choice.text_key, choice.text_args) : uiText.text("feed.rule-authoring.original-judgment-capability-unavailable-choose-again"))), JSON.stringify(choice.reference)); option.disabled = !choice.available; select.append(option); });
      if (selected && ![...select.options].some(option => option.value === selected)) { const option = new Option(uiText.text("feed.rule-authoring.original-judgment-capability-unavailable-choose-again"), selected); option.disabled = true; select.append(option); } select.value = selected;
      const usable = result.choices.filter(choice => choice.available);
      all("[data-feed-out-rule-row]", section).forEach(row => {
        const use = result.uses.find(entry => entry.rule_id === row.dataset.feedOutRuleRow), label = q("[data-feed-rule-binding-status]", row); if (!label || !use) return;
        // With no model to ask, the rule is fine: its messages wait until there is one.
        const waiting = use.code === "actions.model_required";
        label.textContent = !use.enabled ? uiText.text("feed.rule-authoring.disabled") : waiting ? uiText.text("feed.rule-authoring.waiting-for-model") : use.available ? uiText.text("feed.rule-authoring.enabled") : use.text_key ? uiText.text(use.text_key, use.text_args) : uiText.text("feed.rule-authoring.original-judgment-capability-unavailable-configure-again");
        // A turned-on use whose judgment cannot serve it stands out and offers to point the rule at another judgment.
        const stuck = use.enabled && !use.available && !waiting; row.dataset.attention = String(stuck);
        const statusWrap = q("[data-feed-rule-status-wrap]", row), icon = q("[data-feed-rule-attention-icon]", row), judgmentPart = q("[data-feed-rule-judgment-part]", row);
        if (statusWrap) { statusWrap.classList.toggle("mw-status", stuck); statusWrap.classList.toggle("mw-status--plain", stuck); statusWrap.classList.toggle("mw-status--attention", stuck); }
        if (icon) icon.hidden = !stuck;
        if (judgmentPart) judgmentPart.hidden = stuck;
        const open = q<HTMLButtonElement>("[data-feed-out-rule-rechoose]", row), form = q("[data-feed-out-rule-rechoose-form]", row), pick = q<HTMLSelectElement>("[data-feed-out-rule-rechoose-select]", row), save = q<HTMLButtonElement>("[data-feed-out-rule-rechoose-save]", row);
        if (open && form) { if (!stuck) form.hidden = true; open.hidden = !stuck || !form.hidden; }
        if (pick) { const kept = pick.value; pick.replaceChildren(new Option(uiText.text("feed.ui.choose-a-rule"), ""), ...usable.map(choice => new Option(choice.title, JSON.stringify(choice.reference)))); pick.value = usable.some(choice => JSON.stringify(choice.reference) === kept) ? kept : ""; pick.disabled = !usable.length; }
        if (save && !save.dataset.saving) save.disabled = !usable.length;
        const empty = q("[data-feed-out-rule-rechoose-empty]", row); if (empty) empty.hidden = usable.length > 0;
      });
    } catch (error) {
      if (section.isConnected && select.dataset.catalogRequest === sequence) delete section.dataset.catalogState;
      try { check(); status(section, error); } catch { /* Old editor. */ }
    }
  };
  const hydrate = (force = false) => all("[data-feed-out-rules]").forEach(section => {
    const composer = q("[data-feed-rule-composer]", section); if (!composer || section.closest("[hidden]")) return;
    // A mode this page does not offer (a draft kept from the personal space, where the judging ones are) opens as keyword.
    const saved = state(section); mode(section, saved.mode && q('[data-feed-rule-mode="' + saved.mode + '"]', section) ? saved.mode : "keyword");
    if (!composer.dataset.hydrated) { for (const [attr, text] of Object.entries(saved.fields || {})) { const field = q<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("[" + attr + "]", section); if (field) field.value = text; } composer.dataset.hydrated = "true"; }
    if (force || !section.dataset.catalogState) void catalog(section);
  });
  const read = (section: HTMLElement): RuleInput => {
    const value = (attr: string) => fieldValue(section, attr).trim();
    const current = section.dataset.ruleMode || "keyword";
    const instructions = current === "natural" ? value("data-feed-rule-instructions") : "";
    const contains = current === "keyword" ? value("data-feed-out-rule-contains") : "";
    const selected = current === "existing" ? value("data-feed-out-rule-function-key") : "";
    if (current === "keyword" && !contains) throw new Error(uiText.text("feed.rule-authoring.enter-keyword-preview-matching-messages"));
    if (current === "natural" && !instructions) throw new Error(uiText.text("feed.rule-authoring.describe-messages-want-capture-first"));
    if (current === "existing" && !selected) throw new Error(uiText.text("feed.rule-authoring.choose-rule"));
    return { mode: current, instructions, contains, judgment: selected ? JSON.parse(selected) as ActionReference : null, name: value("data-feed-out-rule-name") || contains || instructions, admission: value("data-feed-out-rule-admission") || "suggest" };
  };
  type Answer = { function: JudgmentRuleRecord };
  const currentRule = async (id: string) => (await action<Answer>("get", { id })).function;
  const ensureDraft = async (saved: DraftJudgment | undefined, rule: RuleInput, checkPreview?: () => void) => {
    let fn: JudgmentRuleRecord | undefined;
    if (saved) {
      const current = await currentRule(saved.id);
      checkPreview?.();
      // A preview or sample leaves updated_at alone. An edit elsewhere owns that definition now.
      if (current.updated_at === saved.updated_at) {
        if (current.name === rule.name && current.instructions === rule.instructions) return current;
        fn = current;
      }
    }
    if (!fn) {
      const function_key = "feed_rule_" + crypto.randomUUID().replaceAll("-", "");
      try { fn = (await action<Answer>("create", { name: rule.name, function_key, primitive: "noul" })).function; }
      catch (error) {
        const status = statusOf(error);
        if (status && status >= 400 && status < 500 && codeOf(error) !== "functions.key_conflict") throw error;
        fn = (await action<{ functions: JudgmentRuleRecord[] }>("list", {})).functions.find(item => item.function_key === function_key);
        if (!fn) throw error;
      }
    }
    return (await action<Answer>("update", { id: fn.id, reuse_preview_at: fn.updated_at, patch: {
      name: rule.name, instructions: rule.instructions,
      criteria: { true_description: uiText.text("feed.rule-authoring.matches"), false_description: uiText.text("feed.rule-authoring.does-not-match") },
      use_id: FEED_CAPTURE_USE_ID, use_owner: FEED_PLUGIN_ID, subject_kinds: ["feed_item"], option_map: { true: INBOX_ADMIT_OPTION_ID, false: FEED_OPEN_OPTION_ID },
    } })).function;
  };
  // Only a judgment this composer made has a unique reference for checking a lost enable reply.
  const enabled = async (source: string, previous: PendingEnable, rule: RuleInput) => {
    const { rules } = await page.api<{ rules: FeedOutRuleRecord[] }>("/out-rules");
    const existing = rules.find(({ judgment }) => judgment?.capability_id === previous.judgment.capability_id && judgment.provider_id === previous.judgment.provider_id);
    if (!existing) return false;
    if (!existing.enabled || existing.name !== rule.name || existing.match.source_id !== source || existing.match.contains
      || existing.match.source_kind || existing.admission !== rule.admission || (await currentRule(previous.id)).updated_at !== previous.updated_at) {
      throw new Error(uiText.text("common.error.conflict"));
    }
    return true;
  };
  const clearPreview = (composer: HTMLElement) => {
    const result = q("[data-feed-rule-preview]", composer);
    if (!result || result.hidden) return;
    result.hidden = true;
    if (q("[data-feed-rule-status]", composer)?.dataset.error !== "true") status(composer, "");
  };
  for (const type of ["input", "change"] as const) page.listen(type, event => {
    const composer = event.target instanceof Element && event.target.closest<HTMLElement>("[data-feed-rule-composer]");
    const section = composer && composer.closest<HTMLElement>("[data-feed-out-rules]");
    if (composer && section) { clearPreview(composer); remember(section); }
  });
  const click = async (target: Element): Promise<boolean> => {
    const modeButton = target.closest<HTMLElement>("[data-feed-rule-mode]"); if (modeButton) { const section = modeButton.closest<HTMLElement>("[data-feed-out-rules]"); if (section) { mode(section, modeButton.dataset.feedRuleMode!); remember(section); const preview = q("[data-feed-rule-preview]", section); if (preview) preview.hidden = true; status(section, ""); if (modeButton.dataset.feedRuleMode === "existing") await catalog(section); } return true; }
    const rechoose = target.closest<HTMLButtonElement>("[data-feed-out-rule-rechoose],[data-feed-out-rule-rechoose-cancel]");
    if (rechoose) {
      const row = rechoose.closest<HTMLElement>("[data-feed-out-rule-row]"), form = row && q("[data-feed-out-rule-rechoose-form]", row), open = row && q<HTMLButtonElement>("[data-feed-out-rule-rechoose]", row);
      if (!form || !open) return true;
      const opening = rechoose === open, pick = q<HTMLSelectElement>("[data-feed-out-rule-rechoose-select]", form), cancel = q<HTMLButtonElement>("[data-feed-out-rule-rechoose-cancel]", form);
      form.hidden = !opening; open.hidden = opening;
      (opening ? (pick && !pick.disabled ? pick : cancel) : open)?.focus();
      return true;
    }
    const use = target.closest<HTMLButtonElement>("[data-feed-out-rule-rechoose-save]");
    if (use) {
      const row = use.closest<HTMLElement>("[data-feed-out-rule-row]"), pick = row && q<HTMLSelectElement>("[data-feed-out-rule-rechoose-select]", row); if (!row || !pick) return true;
      if (!pick.value) { (pick.disabled ? use : pick).focus(); page.error(new Error(uiText.text("feed.rule-authoring.choose-rule"))); return true; }
      const check = page.guard(); use.dataset.saving = "true"; use.disabled = true; const release = page.pending(() => { if (use.isConnected) { delete use.dataset.saving; use.disabled = pick.disabled; } });
      try { await page.api("/out-rules/" + encodeURIComponent(use.dataset.feedOutRuleRechooseSave!), "PATCH", { judgment: JSON.parse(pick.value) as ActionReference }); const form = q("[data-feed-out-rule-rechoose-form]", row); if (form) form.hidden = true; host.showToast(uiText.text("feed.rule-authoring.rule-rechosen")); host.invalidate?.(); await reread(check, use); }
      catch (error) { page.failed(check, error, () => page.error(error)); } finally { if (page.holds(check)) release(); }
      return true;
    }
    const manage = target.closest<HTMLButtonElement>("[data-feed-out-rule-toggle],[data-feed-out-rule-delete],[data-feed-out-rules-evaluate]");
    if (manage) {
      const check = page.guard(); manage.disabled = true;
      const release = page.pending(() => { if (manage.isConnected) manage.disabled = false; });
      const sourceId = manage.dataset.feedOutRulesEvaluate;
      try {
        if (sourceId) {
          // R8 batch size per cursor page; loops until every item in the source is evaluated (3C #31). The pages are read as steps of
          // this write, so opening something else does not stop it halfway.
          let evaluatedAny = false;
          await collectPages<{ item_id: string }>(
            async cursor => {
              const query = new URLSearchParams({ filter: JSON.stringify({ source_id: sourceId }), page_size: "50", ...(cursor ? { cursor } : {}) });
              const snapshot = await page.send<{ feed_items: Array<{ item_id: string }>; next_cursor?: string | null }>("/snapshot?" + query);
              return { items: snapshot.feed_items, next_cursor: snapshot.next_cursor ?? null };
            },
            {
              onPage: async snapshot => {
                if (snapshot.items.length) {
                  evaluatedAny = true;
                  await page.api("/out-rules/evaluate", "POST", { item_ids: snapshot.items.map(item => item.item_id) });
                }
              },
              onRepeatCursor: () => false,
            },
          );
          if (!evaluatedAny) throw new Error(uiText.text("feed.rule-authoring.collect-source-content-first"));
        } else await page.api("/out-rules/" + encodeURIComponent(manage.dataset.feedOutRuleToggle || manage.dataset.feedOutRuleDelete!), manage.dataset.feedOutRuleDelete ? "DELETE" : "PATCH", manage.dataset.feedOutRuleDelete ? undefined : { enabled: manage.dataset.enabled !== "true" });
        if (sourceId) host.showToast(uiText.text("feed.rule-authoring.existing-messages-processed"));
        host.invalidate?.(); await reread(check, manage);
      } catch (error) { page.failed(check, error, () => page.error(error)); }
      finally { if (page.holds(check)) release(); }
      return true;
    }
    const button = target.closest<HTMLButtonElement>("[data-feed-rule-preview-run],[data-feed-out-rule-create]"); if (!button) return false;
    const section = button.closest<HTMLElement>("[data-feed-out-rules]"), composer = section && q("[data-feed-rule-composer]", section); if (!section || !composer || composer.inert) return true;
    const check = page.guard(), preview = button.hasAttribute("data-feed-rule-preview-run");
    const source = key(section);
    if (!preview) {
      if (submitting.has(source)) return true;
      submitting.add(source);
    }
    composer.inert = true; composer.setAttribute("aria-busy", "true"); const release = page.pending(() => { if (composer.isConnected) { composer.inert = false; composer.removeAttribute("aria-busy"); } });
    const saved = remember(section), judgment = saved.judgment;
    // An update or enable may take effect even if its reply never arrives. Keep the fields,
    // but let only this press use the judgment until a preview confirms its instructions.
    const detach = () => { if (saved.judgment) { delete saved.judgment; persist(section, saved); } };
    if (preview) clearPreview(composer);
    // Rebuild a deleted or superseded preview once, before any model call or Feed write.
    const prepare = async (rule: RuleInput, candidate = judgment) => {
      try {
        const fn = await ensureDraft(candidate, rule, preview ? check : undefined);
        // A lookup or update reply can arrive after a later edit. Trials already check before
        // asking the model. Verify the confirmed preview again before binding its reference.
        if (preview || (await currentRule(fn.id)).updated_at === fn.updated_at) return fn;
      } catch (error) {
        if (codeOf(error) !== "functions.not_found" && codeOf(error) !== "functions.version_conflict") throw error;
      }
      if (preview) check();
      const fresh = await ensureDraft(undefined, rule);
      if (!preview && (await currentRule(fresh.id)).updated_at !== fresh.updated_at) throw new Error(uiText.text("common.error.conflict"));
      return fresh;
    };
    try {
      const rule = read(section);
      if (preview) {
        // A preview is only looked at: leaving ends it, before the next model call.
        const result = await page.api<Preview>("/out-rules/preview", "POST", { source_id: section.dataset.feedOutRules, contains: rule.contains }); check();
        if (!result.samples.length) throw new Error(uiText.text("feed.rule-authoring.no-messages-preview-yet-pull-source-then-try"));
        if (rule.mode === "natural") {
          await requireAuthoring("preview"); check();
          detach();
          const { id, updated_at } = await prepare(rule); check();
          saved.judgment = { id, updated_at }; persist(section, saved);
        }
        const output = q("[data-feed-rule-preview]", composer), rows: Array<{ title: string; matched: boolean; review: boolean }> = [];
        for (const sample of result.samples) {
          check();
          let matched = sample.matched, review = false;
          if (rule.mode === "natural") {
            const { id, updated_at } = saved.judgment!;
            const current = (await action<{ function: JudgmentRuleRecord }>("preview", { id, input: sample.input, expected_updated_at: updated_at })).function;
            if (current.updated_at !== updated_at) throw new Error(uiText.text("common.error.conflict"));
            review = current.last_preview?.outcome !== "ok";
            matched = !review && current.last_preview?.holds === true;
          } else if (rule.mode === "existing") { const evaluated = await page.api<{ status: string; suggested_behavior_ids: string[] }>("/out-rules/preview-judgment", "POST", { judgment: rule.judgment, item_id: sample.item_id }); review = evaluated.status !== "ok"; matched = !review && evaluated.suggested_behavior_ids.includes(INBOX_ADMIT_OPTION_ID); }
          rows.push({ title: sample.title, matched, review });
        }
        check();
        if (output) { output.replaceChildren(); const heading = document.createElement("strong"); heading.textContent = uiText.text("feed.rule-authoring.preview-latest-count-count", { count: rows.length }); output.append(heading); rows.forEach(row => { const line = document.createElement("div"), title = document.createElement("span"), outcome = document.createElement("span"); line.className = "feed-rule-preview-row"; title.textContent = row.title; outcome.className = "feed-rule-preview-outcome"; outcome.textContent = uiText.text(row.review ? "feed.rule-authoring.ready-review" : row.matched ? "feed.rule-authoring.matches" : "feed.rule-authoring.does-not-match"); outcome.dataset.match = String(row.matched); line.append(title, outcome); output.append(line); }); output.hidden = false; }
        status(composer, uiText.text(rule.mode === "natural" || rule.mode === "existing" ? "feed.rule-authoring.judgment-preview-complete-model-calls-may-incur-cost" : "feed.rule-authoring.keyword-preview-complete-no-model-call-messages-inbox"));
      } else {
        // Natural mode writes the rule, so it saves only while the installation may manage rules, even when nothing in it changed.
        if (rule.mode === "natural" || rule.judgment) detach();
        const source_id = section.dataset.feedOutRules!, input = JSON.stringify(rule);
        if (saved.enabling?.input !== input) saved.enabling = { input, request_id: crypto.randomUUID() };
        const attempt = saved.enabling;
        const retry = attempt.authored;
        if (!retry || !await enabled(source_id, retry, rule)) {
          if (rule.mode === "natural") {
            await requireAuthoring("update");
            const { id, updated_at, function_key } = await prepare(rule, retry);
            rule.judgment = { capability_id: "functions.rule." + function_key, provider_id: "system.functions" };
            attempt.authored = { id, updated_at, judgment: rule.judgment };
          }
          persist(section, saved);
          await page.api("/out-rules", "POST", { request_id: attempt.request_id, name: rule.name || uiText.text("feed.rule-authoring.source-capture-rule"), contains: rule.contains, source_id, admission: rule.admission, judgment: rule.judgment });
        }
        if (drafts.get(key(section)) === saved) {
          drafts.delete(key(section));
          writeStoredText(key(section), null, "session");
          composer.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input,textarea,[data-feed-out-rule-function-key]").forEach(field => field.value = "");
          delete composer.dataset.hydrated;
          clearPreview(composer);
          status(composer, "");
        }
        host.showToast(uiText.text("feed.rule-authoring.rule-enabled-new-updated-messages"));
        host.invalidate?.(); await reread(check, composer);
      }
    } catch (error) {
      // A preview belongs to its composer. A save is reported wherever the person is now. Either keeps the draft.
      if (!preview) page.failed(check, error, () => status(composer, error));
      else if (page.holds(check)) status(composer, error);
    } finally {
      if (!preview) submitting.delete(source);
      if (page.holds(check)) release();
    }
    return true;
  };
  return { click, hydrate };
}
