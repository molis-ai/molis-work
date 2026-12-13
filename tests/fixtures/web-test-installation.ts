import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeWebTestInstallation(homeDirectory: string, version: string): void {
  const release = join(homeDirectory, "releases", "molis-work-" + version);
  mkdirSync(release, { recursive: true }); mkdirSync(join(homeDirectory, "config"), { recursive: true });
  writeFileSync(join(release, "release.json"), JSON.stringify({ schema_version: 1,
    installer: "molis-work-home-install-v1", version, dependencies: "embedded", content_digest: "a".repeat(64),
    created_at: "2026-01-01T00:00:00.000Z" }));
  writeFileSync(join(homeDirectory, "config", "installation.json"), JSON.stringify({ schema_version: 1,
    installer: "molis-work-home-install-v1", version, release_path: "releases/molis-work-" + version,
    content_digest: "a".repeat(64), updated_at: "2026-01-01T00:00:00.000Z" }));
}
