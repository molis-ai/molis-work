/**
 * `host/owner/name` of the one repository an address reaches over https or ssh; undefined for a folder, a helper program or anything else that names
 * none. Over plain http it is named with its scheme: a yes for the one is none for the other.
 */
export function repositoryKey(address: string): string | undefined {
  const scp = /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(?!\/)(.+)$/u.exec(address);
  let host: string, path: string;
  if (scp && !address.includes("://")) [, host, path] = scp as unknown as [string, string, string];
  else {
    let url: URL;
    try { url = new URL(address); } catch { return undefined; }
    if (!["https:", "ssh:", "http:"].includes(url.protocol) || url.search || url.hash) return undefined;
    // A port is another server: it is part of the name, but for the one the scheme has anyway.
    host = url.port ? `${url.hostname}:${url.port}` : url.hostname; path = url.pathname;
    if (url.protocol === "http:") host = `http://${host}`;
  }
  const parts = path.replace(/^\/+|\/+$/gu, "").replace(/\.git$/u, "").split("/");
  if (!host || parts.length < 2 || parts.some(part => !part || part === "." || part === ".." || /[\s%\\]/u.test(part))) return undefined;
  const name = parts.join("/"), at = host.toLowerCase();
  // GitHub takes a repository's name in any case; elsewhere another case may be another repository.
  return `${at}/${at === "github.com" ? name.toLowerCase() : name}`;
}
