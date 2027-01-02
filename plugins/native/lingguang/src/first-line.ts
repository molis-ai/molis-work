/** Keep the first line containing text whole. A preview applies its own display limit. */
export function firstSparkLine(body: string): string {
  return body.trimStart().split(/[\r\n]/u, 1)[0]!.trimEnd();
}
