import assert from 'node:assert/strict';
import {syncNamespace} from '@molis-ai/molis-work-module-sync-replication';

// SQLite rows and decoded JSON can have different prototypes with the same wire value.
const portableJson = value => JSON.parse(JSON.stringify(value));

export function collectionOf(client, collectionId) {
  const collection = client.status().collections.find(row => row.selection.collection_id === collectionId);
  assert.ok(collection, collectionId);
  return collection;
}

export async function runOwners(...clients) {
  for (const client of clients) {
    await client.run();
    assert.equal(client.status().error, null);
    assert.deepEqual(client.status().collections.flatMap(collection => collection.failures), []);
  }
}

export function inspectOnlyConflict(client, collectionId) {
  const collection = collectionOf(client, collectionId);
  const ns = syncNamespace(collection.selection);
  assert.equal(collection.conflicts.length, 1, collectionId);
  const [{key, waiting, reason}] = collection.conflicts;
  assert.equal(waiting, false, `${collectionId} conflict must be ready: ${reason}`);
  const seen = client.inspectConflict(ns, key);
  assert.ok(seen, collectionId);
  assert.notDeepEqual(seen.local, seen.remote, collectionId);
  return {ns, key, seen};
}

export async function chooseAndVerifyRetention(client, collectionId, choice) {
  const {ns, key, seen} = inspectOnlyConflict(client, collectionId);
  await client.resolve(ns, key, choice, seen.revision, seen.state);
  assert.deepEqual(collectionOf(client, collectionId).conflicts, []);
  const journal = client.recoveries(ns).find(entry => entry.key === key && entry.choice === choice);
  assert.ok(journal, collectionId);
  const retained = client.inspectRecovery(ns, journal.id);
  assert.deepEqual(portableJson(retained.local), portableJson(seen.local), collectionId);
  assert.deepEqual(portableJson(retained.remote), portableJson(seen.remote), collectionId);
  const versions = await client.history.versions(ns, key);
  const backup = choice === 'local'
    ? versions.items.find(item => item.revision === seen.revision && item.retained)
    : versions.items.find(item => item.revision > seen.revision && item.action === 'archive' && item.retained);
  assert.ok(backup, collectionId);
  const examined = await client.history.inspect(ns, key, backup.revision);
  const losing = choice === 'local' ? seen.remote : seen.local;
  assert.deepEqual(portableJson(examined.value), portableJson(losing), collectionId);
  return {ns, key, seen};
}

/** An owner write on B reaches A before independent, offline writes on both devices. */
export async function exerciseOwnerChoices(clients, collectionId, {edit, read, values}) {
  const [a, b] = clients;
  await edit(1, values.returned);
  await runOwners(b, a);
  assert.equal(await read(0), values.returned, collectionId);
  for (const [choice, remote, local, expected] of [
    ['remote', values.remote, values.local, values.remote],
    ['local', values.secondRemote, values.secondLocal, values.secondLocal],
  ]) {
    await edit(0, remote);
    await edit(1, local);
    await runOwners(a, b);
    assert.equal(await read(1), local, collectionId);
    await chooseAndVerifyRetention(b, collectionId, choice);
    assert.equal(await read(1), expected, collectionId);
    await runOwners(a);
    if (collectionOf(a, collectionId).conflicts.length) {
      // A has already uploaded its own branch. Owners with immutable child records
      // can require an explicit choice on A when B publishes its retained branch.
      await chooseAndVerifyRetention(a, collectionId, 'remote');
    }
    assert.equal(await read(0), expected, collectionId);
  }
}

/** Fixed snapshots admit forward lifecycle changes and keep both immutable bodies. */
export async function exerciseFixedVersionChoices(clients, collectionId, {publish, read, unavailable}) {
  const [a, b] = clients;
  await publish(1, 2, 'B fixed version');
  await runOwners(b, a);
  assert.equal(read(0, 2).payload.text, 'B fixed version');
  assert.equal(read(0, 2).supersedes_version, 1);
  for (const [choice, first, extra] of [['remote', 2, 3], ['local', 4, 5]]) {
    await publish(0, extra, 'Fixed version ' + extra);
    await runOwners(a, b);
    if (choice === 'remote') {
      unavailable(0, first); unavailable(0, extra); unavailable(1, first);
    } else {
      unavailable(0, first); unavailable(1, first); unavailable(1, extra);
    }
    await runOwners(a, b);
    await chooseAndVerifyRetention(b, collectionId, choice);
    await runOwners(a, b);
    for (const index of [0, 1]) {
      assert.equal(read(index, first).availability, 'unavailable');
      assert.equal(read(index, extra).availability, 'unavailable');
      assert.equal(read(index, extra).payload.text, 'Fixed version ' + extra);
    }
    if (choice === 'remote') await publish(0, 4, 'Fixed version 4');
  }
  // Neither explicit choice may substitute different bytes under a reference to the same fixed version.
  await publish(0, 6, 'A immutable version');
  await publish(1, 6, 'B immutable version');
  await runOwners(a, b);
  const {ns, key, seen} = inspectOnlyConflict(b, collectionId);
  assert.equal(seen.remote.artifact.versions.at(-1).payload.text, 'A immutable version');
  assert.equal(seen.local.artifact.versions.at(-1).payload.text, 'B immutable version');
  await assert.rejects(() => b.resolve(ns, key, 'remote', seen.revision, seen.state), error => {
    assert.match(error.message, /版本|快照|内容/);
    return true;
  });
  assert.equal(read(0, 6).payload.text, 'A immutable version');
  assert.equal(read(1, 6).payload.text, 'B immutable version');
  assert.equal(collectionOf(b, collectionId).conflicts.length, 1);
}
