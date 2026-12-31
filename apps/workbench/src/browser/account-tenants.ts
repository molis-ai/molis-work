import { collectPages } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AccountView, AuditEvent, Invitation, LoginMethodsView, Membership, OwnershipTransfer, PlatformTenantView, TenantCreationPolicyView, TenantView, UserView } from "@molis-ai/molis-work-contracts/services/account";
import { mark } from "./account-login-view.js";
import { pageConfirm } from "./page-dialog.js";

const uiText = globalThis.t;
function setMessage(message: HTMLElement, text = "", error = false) {
  message.textContent = text;
  message.toggleAttribute("data-error", error);
  if (error && text) message.prepend(mark("circle-alert"));
}
export interface AccountReply { handle: string; nextStep: string; challengeHandle: string; retryAfterSeconds: number; status?: string; browserStartUrl?: string; operationReady?: boolean }
export type AccountUi = readonly [
  HTMLFormElement,
  HTMLDialogElement,
  HTMLElement,
  <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string) => HTMLElementTagNameMap[K],
  (label: string, name: string, type: string, autocomplete: string) => HTMLInputElement,
  (text: string, action: () => void | Promise<void>, parent?: HTMLElement) => HTMLButtonElement,
  <T = AccountReply>(path: string, body?: unknown, headers?: Record<string, string>, method?: "PATCH") => Promise<T>,
  (run: () => Promise<void>) => Promise<void>,
];

/** The same keyboard and visual order for account and tenant forms. */
function accountActions(
  ui: AccountUi,
  label: string,
  cancel: () => void | Promise<void>,
  danger?: boolean,
  run?: () => void | Promise<void>,
) {
  const [form, , , node, , button] = ui;
  const row = node("footer", "", "mw-form__footer");
  button("common.control.cancel", cancel, row);
  const action = button(label, run ?? (() => {}), row);
  action.type = run ? "button" : "submit";
  action.className = danger ? "mw-btn mw-btn--danger" : "mw-btn mw-btn--primary";
  form.append(row);
  return action;
}

