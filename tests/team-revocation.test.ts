import assert from "node:assert/strict";
import { once } from "node:events";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { bindDeskMember,deskFiles,deskIdentity } from "../apps/local-host/dist/team-workbench-files.js";
import type { PersonalAccountLease } from "../apps/local-host/dist/personal-auth.js";
import type { PluginRealtimeRooms } from "../apps/local-host/dist/plugin-stage-data-http.js";
import { accountProbeCore, accountRefreshFixture } from "./fixtures/account-refresh.js";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { AssistantStore, ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME, LocalProjectDatabase,
  markTeamRevoked, molisWorkHostProjectReference, projectGuidanceActionProvider, resumeTeamEvictions, syncDocumentFiles } from "@molis-ai/molis-work-app-local-host/testing";
import { partitionDatabasePath, projectGuidanceReplica } from "@molis-ai/molis-work-module-projects";
import { openShelfService, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES } from "@molis-ai/molis-work-module-shelf/surface";
import { createAtomicFileDocument, ensureStorageSpace, openBaselineHomeSqlite, releaseHeldHomeSqlite, personalStorageSpace, teamStorageSpace, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { TEAM_PUBLICATION_TABLES, teamPageDraft } from "../apps/local-host/dist/team-page-drafts.js";
import { withImCache } from "../apps/local-host/dist/cloud-im-client.js";
import { CloudImClient } from "../apps/local-host/dist/cloud-im-client.js";
import { DatabaseSync } from "node:sqlite";
import { ProjectDeletionService } from "../apps/local-host/dist/project-deletion-service.js";
import { bindTeamCatalogAuthority, recoverRevokedProject } from "../apps/local-host/dist/team-spaces.js";
import { openTestShelfFiles, testShelfRoot } from "./shelf-direct-actions.js";

test("T2 revocation preserves only this member's pending words, resumes after interrupted Shelf transfer and removes the replica", async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-revocation-")));
  t.after(() => rmSync(installation, {recursive: true, force: true}));
  const issuer = "https://auth.example.test", userId = "alice", app = "work", teamId = "team-7";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, teamId);
  const personalHome = join(installation, "spaces", personal.spaceId);
  const memberRoot = join(installation, "teams", personal.spaceId), teamHome = join(memberRoot, team.spaceId);
  ensureStorageSpace(personalHome, personal);
  (await openMolisWorkProjectCatalog({homeDirectory: personalHome})).close();
  ensureStorageSpace(teamHome, team);
  const other = teamStorageSpace(issuer, app, "untouched");
  ensureStorageSpace(join(memberRoot, other.spaceId), other);
  const unbindCatalogAuthority = bindTeamCatalogAuthority(teamHome, {
    assertCurrent() {},
    async readStatus() {
      return { teamId, role: "OWNER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
        limitBytes: 0, usedBytes: 0, planCode: null, creditBalance: null,
        membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess: [], abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } };
    },
  });
  t.after(unbindCatalogAuthority);
  const projects = await openMolisWorkProjectCatalog({homeDirectory: teamHome});
  let projectId: string;
  try {
    mkdirSync(join(teamHome, "search"), {recursive: true});
    writeFileSync(join(teamHome, "search", "index"), "shared cache");
    const author = {principal: {kind: "human", entry: "workbench"}, project_id: null} as const;
    await projects.createProject({display_name: "my offline title", actor_id: LOCAL_PERSON_ACTOR_ID}, undefined, author);
    const createdElsewhere = await projects.createProject({display_name: "XYZ", actor_id: "other-member"});
    projectId = createdElsewhere.project_id;
    await projects.commit(() => projects.renameProject(projectId, "+X!YZ?", LOCAL_PERSON_ACTOR_ID, "XYZ", {...author, project_id: projectId}));
  } finally {
    projects.close();
    unbindCatalogAuthority();
  }
  const db = openBaselineHomeSqlite(teamHome, ASSISTANT_STORE_NAME, ASSISTANT_STORE_BASELINE);
  try {
    const assistant = new AssistantStore(db);
    for (const [actor, draft] of [[LOCAL_PERSON_ACTOR_ID, "  my offline draft\n"], ["other", "foreign draft"]] as const) {
      const project_ref = molisWorkHostProjectReference({projectId, databasePath: partitionDatabasePath(teamHome, projectId)});
      const work = assistant.create({actor_id: actor, title: "shared title", scope: projectId, origin: null, project_ref});
      assistant.update(actor, work.work_id, work.revision, {draft, draft_base: "", held_drafts: [{id: "refused", text: draft + " held", base: ""}]});
    }
  } finally { db.close(); }
  const project = new LocalProjectDatabase(partitionDatabasePath(teamHome, projectId));
  try {
    const provider = projectGuidanceActionProvider(projectId, project.db);
    const caller: ActionExecutionContext = {actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", project_id: projectId,
      principal: {kind: "human", entry: "workbench"}, permissions: [], beforeEffect: async () => {}};
    const replica = projectGuidanceReplica(project.replicationDatabase, projectId, team.spaceId, () => {});
    const input = {kind: "context", reason: "", confirmation_summary: "", idempotency_key: "first", content: "共享原文"};
    const add = provider.handlers.find(row => row.capability_id === projectGuidanceActions.add.capability_id)!;
    const edit = provider.handlers.find(row => row.capability_id === projectGuidanceActions.update.capability_id)!;
    const {entry} = await add.handle(caller, input) as {entry: {guidance_id: string}};
    const sent = replica.next()!;
    replica.acknowledge(sent.key, sent.operationId, 1);
    await edit.handle(caller, {...input, guidance_id: entry.guidance_id, action: "edit", idempotency_key: "next", content: "甲共享乙原文丙"});
  } finally { project.close(); }
  // Confirmed for the team's memory and never answered; another member's words and another team's are not theirs to keep and go with the replica.
  const confirmed = "  我确认要发给团队的一条\n";
  withHomeDatabase<void>(teamHome, TEAM_PUBLICATION_TABLES, ({writer}) => {
    const wait = writer.prepare("INSERT INTO team_publications_pending VALUES(?,?,?,?)");
    wait.run(teamId, userId, "mine", confirmed);
    wait.run(teamId, "bob", "foreign", "foreign publication");
    wait.run("team-8", userId, "elsewhere", "another team's publication");
  });
  // One replica learns about removal via IM, the account cache is fenced by Host cleanup first.
  const room = {id:"team-room",projectId,tenantId:teamId,title:"Shared title",lastSequence:0};
  for (const home of [personalHome,teamHome]) {
    withImCache(home, cache=>{
      cache.bind(projectId,room);
      if(home===personalHome) cache.enqueue(room.id,"personal","messages",{body:"my other draft",clientId:"personal"},"my other draft");
      cache.enqueue(room.id,"delivered","messages",{body:"sent",clientId:"delivered"},"sent");
      cache.ack(room.id,"delivered");
    });
  }
  let policy=true,offline=true;
  const lease={userId,authOrigin:issuer,applicationId:app,signal:new AbortController().signal,
    assertCurrent(){},async accessToken(){return "test";}};
  const client=new CloudImClient(teamHome,"https://sync.invalid",lease,teamId);
  const link=client.cache(cache=>cache.link(projectId))!;
  const send=t.mock.method(globalThis,"fetch",async ()=>{
    if(policy)return Response.json({error:"TEAM_POLICY_DENIED"},{status:403});
    if(offline)throw new Error("offline");
    return Response.json({error:"TEAM_MEMBERSHIP_REVOKED"},{status:403});
  });
  await assert.rejects(client.submit(link,"messages","blocked",{body:"blocked"},"blocked"), {details: {upstreamStatus: 403}});
  assert.deepEqual(client.cache(cache=>cache.pending(room.id)),[]);
  policy=false;
  const own="  本人待发\n文字🌿  ";
  await assert.rejects(client.submit(link,"messages","mine",{body:own,quoteId:"foreign quote",subjects:["attachment"]},own), {message: "offline"});
  offline=false;
  await assert.rejects(client.pull(link), {details: {upstreamStatus: 403}});
  assert.equal(send.mock.callCount(),3);
  assert.deepEqual(client.cache(cache=>cache.pending(room.id)),[]);
  assert.deepEqual(client.cache(cache=>cache.drafts(room.id)),[]);
  client.close();
  send.mock.restore();
  const authorize = () => {};
  const identity = deskIdentity({membershipId:"old-member",workbenchEpoch:0});
  bindDeskMember(teamHome,identity);
  deskFiles(teamHome,identity,authorize).put("pending",{item:"unsent",title:"draft",revision:0,kind:"document",operationId:"op",content:"device-only changes"});
  const input = {personalHome, teamHome, userId, assertCurrent: authorize};
  assert.throws(() => markTeamRevoked({...input, userId: "other"}), /SPACE_OWNERSHIP_MISMATCH/);
  markTeamRevoked(input);
  const root = testShelfRoot(personalHome), catalog = join(root, SHELF_DOCUMENT_PATH);
  await assert.rejects(resumeTeamEvictions({...input, assertCurrent() {
    if (existsSync(catalog) && JSON.parse(readFileSync(catalog, "utf8")).items.length > 0) throw new Error("interrupted");
  }}), /interrupted/);
  assert.ok(existsSync(teamHome));
  await resumeTeamEvictions(input);
  await resumeTeamEvictions(input);
  assert.equal(existsSync(teamHome), false);
  assert.ok(existsSync(join(memberRoot, other.spaceId)));
  const shelf = openShelfService(root, openTestShelfFiles(personalHome), {}, undefined, {spaceId: personal.spaceId, authorize,
    storage: {...createAtomicFileDocument(catalog, authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize)}});
  const retained = readdirSync(join(teamHome,"..")).filter(name=>name.startsWith(".held-workbench-"));
  assert.equal(retained.length,1);
  assert.equal(JSON.parse(readFileSync(join(teamHome,"..",retained[0]!,"pending","unsent.json"),"utf8")).content,"device-only changes");
  const recovered = shelf.snapshot().materials.map(item => shelf.readFile(item.item_id).bytes.toString("utf8"));
  assert.ok(recovered.every(text=>!text.includes("device-only changes")));
  const bodies = recovered.map(file => {
    const separator = file.indexOf("\n\n"), source = JSON.parse(file.slice(0, separator));
    assert.equal(source.teamId, team.teamId); assert.equal(source.userId, userId);
    return file.slice(separator + 2);
  });
  assert.deepEqual(bodies.sort(), ["  my offline draft\n", "  my offline draft\n held", "甲乙丙", "my offline title", "+!?",own,"my other draft", confirmed].sort());
});

