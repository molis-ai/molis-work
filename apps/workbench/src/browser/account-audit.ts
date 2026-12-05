import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AuditEvent } from "@molis-ai/molis-work-contracts/services/account";
import type { TenantPanel } from "./account-tenant-panel.js";

const uiText = globalThis.t;
export async function renderAccountAudit(panel: TenantPanel) {
  const { ui, begin } = panel,
    { form, node, button, request, perform } = ui;
  const current = begin("workbench.account.platform-audit");
  button("workbench.account.back-spaces", () => perform(panel.load));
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
        node(
          "p",
          uiText.text(
            event.result === "SUCCEEDED" ? "workbench.account.audit-succeeded" : "workbench.account.audit-rejected",
            { actor: event.actorUserId, at: dateArg(event.occurredAt, "datetime-with-seconds") },
          ),
        ),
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
