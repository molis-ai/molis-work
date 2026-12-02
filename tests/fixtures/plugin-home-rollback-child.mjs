import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// Hold an actual rollback-journal write after cache spill, until the test process stops this child.
const [file, version, owner, mode, peer, root] = process.argv.slice(2);
if (mode === "replay") {
  const { dirname, join } = await import("node:path");
  const { readdirSync } = await import("node:fs");
  const { acquireStorageOwner, recoverSqliteRollbackJournals } = await import("@molis-ai/molis-work-storage");
  const lockDirectory = join(root, "agent-runtime"), lease = acquireStorageOwner(lockDirectory);
  const marker = readdirSync(dirname(file)).find(name => name.includes("-mj"));
  const inspect = db => {
    if (db.prepare("SELECT owner FROM facts WHERE id=1").get().owner !== "trusted") throw new Error("unexpected recovery owner");
    if (db.name === file) process.kill(process.pid, "SIGKILL");
  };
  try {
    recoverSqliteRollbackJournals({ home: root, lockDirectory, owner: lease }, [
      { path: file, version: 2, kind: "project", inspect }, { path: peer, version: 1, kind: "home", inspect },
    ], [file + "-journal", peer + "-journal", join(dirname(file), marker)]);
  } finally { lease.release(); }
  process.exitCode = 1; // Reaching here would miss the requested kill window.
} else if (mode === "acceptance-pair") await runAcceptancePair(JSON.parse(root));
else if (mode === "host-pair") await runHostPair(root);
else runWrite();

function runWrite() {
  const db = new DatabaseSync(file);
  if (mode === "wal-transition" || mode === "wal-provision") {
    db.exec("PRAGMA synchronous=EXTRA");
    // The first row is available while the native statement still holds its page-1 journal.
    const nextMode = mode === "wal-transition" ? "delete" : "wal";
    const changing = db.prepare(`PRAGMA journal_mode=${nextMode}`).iterate();
    if (changing.next().value?.journal_mode !== nextMode) throw new Error("journal-mode change did not begin");
    process.on("SIGCONT", () => changing.return());
    process.stdout.write("staged\n");
    setInterval(() => {}, 1000);
    return;
  }
  db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA");
  if (mode === "pair") {
    commitPair(db, () => {
      for (const schema of ["main", "peer"]) db.prepare(`UPDATE ${schema}.facts SET value='staged' WHERE id=1`).run();
    });
    db.close();
    return;
  }
  db.exec("PRAGMA cache_size=8; PRAGMA cache_spill=ON; BEGIN IMMEDIATE");
  if (mode === "first") {
    db.exec("CREATE TABLE unfinished (payload BLOB NOT NULL)");
    db.prepare("INSERT INTO unfinished VALUES (randomblob(?))").run(8 * 1024 * 1024);
  } else if (mode === "host") {
    db.prepare(`INSERT INTO events (event_id, project_id, actor_id, type, object_type, object_id, reason, payload_json, at)
      SELECT 'n12-uncommitted', project_id, 'fixture', 'test.write', 'test', 'n12', 'fixture', hex(randomblob(?)), '2026-11-09T00:00:00Z'
      FROM project_root`).run(4 * 1024 * 1024);
  } else {
    db.prepare("UPDATE facts SET owner=?, value='staged' WHERE id=1").run(owner);
    db.exec(`PRAGMA user_version=${Number(version)}`);
    db.prepare("UPDATE padding SET payload=randomblob(?) WHERE id=1").run(8 * 1024 * 1024);
  }
  process.stdout.write("staged\n");
  setInterval(() => {}, 1000);
}

function commitPair(db, write) {
  const uri = pathToFileURL(peer);
  uri.searchParams.set("mode", "rw");
  db.prepare("ATTACH DATABASE ? AS peer").run(uri.href);
  db.exec("PRAGMA peer.synchronous=EXTRA; PRAGMA cache_spill=OFF; BEGIN IMMEDIATE");
  write();
  // Only this test payload lengthens the native COMMIT window.
  for (const schema of ["main", "peer"]) db.prepare(`UPDATE ${schema}.padding SET payload=randomblob(?) WHERE id=1`).run(32 * 1024 * 1024);
  db.exec("COMMIT");
}

async function runHostPair(subject) {
  const { LocalSqliteStorage } = await import("@molis-ai/molis-work-storage");
  const { ArtifactsModule } = await import("@molis-ai/molis-work-module-artifacts");
  const { datasetManifest } = await import("@molis-ai/molis-work-plugin-dataset");
  const writer = new LocalSqliteStorage(file, { fileMustExist: true, journalMode: "preserve" });
  const db = writer.db;
  try {
    const artifacts = new ArtifactsModule({ db, appendEvent: writer.appendEvent.bind(writer), eventCursor: writer.eventCursor.bind(writer) });
    const project = db.prepare("SELECT project_id FROM project_root").get().project_id;
    const artifact = "n12-uncommitted";
    commitPair(db, () => {
      artifacts.commands.registerVersion({ project_id: project, actor_id: "fixture", artifact_id: artifact, version: 1,
        artifact_type_id: datasetManifest.artifacts.produces[0].artifact_type_id, schema_version: 1,
        producer: { plugin_id: datasetManifest.plugin_uuid, plugin_version: datasetManifest.version, binding_signature: datasetManifest.publisher.signature },
        content: { kind: "inline", payload: { title: "Interrupted pin" } }, title: "Interrupted pin", media_type: "application/json",
        origin: { kind: "pinned", subject: { kind: "dataset", id: subject }, revision: "1" } });
      db.prepare("UPDATE peer.datasets SET artifact_id=?, artifact_version=1, version=2 WHERE id=?").run(artifact, subject);
    });
  } finally { writer.close(); }
}

// QEA-86: use the real HTTP approval entry; test-only triggers lengthen its native COMMIT window.
async function runAcceptancePair({ home, projectId, lookup }) {
  const { MolisWorkLocalHost, molisWorkHostProjectReference, resolveWebControlToken } = await import("@molis-ai/molis-work-app-local-host");
  const { createDesktopWebCore } = await import("@molis-ai/molis-work-app-desktop");
  const { LocalHostHttpClient } = await import("@molis-ai/molis-work-test-kit/local-host-http");
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const server = createDesktopWebCore({ ptyClientFilePath: () => "unused" })({ homeDirectory: home, localHost: host });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const web = new LocalHostHttpClient({ origin: `http://127.0.0.1:${server.address().port}`, controlToken: resolveWebControlToken({ homeDirectory: home }) });
  try {
    await host.withProject(molisWorkHostProjectReference({ databasePath: file, projectId }), ({ store }) => store.db.exec("PRAGMA cache_spill=OFF"));
    const path = `/projects/${projectId}/api/project-approvals`;
    const review = await web.post(path + "/request", lookup);
    await web.post(path + "/decide", { reference: review.reference, choice_id: "accept_all", request_key: "qea-interrupted-acceptance" });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
  }
}