test("T7 ordinary and form drafts keep only whole edited words on Shelf across two process restarts", async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-words-")));
  const issuer = "https://auth.example.test", userId = "alice", app = "work";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, "team-words");
  const personalHome = join(installation, "spaces", personal.spaceId);
  const memberRoot = join(installation, "teams", personal.spaceId), teamHome = join(memberRoot, team.spaceId);
  const close = () => { releaseHeldHomeSqlite(teamHome); releaseHeldHomeSqlite(personalHome); };
  t.after(() => { close(); rmSync(installation, {recursive: true, force: true}); });
  ensureStorageSpace(personalHome, personal);
  ensureStorageSpace(teamHome, team);
  const owner = {actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: "test", install_id: "install", project_id: "project"};
  const edits = [
    {name: "ship", base: "Ship Monday at noon", value: "Ship Tuesday at noon", word: "Tuesday"},
    {name: "meet", base: "Meet Monday", value: "Meet Wednesday", word: "Wednesday"},
    {name: "paint", base: "color", value: "colour", word: "colour"},
  ];
  const fields: Record<string, string> = {shared: "Team only", untouched: "Also team only"};
  const expected: [string, string][] = [];
  for (const {name, base, value, word} of edits) {
    teamPageDraft(teamHome, owner, {key: name, value, typedBase: base});
    fields[name] = value;
    expected.push([JSON.stringify(["install", name, null]), word], [JSON.stringify(["install", "form-draft:task", name]), word]);
  }
  teamPageDraft(teamHome, owner, {key: "same", value: "Shared title", typedBase: "Shared title"});
  teamPageDraft(teamHome, owner, {
    key: "form-draft:task", value: JSON.stringify({fields}),
    typedFields: [...edits.map(({name, base}) => ({name, base})), {name: "shared", base: fields.shared}],
  });
  const authorize = () => {};
  const input = {personalHome, teamHome, userId, assertCurrent: authorize};
  markTeamRevoked(input);
  const root = testShelfRoot(personalHome), catalog = join(root, SHELF_DOCUMENT_PATH);
  await assert.rejects(resumeTeamEvictions({...input, assertCurrent() {
    if (existsSync(catalog) && JSON.parse(readFileSync(catalog, "utf8")).items.length) throw new Error("after first copy");
  }}), /after first copy/);
  assert.ok(existsSync(teamHome));
  close();

  const restart = `
    import { resumeTeamEvictions } from "@molis-ai/molis-work-app-local-host/testing";
    await resumeTeamEvictions({personalHome: process.argv[1], userId: process.argv[2], assertCurrent() {}});
  `;
  let previous: string[] | undefined;
  for (let boot = 0; boot < 2; boot++) {
    execFileSync(process.execPath, ["--input-type=module", "-e", restart, personalHome, userId], {
      env: {...process.env, MOLIS_WORK_HOME: installation},
    });
    assert.deepEqual(readdirSync(memberRoot), [], "no replica, recovery marker or purge directory remains");
    const shelf = openShelfService(root, openTestShelfFiles(personalHome), {}, undefined, {spaceId: personal.spaceId, authorize,
      storage: {...createAtomicFileDocument(catalog, authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize)}});
    const items = shelf.snapshot().materials;
    const recovered = items.map(item => {
      const file = shelf.readFile(item.item_id).bytes.toString("utf8");
      const separator = file.indexOf("\n\n"), source = JSON.parse(file.slice(0, separator));
      assert.deepEqual([source.owner, source.userId, source.spaceId], [owner.plugin_id, userId, team.spaceId]);
      return [source.key, file.slice(separator + 2)];
    });
    assert.deepEqual(recovered.sort(), expected.sort());
    const ids = items.map(item => item.item_id).sort();
    if (previous) assert.deepEqual(ids, previous, "a second startup must retain the original Shelf items");
    previous = ids;
    close();
  }
});

