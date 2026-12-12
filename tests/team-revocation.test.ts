import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { projectGuidanceActions } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { AssistantStore, ASSISTANT_STORE_BASELINE, ASSISTANT_STORE_NAME, LocalProjectDatabase,
  markTeamRevoked, molisWorkHostProjectReference, projectGuidanceActionProvider, resumeTeamEvictions, syncDocumentFiles } from "@molis-ai/molis-work-app-local-host";
import { partitionDatabasePath, projectGuidanceReplica } from "@molis-ai/molis-work-module-projects";
import { openShelfStore, SHELF_DOCUMENT_PATH } from "@molis-ai/molis-work-module-shelf";
import { SHELF_OWNER_FILES } from "@molis-ai/molis-work-module-shelf/surface";
import { createAtomicFileDocument, ensureStorageSpace, openBaselineHomeSqlite, personalStorageSpace, teamStorageSpace } from "@molis-ai/molis-work-storage";
import { withImCache } from "../apps/local-host/dist/cloud-im-cache.js";
import { CloudImClient } from "../apps/local-host/dist/cloud-im-client.js";
import { bindTeamCatalogAuthority } from "../apps/local-host/dist/team-catalog-access.js";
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
        abilities: { createProject: true, deleteProject: true, restoreProject: true, purgeProject: true, manageProjectPlugins: true } };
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
      assistant.update(actor, work.work_id, work.revision, {draft});
    }
  } finally { db.close(); }
  const project = new LocalProjectDatabase(partitionDatabasePath(teamHome, projectId));
  try {
    const provider = projectGuidanceActionProvider(projectId, project.db);
    const caller: ActionExecutionContext = {actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", project_id: projectId,
      principal: {kind: "human", entry: "workbench"}, permissions: [], beforeEffect: async () => {}};
    const replica = projectGuidanceReplica(project.replicationDatabase, projectId, team.spaceId, () => {});
    const input = {kind: "context", reason: "", confirmation_summary: "", user_confirmed: true, idempotency_key: "first", content: "共享原文"};
    const add = provider.handlers.find(row => row.capability_id === projectGuidanceActions.add.capability_id)!;
    const edit = provider.handlers.find(row => row.capability_id === projectGuidanceActions.update.capability_id)!;
    const {entry} = await add.handle(caller, input) as {entry: {guidance_id: string}};
    const sent = replica.next()!;
    replica.acknowledge(sent.key, sent.operationId, 1);
    await edit.handle(caller, {...input, guidance_id: entry.guidance_id, action: "edit", idempotency_key: "next", content: "甲共享乙原文丙"});
  } finally { project.close(); }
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
  const shelf = openShelfStore(root, openTestShelfFiles(personalHome), {}, undefined, {spaceId: personal.spaceId, authorize,
    storage: {...createAtomicFileDocument(catalog, authorize), files: syncDocumentFiles(root, SHELF_OWNER_FILES, authorize, authorize)}});
  const recovered = shelf.snapshot().materials.map(item => shelf.readFile(item.item_id).bytes.toString("utf8"));
  const bodies = recovered.map(file => {
    const separator = file.indexOf("\n\n"), source = JSON.parse(file.slice(0, separator));
    assert.equal(source.teamId, team.teamId); assert.equal(source.userId, userId);
    return file.slice(separator + 2);
  });
  assert.deepEqual(bodies.sort(), ["  my offline draft\n", "甲乙丙", "my offline title", "+!?",own,"my other draft"].sort());
});
