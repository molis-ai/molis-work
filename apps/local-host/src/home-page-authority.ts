import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError,
  parseExactActionReferences,
  type ActionCallContext,
  type ActionClient,
  type ExactActionReference,
  type HomePageSubject,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { homeErrors, type HomePageVersion } from "@molis-ai/molis-work-contracts/services/home";
import { surfaceCompositionActions, SURFACES_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isPresentationOverviewReader, isPresentationValuesReader } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { actionKey } from "@molis-ai/molis-work-service-home";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import { approvedHomePageActions, issueHomePageCaller } from "./plugin-callers.js";
import { activeLocale } from "./web-locale.js";
import { capturePageTransport, pageSessionForbidden, WEB_PAGE_SESSION_HEADER, webPageToken, webSurfaceSession } from "./web-sessions.js";

const HOME_PAGE_SESSION_LIMIT = 128;

export const HOME_PAGE_SESSION_HEADER = "x-molis-home-page";

interface HomePageSession {
  readonly id: string;
  readonly subject: HomePageSubject;
  readonly actor_id: string;
  readonly declared: ReadonlySet<string>;
  readonly approved: ReadonlySet<string>;
  readonly requests: Set<AbortController>;
  readonly owner: PageOwner;
  readonly withdraw: () => void;
  revoked: boolean;
}

interface BoundHomePageRequest {
  readonly session: HomePageSession;
  readonly controller: AbortController;
  readonly check: () => void;
}

const boundRequests = new WeakMap<IncomingMessage, BoundHomePageRequest>();

const sessionInvalid = (message = "生成首页会话已失效或无权访问") => homeErrors.session_invalid(message);

export interface PageOwner {
  assertCurrent(reader?: IncomingMessage): void;
  assertCaller(): void;
  detach(): void;
}

/** A WebSession or control-credential scope gets its own slots. Direct Host calls share the registry's in-process slots. */
export class PageOwnerSlots {
  private readonly byCaller = new WeakMap<object, Set<PageOwner>>();
  constructor(private readonly limit: number) {}

  capture(onEnd: () => void, preview?: { signal?: AbortSignal }): PageOwner | undefined {
    const transport = capturePageTransport();
    const caller = transport?.signal ?? this;
    const slots = this.byCaller.get(caller) ?? new Set<PageOwner>();
    if (slots.size >= this.limit) return undefined;
    // A preview's own cancellation can release its slot within the issuing caller's allowance.
    const signal = transport && preview?.signal ? AbortSignal.any([transport.signal, preview.signal]) : transport?.signal ?? preview?.signal;
    if ((preview && !signal) || signal?.aborted) throw pageSessionForbidden();
    const owner: PageOwner = {
      assertCurrent(reader) {
        if (signal?.aborted) throw pageSessionForbidden();
        if (transport) transport.assertCurrent(reader);
        else if (reader && (webPageToken(reader) || reader.headers[WEB_PAGE_SESSION_HEADER] !== undefined)) throw pageSessionForbidden();
      },
      assertCaller() {
        if (signal?.aborted) throw pageSessionForbidden();
        if (transport) transport.assertCaller();
        else if (webSurfaceSession()) throw pageSessionForbidden();
      },
      detach() { signal?.removeEventListener("abort", onEnd); slots.delete(owner); },
    };
    slots.add(owner);
    this.byCaller.set(caller, slots);
    signal?.addEventListener("abort", onEnd, { once: true });
    return owner;
  }
}

/**
 * Manages Host-issued opaque `page_session_id` records for live adopted generated home pages (`home-page`) and read-only
 * draft previews (`home-page-preview`). Every action call resolves its subject exclusively from this registry — never from
 * request body fields (S-home-page-authority). Switching, restoring, selecting basic, closing, or deleting the project revokes
 * active sessions immediately and aborts every in-flight call so `beforeEffect()` rejects before writing (S-home-page-approval).
 * C-09: live and preview calls also recheck the WebSession that issued the page before dispatch and at the effect.
 */
