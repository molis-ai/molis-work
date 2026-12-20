import type { UiRequestCall, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

interface ComputerRecord {
  started_at: string;
  goal?: string;
  outcome: string;
  steps: { summary: string; app?: { name: string } | null }[];
}
interface ShelfHost {
  request: UiRequestCall;
  routePrefix: string;
  say(text: string): void;
  sayError(error: unknown, fallback: string): void;
  readText: UiTextTool["text"];
  state: { record_id?: string | null } | null;
}

// Put the current round's record on the Shelf (specs/computer-use §5): the goal, the result and a short step summary as text,
// in the person's words; the Host adds the latest screenshot and reaches Shelf through its public actions (PG-057). The record itself stays the 成果.
export async function putComputerRecordOnShelf(env: ShelfHost) {
  const id = env.state?.record_id;
  if (!id) return;
  try {
    const result = await env.request<{ record: ComputerRecord | null }>(
      env.routePrefix + "/api/computer/records/" + encodeURIComponent(id),
    );
    const record = result.record;
    if (!record) throw new Error(env.readText("workbench.side-panel-computer.could-not-add-shelf"));
    const outcome =
      record.outcome === "completed"
        ? env.readText("common.control.done")
        : record.outcome === "failed"
          ? env.readText("workbench.side-panel-computer.failed")
          : record.outcome === "stopped"
            ? env.readText("workbench.side-panel-computer.stopped")
            : env.readText("workbench.side-panel-computer.progress");
    const lines = [
      record.goal ? env.readText("workbench.side-panel-computer.goal-goal", { goal: record.goal }) : "",
      env.readText("workbench.side-panel-computer.result-outcome", { outcome }),
      "",
      env.readText("workbench.side-panel-computer.steps-n", { n: record.steps.length }),
      ...record.steps.slice(-40).map((step) => "- " + (step.app ? env.readText("workbench.side-panel-computer.app-quote", { name: step.app.name }) : "") + step.summary),
    ].filter(Boolean);
    const startedAt = new Date(record.started_at);
    const startedText = Number.isNaN(startedAt.getTime())
      ? String(record.started_at)
      : globalThis.format && typeof globalThis.format.date === "function"
        ? globalThis.format.date(startedAt.toISOString(), "datetime")
        : startedAt.toISOString().slice(0, 16).replace("T", " ");
    // The goal is the person's words and goes in full into the text above; the title is a separate label they can rename on the Shelf.
    const title =
      env.readText("workbench.side-panel-computer.computer-operation") +
      env.readText("common.punctuation.in-parens", { value: startedText });
    await env.request(env.routePrefix + "/api/computer/records/" + encodeURIComponent(id) + "/receive", {
      body: { title, text: lines.join("\n") },
      fallback: env.readText("workbench.side-panel-computer.could-not-add-shelf"),
    });
    env.say(env.readText("workbench.side-panel-computer.added-shelf"));
  } catch (error) {
    env.sayError(error, env.readText("workbench.side-panel-computer.could-not-add-shelf"));
  }
}
