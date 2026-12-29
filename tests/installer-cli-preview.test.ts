import assert from "node:assert/strict";
import test from "node:test";
import { printUninstallPlan, withCliText } from "@molis-ai/molis-work-app-local-host/testing";
import type { MolisWorkUninstallPlan } from "@molis-ai/molis-work-service-installer";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const home = `/Example/Lee's "Notes" $drafts`;

for (const locale of ["zh", "en", "ja"]) {
  const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  for (const purge of [false, true]) {
    test(`uninstall preview distinguishes unavailable projects from a confirmed count of zero (${locale}, purge=${purge})`, t => {
      const lines: string[] = [];
      t.mock.method(console, "log", (line: string) => lines.push(line));
      const conflict = text("workbench.local.error.catalog-unreadable");
      const plan: MolisWorkUninstallPlan = {
        plan_id: "plan", home_directory: home, purge_user_data: purge, user_project_count: 0,
        changes: [{ kind: purge ? "user_data" : "launcher", target: home + "/bin/example", description: "queued change" }],
        preserved_paths: [], status: "conflict", conflicts: [conflict], message: text("workbench.installer.error.uninstall-conflict"),
        confirmation: purge ? text("workbench.installer.uninstall.confirm-purge", { path: home, count: 0 })
          : text("workbench.installer.uninstall.confirm-keep"),
      };
      const print = (preview: MolisWorkUninstallPlan) => {
        lines.length = 0;
        withCliText(text, () => printUninstallPlan(preview));
        return lines;
      };
      const count = text(purge ? "workbench.cli.uninst-proj-purge" : "workbench.cli.uninst-proj-keep", { count: 0 });
      const denied = print(plan);
      assert.ok(denied.includes(text("workbench.cli.uninst-conflict", { reason: conflict })));
      assert.ok(!denied.includes(count));
      assert.ok(!denied.includes(plan.confirmation));
      assert.ok(!denied.some(line => line.includes(plan.changes[0]!.description)));
      assert.ok(denied.includes(text("workbench.cli.install-dir", { path: home })));

      const unchanged = text("workbench.installer.uninstall.no-change");
      const idle = print({ ...plan, status: "no_change", message: unchanged, conflicts: [], changes: [] });
      assert.ok(idle.includes(unchanged));
      assert.ok(!idle.includes(plan.confirmation));
      assert.ok(!idle.includes(count));

      const preview = text(purge ? "workbench.installer.uninstall.preview-purge" : "workbench.installer.uninstall.preview-keep");
      const ready = print({ ...plan, status: "ready", message: preview, conflicts: [] });
      assert.ok(ready.includes(count));
      assert.ok(ready.includes(plan.confirmation));
      assert.ok(ready.some(line => line.includes(plan.changes[0]!.target)));
    });
  }
}