export class HomePageSessionRegistry {
  private readonly sessions = new Map<string, HomePageSession>();
  private readonly slots = new PageOwnerSlots(HOME_PAGE_SESSION_LIMIT);

  private openSession(
    kind: HomePageSubject["kind"],
    projectId: string,
    actorId: string,
    version: HomePageVersion,
    approvedActions: readonly ExactActionReference[],
    lifetime?: AbortSignal,
  ): { page_session_id: string; subject: HomePageSubject } {
    const id = randomUUID();
    const subject: HomePageSubject = Object.freeze({
      kind,
      project_id: projectId,
      page_id: version.page_id,
      version: version.version,
    });
    const declared = new Set(version.actions.map(actionKey)), approved = new Set(approvedActions.map(actionKey));
    const owner = this.slots.capture(() => this.close(id, pageSessionForbidden), kind === "home-page-preview" ? { signal: lifetime } : undefined);
    if (!owner) throw new ActionError("actions.unavailable", "打开的生成首页会话过多，请关闭不用的标签页");
    const record: HomePageSession & { withdraw: () => void } = {
      id,
      subject,
      actor_id: actorId,
      declared,
      approved,
      requests: new Set(),
      owner,
      withdraw: () => {},
      revoked: false,
    };
    this.sessions.set(id, record);
    record.withdraw = issueHomePageCaller(subject, LOCAL_OWNER_PERMISSIONS, () => {
      if (record.revoked || this.sessions.get(record.id) !== record) {
        throw sessionInvalid("生成首页会话已失效");
      }
      record.owner.assertCurrent();
    }, approvedActions.filter(ref => record.declared.has(actionKey(ref))));
    return { page_session_id: id, subject };
  }

  openLive(
    projectId: string,
    actorId: string,
    version: HomePageVersion,
    approvedActions: readonly ExactActionReference[],
  ): { page_session_id: string; subject: HomePageSubject } {
    return this.openSession("home-page", projectId, actorId, version, approvedActions);
  }

  openPreview(
    projectId: string,
    actorId: string,
    version: HomePageVersion,
    lifetime?: AbortSignal,
  ): { page_session_id: string; subject: HomePageSubject } {
    return this.openSession("home-page-preview", projectId, actorId, version, [], lifetime);
  }