test("P0-07 (Decision 91 / D6): Cloud IM revoke(room) running before isolateTenant(tenant) preserves user's own pending drafts", async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-revocation-im-race-")));
  const issuer = "https://auth.example.test", userId = "alice", app = "work", teamId = "team-race";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, teamId);
  const personalHome = join(installation, "spaces", personal.spaceId);
  const memberRoot = join(installation, "teams", personal.spaceId), teamHome = join(memberRoot, team.spaceId);
  const close = () => { releaseHeldHomeSqlite(teamHome); releaseHeldHomeSqlite(personalHome); };
  t.after(() => { close(); rmSync(installation, { recursive: true, force: true }); });
  ensureStorageSpace(personalHome, personal);
  (await openMolisWorkProjectCatalog({ homeDirectory: personalHome })).close();
  ensureStorageSpace(teamHome, team);

  const projectId = "proj-race-1";
  const room = { id: "room-race", projectId, tenantId: teamId, title: "Race Room", lastSequence: 0 };
  const ownMessage = "  本人待发讨论草稿\n第二行🌿  ";
  const ownThread = "本人新建话题草稿";

  // 1. Direct CloudImCache race: revoke(room) runs BEFORE isolateTenant(tenant).
  withImCache(personalHome, cache => {
    cache.bind(projectId, room);
    cache.enqueue(room.id, "msg-1", "messages", { body: ownMessage, clientId: "msg-1" }, ownMessage);
    cache.enqueue(room.id, "thr-1", "threads", { body: ownThread, clientId: "thr-1" }, ownThread);
    // One the server could not take as written is still the person's own words.
    cache.enqueue(room.id, "refused", "messages", { body: "服务器没收的那句", clientId: "refused" }, "服务器没收的那句");
    cache.refuse(room.id, "refused", 400);
    // Unverified/mismatched payload must never leak into recovery drafts.
    cache.enqueue(room.id, "tampered", "messages", { body: "other", clientId: "tampered" }, "forged");
    cache.revoke(room.id);
    assert.deepEqual(cache.drafts(room.id), [ownMessage, ownThread, "服务器没收的那句", "forged"]);
    cache.isolateTenant(teamId);
    assert.deepEqual(cache.drafts(room.id), [], "outbox rows are removed after isolateTenant");
    assert.deepEqual(
      cache.recoveryDrafts(teamId).map(draft => ({ client: draft.client, text: draft.text })),
      [{ client: "msg-1", text: ownMessage }, { client: "refused", text: "服务器没收的那句" }, { client: "thr-1", text: ownThread }],
      "revoke(room) preserved verified own drafts before wiping payload so isolateTenant never loses them",
    );
  });

  // 2. End-to-end 403 race: pull() hits generic 403 -> revoke(room) runs FIRST -> markTeamRevoked + resumeTeamEvictions recovers draft to Shelf.
  const teamDraft = "  403 竞态草稿保留  ";
  withImCache(teamHome, cache => { cache.bind(projectId, room); });
  let offline = true;
  const lease = { userId, authOrigin: issuer, applicationId: app, signal: new AbortController().signal, assertCurrent() {}, async accessToken() { return "test"; } };
  const client = new CloudImClient(teamHome, "https://sync.invalid", lease, teamId);
  const link = client.cache(cache => cache.link(projectId))!;
  const mockedFetch = t.mock.method(globalThis, "fetch", async () => {
    if (offline) throw new Error("offline");
    return Response.json({ error: "FORBIDDEN" }, { status: 403 });
  });
  await assert.rejects(client.submit(link, "messages", "race-client", { body: teamDraft }, teamDraft), { message: "offline" });
  offline = false;
  await assert.rejects(client.pull(link), { details: { upstreamStatus: 403 } });
  assert.equal(client.cache(cache => cache.link(projectId))?.revoked, 1, "generic 403 on pull triggered c.revoke(room) first");
  client.close();
  mockedFetch.mock.restore();

  const authorize = () => {};
  const input = { personalHome, teamHome, userId, assertCurrent: authorize };
  markTeamRevoked(input);
  await resumeTeamEvictions(input);
  assert.equal(existsSync(teamHome), false);

  const root = testShelfRoot(personalHome), catalog = join(root, SHELF_DOCUMENT_PATH);
  const shelf = openShelfService(root, openTestShelfFiles(personalHome), {}, undefined, {
    spaceId: personal.spaceId, authorize,
    storage: { ...createAtomicFileDocument(catalog, authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize) },
  });
  const bodies = shelf.snapshot().materials.map(item => {
    const file = shelf.readFile(item.item_id).bytes.toString("utf8");
    return file.slice(file.indexOf("\n\n") + 2);
  });
  assert.deepEqual(bodies.sort(), [ownMessage, ownThread, "服务器没收的那句", teamDraft].sort(), "every pending own draft survived revoke -> isolateTenant into personal Shelf");
});