/** Same verification form for current and new identities; no central proof reaches the browser. */
function verifyAccountMethod(ui: AccountUi, transaction: AccountReply, method: string, onComplete: () => void, onCancel: () => void) {
  const [form, dialog, message, node, field, button, request, perform] = ui;
  let active = true, challenge = "", retryAt = 0, timer: ReturnType<typeof setInterval> | undefined, pollTimer: ReturnType<typeof setTimeout> | undefined, completeTimer: ReturnType<typeof setTimeout> | undefined, popup: Window | null = null;
  const current = () => active && dialog.open;
  const step = (body: unknown) => request("/auth/transactions/" + transaction.handle + "/submit", body);
  const dispose = () => { active = false; clearInterval(timer); clearTimeout(pollTimer); clearTimeout(completeTimer); popup?.close(); form.onsubmit = null; };
  const done = () => { if (current()) completeTimer = setTimeout(() => { if (current()) onComplete(); }, 0); };
  async function advance(result: AccountReply) {
    if (!current()) return; form.reset();
    if (result.challengeHandle) { challenge = result.challengeHandle; retryAt = Date.now() + result.retryAfterSeconds * 1000; draw(); return; }
    if (result.nextStep === "COMPLETE") { const completed = await step({ step: "COMPLETE" }); if (!completed.operationReady) throw Object.assign(new Error("Verification missing"), { text_key: "workbench.account.error.restart-verification" }); done(); }
  }
  function draw() {
    clearInterval(timer); form.replaceChildren(node("h3", uiText.text("workbench.account-verification.verify-sign-method"))); form.onsubmit = e => e.preventDefault();
    if (method === "GOOGLE" || method === "GITHUB") {
      accountActions(ui, "workbench.account.open-authorization", onCancel, false, async () => {
        const external = (globalThis as typeof globalThis & { molisWorkOpenExternalUrl?: (url: string) => Promise<void> }).molisWorkOpenExternalUrl;
        popup = external ? null : window.open("about:blank", "_blank"); if (popup) popup.opener = null;
        if (!external && !popup) { setMessage(message, uiText.text("workbench.account-verification.allow-sign-window-open-try-again"), true); return; }
        await perform(async () => {
          const result = await step({ step: "START_PROVIDER" }); if (!current()) return;
          if (!result.browserStartUrl) throw Object.assign(new Error("Provider missing"), { text_key: "workbench.account.error.provider-url-missing" });
          if (external) await external(result.browserStartUrl); else popup!.location.replace(result.browserStartUrl);
          form.replaceChildren(node("p", uiText.text("workbench.account-verification.complete-authorization-browser-view-updates-automatically"))); button("common.control.cancel", onCancel);
          const poll = async () => { if (!current()) return; try {
            const status = await request("/auth/transactions/" + transaction.handle); if (!current()) return;
            if (status.status === "CONSUMED") { popup?.close(); done(); return; }
            if (["CANCELLED", "EXPIRED"].includes(status.status || "") || popup?.closed) { setMessage(message, uiText.text("workbench.account-verification.verification-incomplete-cancel-start-again"), true); return; }
            pollTimer = setTimeout(() => void poll(), 1000);
          } catch { if (current()) setMessage(message, uiText.text("workbench.account-verification.verification-incomplete-cancel-start-again"), true); } };
          pollTimer = setTimeout(() => void poll(), 750);
        });
      }); return;
    }
    if (challenge) {
      field("workbench.account.six-digit-code", "code", "text", "one-time-code");
      const resend = button("workbench.account.resend", () => perform(async () => { await request("/auth/transactions/" + transaction.handle + "/resend", {}); retryAt = Date.now() + 60000; }));
      const tick = () => { resend.disabled = Date.now() < retryAt || form.hasAttribute("aria-busy"); resend.textContent = uiText.text("workbench.account-verification.resend-code") + (Date.now() < retryAt ? " (" + Math.ceil((retryAt - Date.now()) / 1000) + ")" : ""); };
      timer = setInterval(tick, 1000); tick();
    } else {
      const address = field(method === "PHONE_OTP" ? "workbench.account.mainland-china-mobile" : "workbench.account.email", "address", method === "PHONE_OTP" ? "tel" : "email", method === "PHONE_OTP" ? "tel-national" : "email");
      if (method === "PHONE_OTP") { address.pattern = "1[3-9][0-9]{9}"; }
      if (method === "EMAIL_PASSWORD") { const password = field("workbench.account.current-password", "password", "password", "current-password"); password.minLength = 1; }
    }
    accountActions(ui, challenge ? "workbench.account.verify-continue" : method === "EMAIL_PASSWORD" ? "workbench.account.confirm-identity" : "workbench.account.send-code", onCancel);
    form.onsubmit = e => { e.preventDefault(); const values = new FormData(form); void perform(async () => {
      const body = challenge ? { step: "VERIFY_CHALLENGE", challengeHandle: challenge, credential: String(values.get("code")) } : method === "EMAIL_PASSWORD" ? { step: "PASSWORD_LOGIN", email: String(values.get("address")).trim(), password: String(values.get("password")) } : { step: "REQUEST_CHALLENGE", address: (method === "PHONE_OTP" ? "+86" : "") + String(values.get("address")).trim() };
      await advance(await step(body));
    }); }; form.querySelector("input")?.focus();
  }
  draw(); return dispose;
}

const names = { EMAIL: "workbench.account-management.email", PHONE: "workbench.account-management.phone", GOOGLE: "Google", GITHUB: "GitHub" };
type MethodType = keyof typeof names;
const methodName = (type: MethodType) => type === "EMAIL" || type === "PHONE" ? uiText.text(names[type]) : names[type];
type Mutation = { kind: "bind" | "unlink" | "password"; type?: MethodType; bindingId?: string; label?: string };
const verification = (type: MethodType, current = false) => type === "EMAIL" ? current ? "EMAIL_PASSWORD" : "EMAIL_CODE" : type === "PHONE" ? "PHONE_OTP" : type;

function resetPanel(form: AccountUi[0], node: AccountUi[3], message: AccountUi[2], title: string) {
  form.onsubmit = e => e.preventDefault();
  form.replaceChildren(node("h3", uiText.text(title)));
  setMessage(message);
}

