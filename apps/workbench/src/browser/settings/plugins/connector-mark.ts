export function connectorMarkFallback(id: string, kind?: string) {
  const symbol = kind === "mcp" ? "network" : kind === "models" ? "sparkles" : undefined;
  return symbol ? ({ symbol } as const) : { letters: id.slice(0, 2).toUpperCase() };
}