  close(id: string, reason: () => ActionError = () => sessionInvalid("生成首页会话已关闭")): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.revoked = true;
    session.owner.detach();
    session.withdraw();
    this.sessions.delete(id);
    for (const controller of [...session.requests]) {
      controller.abort(reason());
    }
    session.requests.clear();
  }

  /** Closes a session only when it belongs to `projectId` (prevents cross-project session teardown). */
  closeForProject(projectId: string, id: string): void {
    const session = this.sessions.get(id);
    if (!session || session.subject.project_id !== projectId) return;
    session.owner.assertCaller();
    this.close(id);
  }

  /** Revokes every live adopted `home-page` session in `projectId` (called immediately on adopt / restore / select basic). */
  revokeLiveProject(projectId: string): void {
    for (const [id, session] of [...this.sessions]) {
      if (session.subject.project_id === projectId && session.subject.kind === "home-page") {
        this.close(id, () => sessionInvalid("项目首页已切换或撤下，旧页面会话已作废"));
      }
    }
  }

  /** Revokes all live and preview sessions belonging to `projectId` (called on project deletion / close). */
  clearProject(projectId: string): void {
    for (const [id, session] of [...this.sessions]) {
      if (session.subject.project_id === projectId) {
        this.close(id, () => sessionInvalid("项目已关闭或删除，首页会话已作废"));
      }
    }
  }

  /**
   * Transport-level binding for `x-molis-home-page`: ONLY `/projects/<project>/api/home-pages/actions` (POST) is permitted.
   * Any other route carrying `x-molis-home-page` (including `files/read`, `adopt`, `restore`, plugin routes) is refused immediately.
   */
  bind(request: IncomingMessage, url: URL, response?: ServerResponse): (() => void) | undefined {
    const raw = request.headers[HOME_PAGE_SESSION_HEADER];
    if (raw === undefined) return undefined;
    const id = typeof raw === "string" ? raw : undefined;
    const session = id ? this.sessions.get(id) : undefined;
    if (!session || session.revoked) throw pageSessionForbidden();
    const expectedPath = `/projects/${encodeURIComponent(session.subject.project_id)}/api/home-pages/actions`;
    if (request.method !== "POST" || url.pathname !== expectedPath) {
      throw sessionInvalid("生成首页只能经页面动作网关调用本项目已获准的动作");
    }
    const controller = new AbortController();
    const check = () => {
      controller.signal.throwIfAborted();
      if (session.revoked || this.sessions.get(session.id) !== session) {
        throw sessionInvalid("生成首页会话已失效");
      }
      session.owner.assertCurrent(request);
    };
    check();
    session.requests.add(controller);
    boundRequests.set(request, { session, controller, check });
    const release = () => {
      controller.abort(new ActionError("actions.cancelled", "生成首页请求已结束"));
      session.requests.delete(controller);
      boundRequests.delete(request);
    };
    response?.once("finish", release);
    response?.once("close", release);
    return release;
  }

  /**
   * Invokes one action on behalf of a bound home-page session (either via HTTP transport binding or directly in service tests
   * using `page_session_id`). Body fields cannot override subject, project, page, or version (S-home-page-authority).
   */
  async invokeBySessionId(options: {
    pageSessionId: string;
    projectId: string;
    body: unknown;
    client: ActionClient;
    permissions: readonly string[];
    signal?: AbortSignal;
  }): Promise<unknown> {
    const session = this.sessions.get(options.pageSessionId);
    if (!session || session.revoked) throw pageSessionForbidden();
    if (session.subject.project_id !== options.projectId) {
      throw sessionInvalid("生成首页会话不属于当前项目");
    }
    const controller = new AbortController();
    const abortFromCaller = () => controller.abort(options.signal?.reason ?? new ActionError("actions.cancelled", "请求已取消"));
    if (options.signal) {
      if (options.signal.aborted) abortFromCaller();
      else options.signal.addEventListener("abort", abortFromCaller, { once: true });
    }
    const check = () => {
      controller.signal.throwIfAborted();
      if (session.revoked || this.sessions.get(session.id) !== session) {
        throw sessionInvalid("生成首页会话已失效");
      }
      session.owner.assertCurrent();
    };
    session.requests.add(controller);
    try {
      return await this.executeBound(session, controller, check, options.body, options.client, options.permissions);
    } finally {
      options.signal?.removeEventListener("abort", abortFromCaller);
      session.requests.delete(controller);
    }
  }

  async invokeBoundRequest(
    request: IncomingMessage,
    projectId: string,
    body: unknown,
    client: ActionClient,
    permissions: readonly string[],
  ): Promise<unknown> {
    const bound = boundRequests.get(request);
    if (!bound) throw sessionInvalid("缺少有效的生成首页会话");
    if (bound.session.subject.project_id !== projectId) {
      throw sessionInvalid("生成首页会话不属于当前项目");
    }
    return this.executeBound(bound.session, bound.controller, bound.check, body, client, permissions);
  }

  private async executeBound(
    session: HomePageSession,
    controller: AbortController,
    check: () => void,
    body: unknown,
    client: ActionClient,
    permissions: readonly string[],
  ): Promise<unknown> {
    check();
    if (!isRecord(body)) throw new ActionError("actions.input_invalid", "页面动作请求必须是对象");
    const availability = body.mode === "availability";
    const allowedKeys = availability ? ["mode", "reference"] : ["reference", "input"];
    // Reject any attempt to pass subject / project_id / page_id / version / actor_id in the request body.
    if (Object.keys(body).some(key => !allowedKeys.includes(key))) {
      throw new ActionError("actions.input_invalid", "页面动作请求包含未允许的字段");
    }
    const rawRef = body.reference;
    if (!isRecord(rawRef) || typeof rawRef.capability_id !== "string" || typeof rawRef.version !== "number" || typeof rawRef.provider_id !== "string") {
      throw new ActionError("actions.input_invalid", "页面动作必须给出确切的 capability_id、version 和 provider_id");
    }
    const ref: ExactActionReference = {
      capability_id: rawRef.capability_id,
      version: rawRef.version,
      provider_id: rawRef.provider_id,
    };
    try {
      parseExactActionReferences([ref]);
    } catch (error) {
      throw new ActionError("actions.input_invalid", error instanceof Error ? error.message : "页面动作引用无效");
    }

    const key = actionKey(ref);
    if (!session.declared.has(key)) {
      throw new ActionError("actions.forbidden", "这一版生成首页没有声明这项动作");
    }
    const isPreview = session.subject.kind === "home-page-preview";
    if (!isPreview && !session.approved.has(key)) {
      throw new ActionError("actions.forbidden", "这项动作未获得本人在当前页面版本上的批准");
    }

    const compose = surfaceCompositionActions.compose;
    const composingHome = !isPreview && ref.provider_id === SURFACES_PROVIDER_ID && ref.capability_id === compose.capability_id
      && ref.version === compose.version && isRecord(body.input) && isRecord(body.input.slot) && body.input.slot.kind === "home";
    const caller: ActionCallContext = {
      actor_id: session.actor_id,
      project_id: session.subject.project_id,
      audience: "plugin",
      // A generated home page is no installation and not the person's own hand (every action needs the person's approval on this page
      // version, above): it calls as the Host serving it (113 W1-e). P3 decides whether pages get a principal of their own.
      principal: { kind: "system" },
      home_page: session.subject,
      ...(isPreview || composingHome ? { query_only: true as const, read_only_effects: true as const } : {}),
      permissions: [...permissions],
      allowed_actions: composingHome ? approvedHomePageActions(session.subject) : [ref],
      signal: controller.signal,
      locale: activeLocale() ?? undefined,
      validate_authority: async () => { check(); },
      assert_authority_current: () => { check(); },
    };

    const views = await client.discover(caller);
    check();
    const view = views.find(
      candidate =>
        candidate.capability_id === ref.capability_id &&
        candidate.version === ref.version &&
        candidate.provider.provider_id === ref.provider_id,
    );
    if (!view || !view.action.audiences.includes("plugin")) {
      throw new ActionError("actions.forbidden", "这项动作未对页面开放或当前不可调用");
    }
    if (isPreview && view.operation !== "query") {
      throw new ActionError("actions.forbidden", "试用预览中只允许只读查询动作，不能执行修改操作");
    }
    if (availability) {
      return view.availability;
    }
    if (!view.availability.available) {
      throw new ActionError(view.availability.code ?? "actions.unavailable", view.availability.reason ?? "这项动作当前不可用", {
        kind: view.availability.kind,
      });
    }
    // Retained reads inherit the authority of this invocation, including its original version and revocation guard.
    const cardReaders = composingHome ? views.filter(candidate => candidate.action.scope === "project" && candidate.action.audiences.includes("plugin")
      && (isPresentationValuesReader(candidate) || isPresentationOverviewReader(candidate)))
      .map(candidate => ({ capability_id: candidate.capability_id, version: candidate.version, provider_id: candidate.provider.provider_id })) : [];
    const result = await client.invoke(composingHome ? { ...caller, allowed_actions: [ref, ...cardReaders] } : caller, ref, body.input);
    check();
    return result;
  }
}

export function homePageRequestBound(request: IncomingMessage): boolean {
  return boundRequests.has(request) || request.headers[HOME_PAGE_SESSION_HEADER] !== undefined;
}
