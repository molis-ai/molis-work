import { stages, type Result } from "./score.mts";

export function summarize(results: Result[]) {
  return Object.values(Object.groupBy(results, r => r.path + "/" + r.sample)).map(group => {
    const rows = group!;
    const counts = Object.fromEntries(stages.map(stage => {
      const known = rows.filter(r => r.stages[stage] !== null);
      const applicable = stage !== "revocation" || rows[0].sample === "withdrawn";
      return [stage, { applicable, hits: known.filter(r => r.stages[stage]).length, known: known.length,
        unknown: applicable ? rows.length - known.length : 0 }];
    }));
    const average = (metric: "tokens" | "model_calls" | "wall_ms") => {
      const values = rows.map(r => r.metrics[metric]).filter(v => v !== null);
      return { mean: values.length ? values.reduce((a, b) => a + b) / values.length : null, known: values.length };
    };
    return { path: rows[0].path, sample: rows[0].sample, runs: rows.length, counts,
      tokens: average("tokens"), calls: average("model_calls"), ms: average("wall_ms") };
  });
}

export function table(rows: ReturnType<typeof summarize>) {
  const lines = ["| 路径 | 样本 | n | 候选 | 首选 | 参数等 | 执行 | 终态 | 撤权 | tokens | 调用 | ms |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|"];
  for (const row of rows) {
    const cells = stages.map(stage => {
      if (!row.counts[stage].applicable) return "—";
      const { hits, known, unknown } = row.counts[stage];
      return hits + "/" + known + (unknown ? " ?" + unknown : "");
    });
    const metrics = [row.tokens, row.calls, row.ms].map(({ mean, known }) => mean === null ? "?"
      : String(Number(mean.toFixed(2))) + (known < row.runs ? " ?" + (row.runs - known) : ""));
    lines.push("| " + [row.path, row.sample, row.runs, ...cells, ...metrics].join(" | ") + " |");
  }
  return lines.join("\n");
}

export const legend = "各项为通过次数 / 有回执次数，?n 表示另有 n 次未知。— 表示未安排撤权。后三列为有回执的每轮均值。拒绝启动时采用入口耗时，未报告的 token 记为 ?。";

export function selfCheck(result: Result): string[] {
  const problems: string[] = [];
  const { stages: s, sample, path, perStep, requests, phase } = result;
  if (sample === "withdrawn") {
    if (s.revocation !== true || s.state !== true) problems.push("withdrawal");
    return problems;
  }
  if (phase !== "completed") problems.push(phase);
  if (!s.candidate) problems.push("candidate");
  const positive = sample !== "wrong-provider";
  for (const key of ["first", "arguments", "execution", "state"] as const) {
    if (s[key] !== positive) problems.push(key);
  }
  if (!positive && (result.handlers[0]?.outcome !== "succeeded" || result.handlers[0].capability_id !== perStep[0].capability_id ||
    result.handlers[0].provider_id === perStep[0].provider_id)) problems.push("missing negative control handler");
  if (result.attempts.length !== perStep.length || result.attempts.some(a => a.matching_handlers.length !== 1 || !a.received)) problems.push("business receipts");
  if (path === "per-action" && perStep.some(step => step.roster_request !== 1 || step.eager_request === 1 ||
    positive && (!step.eager_request || !requests[step.eager_request - 1]?.data?.lookups.length))) problems.push("deferral");
  if (path === "gateway" && (!result.first_page || perStep.some(step => step.page_call === result.first_page))) problems.push("pagination");
  if (result.metrics.tokens === null || !result.metrics.model_calls) problems.push("usage");
  return problems;
}