export function openAccountManagement(ui: AccountUi, user: UserView, back: () => Promise<void>) {
  const [form, dialog, message, node, field, button, request, perform] = ui;
  const handles = new Set<string>(); let active = true, disposeVerification: (() => void) | undefined;
  const current = () => active && dialog.open;
  const discard = () => { disposeVerification?.(); disposeVerification = undefined; for (const h of handles) void request("/auth/transactions/" + h + "/cancel", {}).catch(() => { /* Expiry also revokes abandoned proofs. */ }); handles.clear(); };
  const dispose = () => { active = false; discard(); form.onsubmit = null; dialog.removeEventListener("close", dispose); };
  dialog.addEventListener("close", dispose);
  const returnToAccount = async () => { dispose(); await back(); };
  async function keep(tx: AccountReply) { if (!current()) { await request("/auth/transactions/" + tx.handle + "/cancel", {}); return false; } handles.add(tx.handle); return true; }
  async function refresh() { const view = await request<AccountView>("/session"); if (view.state !== "AUTHENTICATED") throw new Error(uiText.text("workbench.account.session-expired-please-sign-again")); user = view.user; }
  function profile() {
    discard(); resetPanel(form, node, message, "workbench.account-management.profile");
    if (user.avatarUrl) { const image = node("img"); image.src = user.avatarUrl; image.width = 72; image.height = 72; image.alt = uiText.text("workbench.account-management.current-avatar"); image.referrerPolicy = "no-referrer"; form.append(image); }
    const name = field("workbench.account.display-name", "name", "text", "name"); name.value = user.displayName;
    const avatar = field("workbench.account.avatar", "avatar", "file", "off"); avatar.accept = "image/png"; avatar.required = false;
    if (user.avatarUrl) button("workbench.account.remove-avatar", () => perform(async () => { await request("/profile", { avatarDataUrl: null, expectedVersion: user.version }, { "Idempotency-Key": crypto.randomUUID() }, "PATCH"); await refresh(); if (current()) { profile(); setMessage(message, uiText.text("workbench.account-management.profile-saved")); } }));
    button("workbench.account.login-security", () => perform(methods));
    accountActions(ui, "workbench.account.save-profile", returnToAccount);
    form.onsubmit = e => { e.preventDefault(); void perform(async () => {
      let data: string | null | undefined; const file = avatar.files?.[0];
      if (file) {
        if (file.type !== "image/png" || file.size > 135 * 1024) { setMessage(message, uiText.text("workbench.account-management.choose-png-image-no-larger-than-135-kb"), true); return; }
        data = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(Object.assign(new Error("Image"), { text_key: "workbench.account-management.choose-png-image-no-larger-than-135-kb" })); reader.onerror = () => reject(Object.assign(new Error("Image"), { text_key: "workbench.account-management.choose-png-image-no-larger-than-135-kb" })); reader.readAsDataURL(file); });
      }
      if (!current()) return;
      await request("/profile", { displayName: name.value.trim(), expectedVersion: user.version, ...(data !== undefined ? { avatarDataUrl: data } : {}) }, { "Idempotency-Key": crypto.randomUUID() }, "PATCH");
      await refresh(); if (current()) { profile(); setMessage(message, uiText.text("workbench.account-management.profile-saved")); }
    }); };
  }
  async function methods() {
    discard(); const listed = await request<LoginMethodsView>("/login-methods"); if (!current()) return; resetPanel(form, node, message, "workbench.account-management.sign-methods-security");
    for (const method of listed.loginMethods) {
      const row = node("div", "", "account-method"); row.append(node("strong", methodName(method.type)), node("p", method.maskedLabel), node("p", uiText.text(method.usableForLogin ? "workbench.account-management.available-sign" : method.verified ? "workbench.account-management.verified-unavailable-sign" : "workbench.account-management.not-verified"), "mw-muted"));
      button("workbench.account.remove-method", () => choose({ kind: "unlink", type: method.type, bindingId: method.bindingId, label: method.maskedLabel }, listed), row); form.append(row);
    }
    const additions = node("div", "", "account-modes"); for (const type of ["EMAIL", "PHONE", "GOOGLE", "GITHUB"] as const) button(({ EMAIL: "workbench.account.link-email", PHONE: "workbench.account.link-phone", GOOGLE: "workbench.account.link-google", GITHUB: "workbench.account.link-github" } as const)[type], () => choose({ kind: "bind", type }, listed), additions); form.append(additions);
    button("workbench.account.set-password", () => choose({ kind: "password" }, listed)); button("workbench.account.profile", profile); button("workbench.account.back-account", returnToAccount);
  }
  function choose(action: Mutation, listed: LoginMethodsView) {
    discard(); resetPanel(form, node, message, "workbench.account-management.verify-current-account");
    const select = node("select", "", "mw-select"); select.setAttribute("aria-label", uiText.text("workbench.account-management.verification-method"));
    for (const method of new Set(listed.loginMethods.filter(m => m.usableForLogin).map(m => verification(m.type, true)))) {
      const option = node("option", method === "EMAIL_PASSWORD" ? uiText.text("workbench.account-management.email-password") : method === "PHONE_OTP" ? uiText.text("workbench.account-management.phone-code") : method === "EMAIL_CODE" ? uiText.text("workbench.account-management.email") : methodName(method));
      option.value = method; select.append(option);
    }
    form.append(select);
    const start = accountActions(ui, "workbench.account.start-verification", () => perform(methods), false, () => perform(async () => {
      const operation = { bind: "BIND_METHOD", unlink: "UNLINK_METHOD", password: "CHANGE_PASSWORD" }[action.kind];
      const target = action.kind === "bind" ? { method: action.type } : action.kind === "password" ? { kind: "PASSWORD" } : { bindingId: action.bindingId };
      const tx = await request("/reauthentications", { method: select.value, operation, target }); if (!await keep(tx)) return;
      disposeVerification = verifyAccountMethod(ui, tx, select.value, () => void verified(tx.handle, action, listed), () => void perform(methods));
    }));
    start.disabled = !select.options.length;
  }
  // A new verification binds to the exact reauthentication handle and original method revision.
  async function verified(reauth: string, action: Mutation, listed: LoginMethodsView) {
    disposeVerification?.(); disposeVerification = undefined;
    if (!current()) return;
    if (action.kind === "password" || action.kind === "unlink") { confirm(action, listed, reauth); return; }
    await perform(async () => {
      const method = verification(action.type!), tx = await request("/auth/transactions", { purpose: "BIND", method, reauthHandle: reauth, ...(action.bindingId ? { bindingId: action.bindingId } : {}) });
      if (await keep(tx)) disposeVerification = verifyAccountMethod(ui, tx, method, () => { disposeVerification?.(); disposeVerification = undefined; if (current()) confirm(action, listed, reauth, tx.handle); }, () => void perform(methods));
    });
  }
  function confirm(action: Mutation, listed: LoginMethodsView, reauthHandle: string, identityHandle?: string) {
    resetPanel(form, node, message, action.kind === "password" ? "workbench.account-management.set-change-password" : "workbench.account-management.confirm-sign-method-update"); const key = crypto.randomUUID();
    if (action.kind === "password") { const password = field("workbench.account.new-password", "password", "password", "new-password"); password.minLength = 12; const again = field("workbench.account.confirm-password", "confirm", "password", "new-password"); again.minLength = 12; form.append(node("p", uiText.text("workbench.account-management.keeps-login-signs-out-all-other-products-devices"), "mw-muted")); }
    else form.append(node("p", action.kind === "unlink" ? uiText.text("workbench.account-management.confirm-unbind-named", { name: action.label ?? "" }) : uiText.text("workbench.account-management.verification-complete-confirm-sign-method-update")));
    accountActions(ui, action.kind === "unlink" ? "workbench.account.remove-method" : "workbench.account.confirm-save", () => perform(methods), action.kind === "unlink");
    form.onsubmit = e => { e.preventDefault(); const values = new FormData(form); void perform(async () => {
      if (action.kind === "password" && values.get("password") !== values.get("confirm")) { setMessage(message, uiText.text("workbench.account-management.passwords-do-not-match"), true); return; }
      const path = action.kind === "password" ? "/password/change" : action.kind === "bind" ? "/login-methods/bind" : "/login-methods/" + encodeURIComponent(action.bindingId!) + "/" + action.kind;
      await request(path, { reauthHandle, expectedVersion: listed.version, ...(identityHandle ? { identityHandle } : {}), ...(action.kind === "password" ? { newPassword: String(values.get("password")) } : {}) }, { "Idempotency-Key": key });
      if (current()) { form.reset(); await methods(); setMessage(message, uiText.text("workbench.account-management.account-settings-saved")); }
    }); };
  }
  profile(); return dispose;
}