test("P1-15: T7 revocation recovers Goals KeptForm, Goals plan:* JSON strings, and Git form-drafts typed deltas to personal Shelf with zero team-prefill leakage", async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-revocation-draftstore-")));
  const issuer = "https://auth.example.test", userId = "alice", app = "work", teamId = "team-draftstore";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, teamId);
  const personalHome = join(installation, "spaces", personal.spaceId);
  const memberRoot = join(installation, "teams", personal.spaceId), teamHome = join(memberRoot, team.spaceId);
  const close = () => { releaseHeldHomeSqlite(teamHome); releaseHeldHomeSqlite(personalHome); };
  t.after(() => { close(); rmSync(installation, { recursive: true, force: true }); });
  ensureStorageSpace(personalHome, personal);
  ensureStorageSpace(teamHome, team);

  const goalsOwner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: "goals", install_id: "inst-goals", project_id: "proj-1" };
  const gitOwner = { actor_id: LOCAL_PERSON_ACTOR_ID, plugin_id: "git", install_id: "inst-git", project_id: "proj-1" };

  // Goals KeptForm with edited control + untouched team-prefilled control
  teamPageDraft(teamHome, goalsOwner, {
    key: 'form:["goal-1","agreement",null,null,null]',
    value: JSON.stringify({
      at: "2026-12-27T00:00:00.000Z", rows: 0, cited: [], ticks: [],
      controls: { "outcome\n\n0": "Ship Tuesday at noon", "secret\n\n0": "Team confidential baseline" },
      fields: { outcome: "Ship Tuesday at noon", secret: "Team confidential baseline" },
      original: { outcome: "Ship Monday at noon", secret: "Team confidential baseline" },
    }),
    typedFields: [{ name: "outcome", base: "Ship Monday at noon" }],
  });
  // Goals KeptForm without any trusted edits (untouched team form) -> zero recovery
  teamPageDraft(teamHome, goalsOwner, {
    key: "create",
    value: JSON.stringify({
      at: "2026-12-27T00:00:00.000Z", rows: 0, cited: [], ticks: [],
      controls: { "title\n\n0": "Untouched team goal" },
      fields: { title: "Untouched team goal" },
      original: { title: "Untouched team goal" },
    }),
  });
  // Goals plan:* JSON string with team prefill + remount continuation
  teamPageDraft(teamHome, goalsOwner, {
    key: "plan:prop-42",
    value: JSON.stringify("Team context: approve"),
    typedBase: "Team context: ",
    typedJson: true,
  });
  teamPageDraft(teamHome, goalsOwner, {
    key: "plan:prop-42",
    value: JSON.stringify("Team context: approve after QA"),
    typedBase: "Team context: approve",
    typedJson: true,
  });
  // Git WorkspaceForm with typed commit message delta + typed PR body + untouched team branch prefill
  teamPageDraft(teamHome, gitOwner, {
    key: "git.edit.v1:ws-main",
    value: JSON.stringify({
      message: "Merge branch 'team-secret' - resolved conflict",
      prTitle: "feature/team-secret-branch",
      prBody: "My PR notes",
      prBase: "main",
      prDraft: false,
      prepared: [],
      fields: {
        message: "Merge branch 'team-secret' - resolved conflict",
        prTitle: "feature/team-secret-branch",
        prBody: "My PR notes",
      },
      original: { message: "", prTitle: "", prBody: "" },
    }),
    typedFields: [
      { name: "message", base: "Merge branch 'team-secret'" },
      { name: "prBody", base: "" },
    ],
  });

  const authorize = () => {};
  const input = { personalHome, teamHome, userId, assertCurrent: authorize };
  markTeamRevoked(input);
  await resumeTeamEvictions(input);
  assert.equal(existsSync(teamHome), false);

  const root = testShelfRoot(personalHome), catalog = join(root, SHELF_DOCUMENT_PATH);
  const shelf = openShelfService(root, openTestShelfFiles(personalHome), {}, undefined, {
    spaceId: personal.spaceId, authorize,
    storage: { ...createAtomicFileDocument(catalog, authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize) },
  });
  const recovered = shelf.snapshot().materials.map(item => {
    const file = shelf.readFile(item.item_id).bytes.toString("utf8");
    const sep = file.indexOf("\n\n"), source = JSON.parse(file.slice(0, sep));
    assert.equal(source.teamId, team.teamId);
    assert.equal(source.userId, userId);
    return [source.owner, source.key, file.slice(sep + 2)];
  });
  assert.deepEqual(recovered.sort(), [
    ["git", JSON.stringify(["inst-git", "git.edit.v1:ws-main", "message"]), " - resolved conflict"],
    ["git", JSON.stringify(["inst-git", "git.edit.v1:ws-main", "prBody"]), "My PR notes"],
    ["goals", JSON.stringify(["inst-goals", 'form:["goal-1","agreement",null,null,null]', "outcome"]), "Tuesday"],
    ["goals", JSON.stringify(["inst-goals", "plan:prop-42", null]), "approve after QA"],
  ].sort());
  for (const [, , body] of recovered) {
    assert.equal(body.includes("Team confidential"), false);
    assert.equal(body.includes("Untouched team goal"), false);
    assert.equal(body.includes("team-secret"), false);
    assert.equal(body.includes("Team context"), false);
  }
});

