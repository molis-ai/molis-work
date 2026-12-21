import type { Readable } from "node:stream";
import { ActionError, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { secretDecision } from "./context-onboarding-action-schema.js";
import { presentContextJourney, withContextJourneys } from "./context-onboarding-store.js";
import { verifySessionReview } from "./context-onboarding-read.js";
import { adoptContextJourney, decideContextSecret, reopenContextJourney, selectAuthorizedContextSources, stageContextFile, startContextJourney, updateContextDraft,
  type ContextOnboardingPorts } from "./context-onboarding-service.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

/** What the onboarding page's route hands its actions for one request: the Home, the journey's ports and, for a file, the request body itself. */
export interface ContextOnboardingEntry {
  readonly home: string;
  readonly ports: ContextOnboardingPorts;
  /** One chosen file streams from the request into staging as before (no size limit, user 2026-10-22); never an action input. */
  readonly body?: Readable;
}

export const contextOnboardingDoor = webEntryDoor<ContextOnboardingEntry>("onboarding:context");

const journey = { type: "string", minLength: 1, maxLength: 200, pattern: "^[a-z0-9-]+$" } as const;
// A body's fields and the messages about them stay the journey's own checks (selectContextSources, updateContextDraft, adoptContextJourney).
const body = { type: "object", additionalProperties: true } as const;
const scope = "home", door = contextOnboardingDoor;

/** The call a handler runs for is still the one it began with; asked after a wait, right before a write. */
const assertCurrent = (caller: ActionExecutionContext) => {
  if (caller.signal?.aborted) throw new ActionError("actions.cancelled", "Onboarding request cancelled", { text_key: "common.error.cancelled" });
  requireSynchronous(caller.assert_authority_current?.());
};

export const contextOnboardingActions = {
  create: door.define({ capability_id: "onboarding.context.create", scope, effect: "local_write",
    title: "开始一轮整理", description: "首次引导：建一轮整理旅程，之后选来源；带上已有项目时，这一轮给那个项目补材料（如外部会话）。",
    input_schema: { type: "object", properties: { id: { type: "string", maxLength: 200 }, project_id: { type: "string", minLength: 1, maxLength: 200 } } } },
  async (entry, input, caller) => {
    // The project is one the person has: read from the catalog, never made here (batch 35 item 1).
    if (input.project_id) await entry.ports.withCatalog({ homeDirectory: entry.home }, catalog => catalog.getProject(input.project_id!));
    assertCurrent(caller);
    return presentContextJourney(withContextJourneys(entry.home, store => store.create(input.id ?? "", input.project_id)));
  }),
  stageFile: door.define({ capability_id: "onboarding.context.stage_file", scope, effect: "local_write",
    title: "暂存一份原文件", description: "首次引导：把本人选的一份文件按内容摘要存进这一轮的暂存，供选择引用。",
    input_schema: { type: "object", properties: { journey, path: { type: ["string", "null"], maxLength: 4096 } }, required: ["journey", "path"] } },
  async (entry, input, caller) => {
    if (!entry.body) throw new ActionError("actions.input_invalid", "Upload request contains no file", { text_key: "workbench.context-onboarding.error.choose-files" });
    return stageContextFile(entry.home, input.journey, input.path, entry.body, () => assertCurrent(caller));
  }),
  select: door.define({ capability_id: "onboarding.context.select", scope, effect: "local_write",
    title: "保存整理来源", description: "首次引导：保存这一轮的来源范围与预览。",
    input_schema: { type: "object", properties: { journey, body }, required: ["journey", "body"] } },
  (entry, input, caller) => selectAuthorizedContextSources(entry.home, input.journey, { ...input.body }, entry.ports, caller.signal, () => assertCurrent(caller))),
  start: door.define({ capability_id: "onboarding.context.start", scope, effect: "local_write", metered: true,
    title: "开始整理", description: "首次引导：进入读取阶段并在后台整理这一轮的来源。",
    input_schema: { type: "object", properties: { journey }, required: ["journey"] } },
  // The round the start wrote, as it was then: the background job goes on with the same object (and may fail it at once), while the
  // answer is read only after the action returns.
  (entry, input) => structuredClone(startContextJourney(entry.home, input.journey, entry.ports))),
  reopen: door.define({ capability_id: "onboarding.context.reopen", scope, effect: "local_write",
    title: "回到选择来源", description: "首次引导：这一轮回到选择阶段。",
    input_schema: { type: "object", properties: { journey }, required: ["journey"] } },
  (entry, input) => reopenContextJourney(entry.home, input.journey)),
  draft: door.define({ capability_id: "onboarding.context.draft", scope, effect: "local_write",
    title: "保存整理草稿", description: "首次引导：保存本人改过的摘要标题与正文。", draft: true,
    input_schema: { type: "object", properties: { journey, body }, required: ["journey", "body"] } },
  async (entry, input, caller) => {
    const round = withContextJourneys(entry.home, store => store.get(input.journey));
    if (round.session_keys) {
      await verifySessionReview(entry.home, round, entry.ports, caller.signal, () => assertCurrent(caller));
      assertCurrent(caller);
      if (withContextJourneys(entry.home, store => store.get(input.journey)).epoch !== round.epoch) {
        throw new ActionError("actions.conflict", "Session review superseded", { text_key: "workbench.sessions.organize-changed" });
      }
    }
    return updateContextDraft(entry.home, input.journey, { ...input.body });
  }),
  adopt: door.define({ capability_id: "onboarding.context.adopt", scope, effect: "local_write",
    title: "采用整理结果", description: "首次引导：固定确认的内容，建项目，把材料和摘要交给保存文档的插件、选中的草稿交给起草它们的插件，并存进成果库。",
    input_schema: { type: "object", properties: { journey, body }, required: ["journey", "body"] } },
  (entry, input) => adoptContextJourney(entry.home, input.journey, { ...input.body }, entry.ports)),
  secret: door.define({ capability_id: "onboarding.context.secret", scope, effect: "local_write",
    title: "决定疑似密钥材料的发送方式", description: "首次引导：对默认拦截的疑似密钥材料选择只发变量名、原样发送或不发。",
    input_schema: { type: "object", properties: { journey, body: secretDecision }, required: ["journey", "body"] } },
  async (entry, input, caller) => structuredClone(await decideContextSecret(entry.home, input.journey, input.body, entry.ports, {
    signal: caller.signal,
    beforeEffect: () => caller.beforeEffect(),
    assertCurrent: () => assertCurrent(caller),
  }))),
};

export const contextOnboardingProvider = () => webEntryProvider("system.onboarding", "首次引导", Object.values(contextOnboardingActions), { owner: "workbench", key: "workbench.provider.onboarding" });