const tenantRoleLabels = { OWNER: "workbench.account.owner", ADMIN: "workbench.account.admin", MEMBER: "workbench.account.member" };
const tenantRoleLabel = (role: keyof typeof tenantRoleLabels) => uiText.text(tenantRoleLabels[role]);
const tenantPath = (id: string) => "/tenants/" + encodeURIComponent(id);

function createTenantPanel(ui: AccountUi, load: () => Promise<void>) {
  const [form, dialog, message, node, , , request, perform] = ui;
  let generation = 0, active = true;
  const begin = (title: string) => { const own = ++generation; resetPanel(form, node, message, title); return () => active && own === generation && dialog.open; };
  async function list<T>(path: string) {
    return collectPages<T>(
      async cursor => {
        const page = await request<{ items: T[]; nextCursor: string | null }>(
          path + (path.includes("?") ? "&" : "?") + "limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        );
        return { items: page.items, next_cursor: page.nextCursor };
      },
      {
        onRepeatCursor: () => {
          throw Object.assign(new Error("Repeated account cursor"), { text_key: "workbench.account.record-unavailable-refresh-try-again" });
        },
      },
    );
  }
  const select = (label: string, name: string, options: [string, string][]) => {
    const wrap = node("label", "", "mw-field"), sel = node("select", "", "mw-select"); sel.name = name; sel.required = true;
    wrap.append(node("span", uiText.text(label)), sel); for (const [value, text] of options) { const option = node("option", text); option.value = value; sel.append(option); } form.append(wrap); return sel;
  };
  const submit = (text: string, operation: () => Promise<void>, cancel: () => Promise<void>) => {
    accountActions(ui, text, () => perform(cancel));
    form.onsubmit = e => { e.preventDefault(); void perform(operation); };
  };
  async function change(path: string, body: unknown, text: string, patch?: boolean, reload = load) {
    try { await request(path, body, { "Idempotency-Key": crypto.randomUUID() }, patch ? "PATCH" : undefined); }
    catch (error) { if (active && dialog.open) await reload(); throw error; }
    if (active && dialog.open) { await reload(); setMessage(message, uiText.text(text)); }
  }
  const panel = [ui, begin, list, select, submit, change, load] as const;
  return [panel, () => { active = false; generation++; form.onsubmit = null; }] as const;
}
type TenantPanel = ReturnType<typeof createTenantPanel>[0];

async function renderTenantMembers(panel: TenantPanel, tenant: TenantView, userId: string) {
  const [ui, begin, list, select, submit, change, load] = panel, [form, , , node, field, button, request, perform] = ui;
  const current = begin("workbench.account.loading-members"), path = tenantPath(tenant.tenantId);
  button("workbench.account.back-spaces", () => perform(load));
  if (tenant.status === "DISABLED") { form.replaceChildren(node("p", uiText.text("workbench.account-tenant-members.tenant-disabled-contact-platform-administrator"))); button("workbench.account.back-spaces", () => perform(load)); return; }
  let view: TenantView;
  try { view = await request<TenantView>(path); } catch (error) { if (current()) { begin("workbench.account.tenant-status-unknown"); button("common.control.retry", () => perform(() => renderTenantMembers(panel, tenant, userId))); button("workbench.account.back-spaces", () => perform(load)); } throw error; }
  if (!current()) return;
  const [members, invitations] = await Promise.all([list<Membership>(path + "/members"), view.myRole === "MEMBER" ? [] : list<Invitation>(path + "/invitations")]);
  if (!current()) return;
  form.replaceChildren(node("h3", view.name), node("p", tenantRoleLabel(view.myRole)));
  button("workbench.account.back-spaces", () => perform(load));
  const manager = view.myRole !== "MEMBER", owner = view.myRole === "OWNER", active = members.filter(m => m.status === "ACTIVE");
  const cancel = () => renderTenantMembers(panel, view, userId);
  if (manager) button("workbench.account.edit-tenant", () => { begin("workbench.account.edit-tenant"); const name = field("workbench.account.tenant-name", "tenantName", "text", "organization"); name.value = view.name;
    submit("workbench.account.save-tenant", () => change(path, { name: name.value.trim(), expectedVersion: view.version }, "workbench.account.tenant-saved", true), cancel); });
  form.append(node("h4", uiText.text("workbench.account-tenant-members.member")));
  for (const member of active) {
    const row = node("div", "", "account-method"); row.append(node("strong", member.userId === userId ? uiText.text("workbench.account-tenant-members.me") : member.userId), node("p", tenantRoleLabel(member.role)));
    if (owner && member.role !== "OWNER") button(member.role === "ADMIN" ? "workbench.account.make-member" : "workbench.account.make-admin", () => perform(() => change(path + "/members/" + encodeURIComponent(member.membershipId) + "/role", { role: member.role === "ADMIN" ? "MEMBER" : "ADMIN", expectedVersion: member.version }, "workbench.account.member-role-updated", true)), row);
    if (manager && member.userId !== userId && member.role !== "OWNER" && (owner || member.role === "MEMBER")) button("workbench.account.remove-member", async () => {
      if (await pageConfirm({ title: uiText.text("workbench.account-tenant-members.remove-confirm"), tone: "danger" })) return perform(() => change(path + "/members/" + encodeURIComponent(member.membershipId) + "/remove", { expectedVersion: member.version }, "workbench.account.member-removed"));
    }, row);
    form.append(row);
  }
  if (manager) {
    button("workbench.account.invite-member", () => { begin("workbench.account.invite-member"); const kind = select("workbench.account.invite-by", "inviteKind", [["EMAIL", uiText.text("workbench.account-tenant-members.email")], ["PHONE", uiText.text("workbench.account-tenant-members.phone")], ["USER", uiText.text("workbench.account-tenant-members.molis-account-id")]]);
      const target = field("workbench.account.invite-target", "inviteTarget", "email", "off");
      kind.onchange = () => { target.value = ""; target.type = kind.value === "EMAIL" ? "email" : "text"; if (kind.value === "PHONE") target.pattern = "\\+861[3-9][0-9]{9}"; else target.removeAttribute("pattern"); };
      submit("workbench.account.send-invitation", () => change(path + "/invitations", { target: { kind: kind.value, value: target.value.trim() } }, "workbench.account.invitation-sent"), cancel); });
    for (const invitation of invitations.filter(i => i.status === "PENDING")) { const row = node("div", "", "account-method"); row.append(node("p", invitation.targetSummary), node("p", uiText.text("workbench.account.invite-pending-expiry", { end: dateArg(invitation.expiresAt, "datetime-with-seconds") })));
      button("workbench.account.revoke-invitation", () => perform(() => change(path + "/invitations/" + encodeURIComponent(invitation.invitationId) + "/revoke", { expectedVersion: invitation.version }, "workbench.account.invitation-revoked")), row); form.append(row); }
  }
  if (owner) button("workbench.account.transfer-ownership", () => { begin("workbench.account.transfer-ownership"); const target = select("workbench.account.new-owner", "nextOwner", [["", uiText.text("workbench.account-tenant-members.select-existing-member")], ...active.filter(m => m.role !== "OWNER").map(m => [m.membershipId, m.userId] as [string, string])]);
    form.append(node("p", uiText.text("workbench.account-tenant-members.after-transfer")));
    submit("workbench.account.start-transfer", async () => { if (await pageConfirm({ title: uiText.text("workbench.account-tenant-members.start-ownership-transfer"), tone: "danger" })) await change(path + "/ownership-transfers", { targetMembershipId: target.value, expectedVersion: view.version }, "workbench.account.transfer-started"); }, cancel);
  });
  else { const me = active.find(m => m.userId === userId); if (me) button("workbench.account.leave-tenant", async () => { if (await pageConfirm({ title: uiText.text("workbench.account-tenant-members.leave-confirm"), tone: "danger" })) return perform(() => change(path + "/leave", { expectedVersion: me.version }, "workbench.account.left-tenant")); }); }
}

async function renderPlatformTenants(panel: TenantPanel, capabilities: readonly string[]) {
  const [ui, begin, list, , submit, change, load] = panel, [form, , , node, field, button, , perform] = ui;
  const current = begin("workbench.account.platform-tenants"), reload = () => renderPlatformTenants(panel, capabilities);
  button("workbench.account.back-spaces", () => perform(load));
  const tenants = capabilities.includes("TENANT_READ") ? await list<PlatformTenantView>("/platform/tenants") : [];
  if (!current()) return;
  if (capabilities.includes("TENANT_CREATE")) button("workbench.account.create-tenant", () => {
    begin("workbench.account.create-tenant"); const name = field("workbench.account.tenant-name", "tenantName", "text", "organization"), owner = field("workbench.account.owner-account-id", "ownerUserId", "text", "off"), reason = field("workbench.account.operation-reason", "reason", "text", "off");
    submit("workbench.account.confirm-create", () => change("/platform/tenants", { name: name.value.trim(), ownerUserId: owner.value.trim(), reason: reason.value.trim() }, "workbench.account.tenant-created", false, reload), reload);
  });
  if (capabilities.includes("TENANT_READ") && !tenants.length) form.append(node("p", uiText.text("workbench.account-tenant-platform.no-tenants-yet")));
  for (const tenant of tenants) {
    const row = node("div", "", "account-method"); row.append(node("strong", tenant.name), node("p", uiText.text(tenant.status === "ACTIVE" ? "workbench.account-tenant-platform.active" : "workbench.account-tenant-platform.switched-off")), node("p", uiText.text("workbench.account-tenant-platform.owner") + " · " + tenant.ownerUserId));
    if (capabilities.includes("TENANT_STATUS")) button(tenant.status === "ACTIVE" ? "workbench.account.disable-tenant" : "workbench.account.restore-tenant", () => {
      begin(tenant.status === "ACTIVE" ? "workbench.account.disable-tenant" : "workbench.account.restore-tenant"); form.append(node("p", tenant.name));
      if (tenant.status === "ACTIVE") form.append(node("p", uiText.text("workbench.account-tenant-platform.disable-notice")));
      const reason = field("workbench.account.operation-reason", "reason", "text", "off");
      submit("workbench.account.confirm-operation", () => change("/platform/tenants/" + encodeURIComponent(tenant.tenantId) + (tenant.status === "ACTIVE" ? "/disable" : "/enable"), { expectedVersion: tenant.version, reason: reason.value.trim() }, "workbench.account.tenant-updated", false, reload), reload);
    }, row); form.append(row);
  }
}

async function renderAccountAudit(panel: TenantPanel) {
  const [ui, begin, , , , , load] = panel, [form, , , node, , button, request, perform] = ui;
  const current = begin("workbench.account.platform-audit");
  button("workbench.account.back-spaces", () => perform(load));
  async function next(cursor?: string) {
    const page = await request<{ items: AuditEvent[]; nextCursor: string | null }>(
      "/platform/audit-events?limit=100" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    );
    if (!current()) return;
    for (const event of page.items) {
      const row = node("div", "", "account-method");
      row.append(
        node("strong", event.operation),
        node("p", event.target.id),
        node("p", uiText.text(
          event.result === "SUCCEEDED" ? "workbench.account.audit-succeeded" : "workbench.account.audit-rejected",
          { actor: event.actorUserId, at: dateArg(event.occurredAt, "datetime-with-seconds") },
        )),
      );
      for (const c of event.changes ?? [])
        row.append(node("p", c.field + ": " + (c.before ?? "—") + " → " + (c.after ?? "—")));
      form.append(row);
    }
    if (!cursor && !page.items.length) form.append(node("p", uiText.text("workbench.account.no-operations-recorded")));
    if (page.nextCursor) {
      const more = button("workbench.account.load-more", () =>
        perform(async () => {
          await next(page.nextCursor!);
          more.remove();
        }),
      );
    }
  }
  await next();
}

export function openAccountTenants(ui: AccountUi, account: Extract<AccountView, { state: "AUTHENTICATED" }>, back: () => Promise<void>) {
  const [form, dialog, , node, field, button, request, perform] = ui;
  const [panel, dispose] = createTenantPanel(ui, load);
  const [, begin, list, select, submit, change] = panel;
  const finish = async () => { dispose(); dialog.removeEventListener("close", dispose); await back(); };
  dialog.addEventListener("close", dispose);
  async function load() {
    const current = begin("workbench.account.personal-and-tenants"); form.append(node("p", uiText.text("workbench.account-tenants.loading-tenant-status")));
    try {
      const [tenants, invitations, transfers, policy] = await Promise.all([list<TenantView>("/tenants"), list<Invitation>("/invitations"), list<OwnershipTransfer>("/ownership-transfers"), request<TenantCreationPolicyView>("/tenant-creation-policy")]);
      if (!current()) return;
      form.replaceChildren(node("h3", uiText.text("workbench.account-tenants.personal-tenant-spaces")));
      const scopeSelect = select("workbench.account.current-space", "accountScope", [["", uiText.text("workbench.account-tenants.personal-space")], ...tenants.map(t => [t.tenantId, t.name + " · " + (t.status === "DISABLED" ? uiText.text("workbench.account-tenants.switched-off") : tenantRoleLabel(t.myRole))] as [string, string])]); scopeSelect.required = false;
      scopeSelect.onchange = () => { const tenant = tenants.find(t => t.tenantId === scopeSelect.value); if (tenant) void perform(() => renderTenantMembers(panel, tenant, account.user.userId)); };
      if (policy.mode === "SELF_SERVICE") button("workbench.account-tenants.create", () => {
        begin("workbench.account-tenants.create"); const name = field("workbench.account.tenant-name", "name", "text", "organization");
        submit("workbench.account-tenants.create", () => change("/tenants", { name: name.value.trim() }, "workbench.account-tenants.created"), load);
      });
      // Authenticated AccountView.issuer has already been checked against the pinned Auth origin.
      button("workbench.account.open-billing", () => {
        const url = new URL("/console", account.user.issuer).href;
        if (globalThis.molisWorkOpenExternalUrl) return perform(() => globalThis.molisWorkOpenExternalUrl!(url));
        window.open(url, "_blank", "noopener,noreferrer");
      });
      if (account.capabilities.includes("AUDIT_READ")) button("workbench.account.platform-audit", () => perform(() => renderAccountAudit(panel)));
      button("workbench.account.refresh-tenants", () => perform(load)); button("workbench.account.back-account", finish);
      if (account.capabilities.some(c => c.startsWith("TENANT_"))) button("workbench.account.platform-tenants", () => perform(() => renderPlatformTenants(panel, account.capabilities)));
      const pending = invitations.filter(i => i.status === "PENDING"), handoffs = transfers.filter(t => t.status === "PENDING");
      if (pending.length || handoffs.length) form.append(node("h4", uiText.text("workbench.account-tenants.invitations-ownership-transfers")));
      for (const invitation of pending) {
        const row = node("div", "", "account-method"); row.append(node("strong", uiText.text("workbench.account-tenants.join-tenant")), node("p", tenants.find(t => t.tenantId === invitation.tenantId)?.name ?? invitation.tenantId), node("p", uiText.text("workbench.account.invite-target-expiry", { target: invitation.targetSummary, end: dateArg(invitation.expiresAt, "datetime-with-seconds") })));
        button("workbench.account.join-tenant", () => perform(() => change("/invitations/" + encodeURIComponent(invitation.invitationId) + "/accept", { expectedVersion: invitation.version }, "workbench.account.joined-tenant")), row);
        button("workbench.account.decline", () => perform(() => change("/invitations/" + encodeURIComponent(invitation.invitationId) + "/decline", { expectedVersion: invitation.version }, "workbench.account.invitation-declined")), row); form.append(row);
      }
      for (const transfer of handoffs) {
        const tenant = tenants.find(t => t.tenantId === transfer.tenantId), receive = tenant?.membershipId === transfer.toMembershipId, row = node("div", "", "account-method");
        row.append(node("strong", uiText.text("workbench.account-tenants.ownership-transfer")), node("p", tenant?.name ?? transfer.tenantId), node("p", uiText.text("workbench.account.expiry", { end: dateArg(transfer.expiresAt, "datetime-with-seconds") })));
        if (tenant?.status === "ACTIVE") button(receive ? "workbench.account.accept-ownership" : "workbench.account.cancel-transfer", async () => {
          if (!receive || await pageConfirm({ title: uiText.text("workbench.account-tenants.will-become-owner-previous-owner-will-become-member") })) return perform(() => change("/ownership-transfers/" + encodeURIComponent(transfer.transferId) + (receive ? "/accept" : "/cancel"), { expectedVersion: transfer.version }, receive ? "workbench.account.ownership-transferred" : "workbench.account.transfer-cancelled"));
        }, row); form.append(row);
      }
    } catch (error) { if (current()) { begin("workbench.account.tenant-status-unknown"); button("common.control.retry", () => perform(load)); button("workbench.account.back-account", finish); } throw error; }
  }
  void perform(load);
  return () => { dispose(); dialog.removeEventListener("close", dispose); };
}