test("team revocation keeps readable replicas and IM links, retires stale writes, and queues no team deletion", async t => {
  const installation = realpathSync(mkdtempSync(join(tmpdir(), "team-revocation-")));
  t.after(() => rmSync(installation, {recursive: true, force: true}));
  const issuer = "https://auth.example.test", userId = "alice", app = "work", teamId = "team-7";
  const personal = personalStorageSpace(issuer, app, userId), team = teamStorageSpace(issuer, app, teamId);
  const personalHome = join(installation, "spaces", personal.spaceId);
  const memberRoot = join(installation, "teams", personal.spaceId), teamHome = join(memberRoot, team.spaceId);
  ensureStorageSpace(personalHome, personal);
  (await openMolisWorkProjectCatalog({homeDirectory: personalHome})).close();
  ensureStorageSpace(teamHome, team);
  const unbindCatalogAuthority = bindTeamCatalogAuthority(teamHome, {
    assertCurrent() {},
    async readStatus() {
      return { teamId, role: "OWNER", active: true, seatAssigned: true, syncEnabled: true, readOnly: false,
        limitBytes: 0, usedBytes: 0, planCode: null, creditBalance: null,
        membershipId: "m", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess: [], abilities: { invokeAI: true, manageAI: false, createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } };
    },
  });
  t.after(unbindCatalogAuthority);
  const projects = await openMolisWorkProjectCatalog({homeDirectory: teamHome});
  t.after(() => projects.close());
  const author = {principal: {kind: "human", entry: "workbench"}, project_id: null} as const;
  const create = async (display_name: string) => (await projects.createProject({ display_name, actor_id: LOCAL_PERSON_ACTOR_ID }, undefined, author)).project_id;
  const removed = await create("withdrawn draft"), retained = await create("still shared"), pending = await create("not uploaded");
  const db = new DatabaseSync(join(teamHome, "projects", "catalog.db"));
  t.after(() => db.close());
  const rejoined = await create("before access changed");
  const room = {id:"rejoined-room",projectId:rejoined,tenantId:teamId,title:"Still readable",lastSequence:0};
  withImCache(teamHome, cache=>{
    cache.bind(rejoined,room);
    cache.enqueue(room.id,"old","messages",{body:"old message",clientId:"old"},"old message");
  });
  projects.rememberTeamGrant(rejoined,"membership-v1");
  projects.rememberTeamGrant(retained,"stable");
  for (const id of [removed, retained, rejoined]) db.prepare("INSERT INTO project_catalog_replica_heads(key,revision) VALUES (?,1)").run(id);
  const authorize = () => {};
  const service = new ProjectDeletionService(async (_options, work) => work(projects), {
    isPanelAlive: () => false, isProjectBusy: () => false, releaseProject: async () => {},
  });
  for (let retry = 0; retry < 2; retry++) {
    await service.evictRevokedProjects(teamHome, new Set([retained, rejoined]), authorize, (id, readable) =>
      recoverRevokedProject({personalHome, teamHome, userId, assertCurrent: authorize}, id, readable), new Map([[retained,"stable"],[rejoined,"membership-v2"]]));
  }
  assert.deepEqual(projects.remoteTeamProjects().sort(), [retained, rejoined].sort());
  assert.equal(projects.listProjects().some(row => row.project_id === removed), false);
  assert.equal(projects.getProject(retained).display_name, "still shared");
  assert.equal(projects.getProject(pending).display_name, "not uploaded");
  assert.equal(projects.getProject(rejoined).display_name,"before access changed");
  assert.equal(db.prepare("SELECT count(*) n FROM project_catalog_replica_changes WHERE key=?").get(rejoined)?.n, 0);
  withImCache(teamHome, cache=>{
    assert.equal(cache.link(rejoined)?.revoked,0);
    assert.equal(cache.link(rejoined)?.room,room.id);
    assert.deepEqual(cache.pending(room.id),[]);
  });
  assert.equal(projects.teamGrantChanged(rejoined,"membership-v2"),false);
  assert.equal(db.prepare("SELECT count(*) n FROM project_catalog_replica_changes WHERE key=?").get(removed)?.n, 0);
  const root = testShelfRoot(personalHome), catalog = join(root, SHELF_DOCUMENT_PATH);
  const shelf = openShelfService(root, openTestShelfFiles(personalHome), {}, undefined, {spaceId: personal.spaceId, authorize,
    storage: {...createAtomicFileDocument(catalog, authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize)}});
  assert.deepEqual(shelf.snapshot().materials.map(item => shelf.readFile(item.item_id).bytes.toString("utf8").split("\n\n")[1]).sort(), ["before access changed", "old message", "withdrawn draft"]);
});

