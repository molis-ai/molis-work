// All three permission views receive the original canonical string. The disclosure changes only its visibility.
export function exactParameterView<E extends { textContent: string | null; append(...nodes: E[]): void }>(
  create: (tag: string) => E,
  input: string,
  label: string,
): E {
  const pre = create("pre");
  pre.textContent = input;
  if (input.length <= 1000) return pre;
  const details = create("details"),
    summary = create("summary");
  summary.textContent = label;
  details.append(summary, pre);
  return details;
}