test("a held team message already in memory cannot inherit a replacement grant", async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "team-im-fence-")));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const authOrigin = "https://auth.example.test", applicationId = "work", teamId = "team", userId = "alice";
  ensureStorageSpace(home, teamStorageSpace(authOrigin, applicationId, teamId));
  let epoch = "old";
  t.after(bindTeamCatalogAuthority(home, { assertCurrent() {}, uploadEpoch: () => epoch, async readStatus() { throw new Error("unused"); } }));
  const client = new CloudImClient(home, "https://sync.invalid", {
    userId, authOrigin, applicationId, signal: new AbortController().signal,
    assertCurrent() {}, async accessToken() { return "test"; },
  }, teamId);
  t.after(() => client.close());
  const link = client.cache(cache => {
    cache.bind("p", {id:"room",projectId:"p",tenantId:teamId,title:"Project",lastSequence:0});
    for (const id of ["first","second"]) cache.enqueue("room",id,"messages",{body:id,clientId:id},id);
    return cache.link("p")!;
  });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const sent: string[] = [];
  t.mock.method(globalThis,"fetch",async (_url: unknown, init: RequestInit) => {
    if (!init.body) return new Response(null,{status:304});
    const {clientId} = JSON.parse(String(init.body));
    sent.push(clientId);
    started.resolve();
    await release.promise;
    return Response.json({message:{roomId:"room",authorUserId:userId,clientId,id:clientId,sequence:1,body:clientId}});
  });
  const sending = client.refresh(link);
  await started.promise;
  client.cache(cache => cache.holdProjectWrites(link.room));
  epoch = "replacement";
  release.resolve();
  await sending;
  assert.deepEqual(sent,["first"]);
  assert.deepEqual(client.cache(cache => cache.pending("room")),[]);
  assert.equal(client.cache(cache => cache.link("p")?.revoked),0);
});

test("P1-6: realtime revocation ping never evicts or isolates desk on 200 active, 503 TeamSeatUnconfirmed, or offline", { timeout: 10000 }, async t => {
  const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(upstream, "listening");
  const address = upstream.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port, teamId = "team-room-no-false-evict";
  const previousOrigin = process.env.MOLIS_WORK_SYNC_ORIGIN, previousLocal = process.env.MOLIS_WORK_SYNC_LOCAL;
  process.env.MOLIS_WORK_SYNC_ORIGIN = origin;
  process.env.MOLIS_WORK_SYNC_LOCAL = "1";
  let room: PluginRealtimeRooms | undefined, owner: PersonalAccountLease | undefined, isReadOnly: (() => boolean) | undefined;
  const f = await accountRefreshFixture(t, (home, options) => {
    if (options.teamRealtime) {
      room = options.teamRealtime;
      owner = options.cloudImLease;
      isReadOnly = options.teamReadOnly;
    }
    return accountProbeCore(home);
  });
  const fixtureFetch = fetch;
  const activeStatus = {
    teamId, role: "MEMBER", active: true, syncEnabled: true, readOnly: false, seatAssigned: true, usedBytes: 0, limitBytes: 1000,
    membershipId: "m-alice", workbenchEpoch: 0, projectEpoch: "1".repeat(64), projectTemplate: { revision: 0, plugins: [] }, projectAccess: [],
    abilities: { invokeAI: false, manageAI: false, createProject: false, deleteProject: false, restoreProject: false, purgeProject: false, manageProjectPlugins: false },
  };
  let statusMode: "active" | "unconfirmed" | "offline" | "revoked" = "active";
  let onStatusCheck: (() => void) | undefined;
  t.mock.method(globalThis, "fetch", (async (input, init) => {
    const url = new URL(String(input));
    if (url.origin !== origin) return fixtureFetch(input, init);
    assert.equal(url.pathname, "/v1/team/status");
    const notify = onStatusCheck;
    onStatusCheck = undefined;
    queueMicrotask(() => notify?.());
    if (statusMode === "unconfirmed") return Response.json({ error: "TEAM_SEAT_UNCONFIRMED" }, { status: 503 });
    if (statusMode === "offline") throw new Error("network unreachable");
    if (statusMode === "revoked") return Response.json({ error: "TEAM_MEMBERSHIP_REVOKED" }, { status: 403 });
    return Response.json(activeStatus);
  }) as typeof fetch);
  try {
    await f.login("alice");
    const prepare = await f.prepare("switch");
    const selected = await f.request("/api/personal/space?kind=team&teamId=" + teamId + prepare, "POST");
    assert.equal(selected.status, 200, await selected.clone().text());
    assert.ok(room && owner && isReadOnly);
    const personal = personalStorageSpace(f.authOrigin, "work", "alice"), team = teamStorageSpace(f.authOrigin, "work", teamId);
    const memberRoot = join(f.home, "teams", personal.spaceId);
    const directory = join(memberRoot, team.spaceId);
    const identity = deskIdentity({ membershipId: "m-alice", workbenchEpoch: 0 });
    bindDeskMember(directory, identity);
    deskFiles(directory, identity, () => {}).put("pending", {
      item: "unsent-note", title: "Draft", revision: 0, kind: "document", operationId: "op-1", content: "local draft",
    });

    const triggerRealtimeRevocationPing = async (streamId: string, nextMode: typeof statusMode) => {
      statusMode = nextMode;
      const checked = Promise.withResolvers<void>();
      onStatusCheck = () => checked.resolve();
      const opened = once(upstream, "connection", { signal: AbortSignal.timeout(3000) });
      const response = new ServerResponse(new IncomingMessage(new Socket()));
      const serving = room!.open({
        origin_page: "page", project_id: "project", plugin_id: "plugin", signal: owner!.signal,
        assertCurrent: owner!.assertCurrent, beforeEffect: async () => owner!.assertCurrent(),
      }, streamId, "doc", 0, response);
      const [socket] = await opened;
      socket.send('{"type":"error","code":"TEAM_MEMBERSHIP_REVOKED"}');
      socket.close(4403);
      await serving;
      await checked.promise;
      // Let refreshSpaceTeam settle its catch/then continuation.
      for (let i = 0; i < 5; i++) await setImmediate();
    };

    const heldDesks = () => readdirSync(memberRoot).filter(name => name.startsWith(".held-workbench-"));

    // 1. Live /v1/team/status returns 200 active -> must NOT evict or isolate desk.
    await triggerRealtimeRevocationPing("stream-200", "active");
    assert.equal(owner.signal.aborted, false);
    assert.equal(isReadOnly(), false);
    assert.equal(existsSync(directory), true);
    assert.deepEqual(heldDesks(), []);

    // 2. Live /v1/team/status returns 503 TeamSeatUnconfirmed -> degrades to readOnly, must NOT evict or isolate desk.
    await triggerRealtimeRevocationPing("stream-503", "unconfirmed");
    assert.equal(owner.signal.aborted, false);
    assert.equal(isReadOnly(), true);
    assert.equal(existsSync(directory), true);
    assert.deepEqual(heldDesks(), []);

    // 3. Live /v1/team/status fails offline -> must NOT evict or isolate desk.
    await triggerRealtimeRevocationPing("stream-offline", "offline");
    assert.equal(owner.signal.aborted, false);
    assert.equal(existsSync(directory), true);
    assert.deepEqual(heldDesks(), []);

    // 4. Confirmed 403 TEAM_MEMBERSHIP_REVOKED -> DOES evict replica and isolate pending desk.
    const retired = once(owner.signal, "abort", { signal: AbortSignal.timeout(3000) });
    await triggerRealtimeRevocationPing("stream-403", "revoked");
    await retired;
    for (let retries = 0; existsSync(directory) && retries < 50; retries++) await delay(20);
    assert.equal(existsSync(directory), false);
    assert.equal(heldDesks().length, 1);
  } finally {
    if (previousOrigin === undefined) delete process.env.MOLIS_WORK_SYNC_ORIGIN;
    else process.env.MOLIS_WORK_SYNC_ORIGIN = previousOrigin;
    if (previousLocal === undefined) delete process.env.MOLIS_WORK_SYNC_LOCAL;
    else process.env.MOLIS_WORK_SYNC_LOCAL = previousLocal;
    for (const socket of upstream.clients) socket.terminate();
    upstream.close();
    await f.close();
  }
});
