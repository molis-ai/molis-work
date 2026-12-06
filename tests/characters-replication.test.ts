import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { openCharacters, createCharactersReplicationBinding } from "@molis-ai/molis-work-module-characters";

// TSA-03. Personal drafts have no project or artifact dependencies.
function personalScope(spaceId: string) {
  return {
    spaceId, authorize() {}, canUploadProject: () => false, hasArtifact: () => false,
    project(): never { throw new Error("Personal draft requested a project"); },
  };
}

test("personal Character draft transfers with its stable identity, without publishing an Artifact", () => {
  const root = mkdtempSync(join(tmpdir(), "character-sync-"));
  try {
    const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
    const homes = [join(root, "a"), join(root, "b")];
    homes.forEach(home => ensureStorageSpace(home, space));
    const owner = openCharacters(homes[0]!, LOCAL_PERSON_ACTOR_ID);
    const initial = owner.service.create({ title: "初稿", instructions: "", host_tools: null });
    const saved = owner.service.update(initial.character_id, {
      title: "跨设备角色", instructions: "先核对事实", host_tools: null,
    });
    owner.close();
    const a = createCharactersReplicationBinding(homes[0]!, "alice"), b = createCharactersReplicationBinding(homes[1]!, "alice");
    try {
      const context = personalScope(space.spaceId);
      const outgoing = a.replica(context).next();
      assert.ok(outgoing);
      b.replica(context).receive({ ...outgoing, revision: 1 });
      const received = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try {
        const draft = received.service.get(saved.character_id);
        assert.equal(draft?.title, "跨设备角色");
        assert.deepEqual(draft, saved);
      } finally { received.close(); }
      assert.equal(b.replica(context).next(), null);
      const local = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try { assert.equal(local.service.update(saved.character_id, { ...saved, instructions: "本机修改" }).instructions, "本机修改"); }
      finally { local.close(); }
      assert.ok(b.replica(context).next(), "a subsequent local edit is available for sync");
    } finally { a.close(); b.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("a named draft with empty instructions transfers after rejecting a foreign owner", () => {
  const root = mkdtempSync(join(tmpdir(), "character-sync-"));
  try {
    const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
    const homes = [join(root, "a"), join(root, "b")];
    homes.forEach(home => ensureStorageSpace(home, space));
    const owner = openCharacters(homes[0]!, LOCAL_PERSON_ACTOR_ID);
    const draft = owner.service.create({ title: "初稿", instructions: "", host_tools: null });
    owner.close();
    const a = createCharactersReplicationBinding(homes[0]!, "alice"), b = createCharactersReplicationBinding(homes[1]!, "alice");
    try {
      const context = personalScope(space.spaceId);
      const outgoing = a.replica(context).next();
      assert.ok(outgoing);
      const foreign = structuredClone(outgoing.value) as { record: { owner_actor_id: string } };
      foreign.record.owner_actor_id = "bob";
      b.replica(context).receive({ ...outgoing, value: foreign, revision: 1 });
      assert.equal(b.replica(context).conflicts().length, 1);
      assert.throws(() => b.replica(context).resolve(outgoing.key, "remote"));
      const absent = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try { assert.equal(absent.service.get(draft.character_id), null); }
      finally { absent.close(); }
      b.replica(context).receive({ ...outgoing, revision: 2 });
      b.replica(context).resolve(outgoing.key, "remote");
      const received = openCharacters(homes[1]!, LOCAL_PERSON_ACTOR_ID);
      try { assert.equal(received.service.get(draft.character_id)?.instructions, ""); }
      finally { received.close(); }
    } finally { a.close(); b.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("SYNC-GAP-02 roles carry project membership, overrides, defaults, provenance and adoption receipts",t=>{
  const root=mkdtempSync(join(tmpdir(),"character-role-sync-"));
  const space=personalStorageSpace("https://auth.example.test","work","alice");
  const homes=[join(root,"a"),join(root,"b")];
  homes.forEach(home=>ensureStorageSpace(home,space));
  const [source,target]=homes.map(home=>openCharacters(home,LOCAL_PERSON_ACTOR_ID));
  const a=createCharactersReplicationBinding(homes[0]!,"alice"),b=createCharactersReplicationBinding(homes[1]!,"alice");
  t.after(()=>{source!.close();target!.close();a.close();b.close();rmSync(root,{recursive:true,force:true});});
  const projectsA=new Set(["project-a","project-b"]),projectsB=new Set(["project-b"]);
  const context=(projects:ReadonlySet<string>)=>({
    ...personalScope(space.spaceId),
    canUploadProject:(id:string)=>projects.has(id),
    project(id:string){if(!projects.has(id))throw new Error("unknown project");return {title:id};},
  });
  const sourceReplica=a.replica(context(projectsA)),targetReplica=b.replica(context(projectsB));
  const origin={source:{kind:"package",plugin_id:"example"},part_id:"my-template"} as const;
  const template={title:{literal:"Writer"},instructions:"Original instructions",host_tools:null} as const;
  const adoptProject={origin,layer:"project",request_id:"project-request",selection:{kind:"create"},template} as const;
  const adoptPersonal={origin,layer:"personal",request_id:"personal-request",selection:{kind:"create"},template} as const;
  const project=source!.service.roles.adopt("project-a",adoptProject,content=>source!.service.create(content));
  const personal=source!.service.roles.adopt(null,adoptPersonal,content=>source!.service.create(content));
  assert.equal(project.role.layer,"project");
  assert.equal(personal.role.layer,"personal");
  const member=project.role.current.member_id,original=project.role.current.original.character_id;
  source!.service.roles.saveMember("project-a",member,{work_style:{instructions:"Project instructions"}});
  source!.service.roles.setDefault("project-a",{layer:"project",selection:{kind:"project",member_id:member}});
  source!.service.roles.setDefault("project-b",{layer:"project",selection:{kind:"assistant"}});
  source!.service.roles.setDefault(null,{layer:"personal",selection:personal.role.current});

  const mutations=[];
  for(let entry=sourceReplica.next();entry;entry=sourceReplica.next()){
    mutations.push(entry);
    sourceReplica.acknowledge(entry.key,entry.operationId,mutations.length);
  }
  const projectItem=mutations.find(item=>JSON.parse(item.key)[2]==="project-a");
  assert.ok(projectItem);
  assert.throws(()=>targetReplica.receive({...projectItem,revision:1,value:{...projectItem.value as object,projectId:"project-b"}}),
    {code:"characters.sync_scope"});
  targetReplica.receive({...projectItem,revision:1});
  assert.deepEqual(target!.service.roles.memberIds("project-a"),[]);
  projectsB.add("project-a");
  targetReplica.retryWaiting?.();
  assert.equal(targetReplica.conflicts()[0]?.waiting,true,"the project exists but the original has not arrived");
  let revision=1;
  for(const item of mutations.filter(item=>item!==projectItem))targetReplica.receive({...item,revision:++revision});
  targetReplica.retryWaiting?.();
  assert.deepEqual(targetReplica.conflicts(),[]);
  assert.deepEqual(target!.service.roles.originOf(original),origin);
  assert.deepEqual(target!.service.roles.defaults("project-a"),source!.service.roles.defaults("project-a"));
  assert.equal(target!.service.roles.snapshot("project-a",project.role.current).instructions,"Project instructions");
  assert.deepEqual(target!.service.roles.adopt("project-a",adoptProject,()=>{throw new Error("must replay the stored receipt");}),project);
  assert.deepEqual(target!.service.roles.adopt(null,adoptPersonal,()=>{throw new Error("must replay the stored receipt");}),personal);
  assert.equal(target!.service.roles.read("project-b",[{by:"request",layer:"project",request_id:"project-request"}])[0]?.kind,"missing");
  assert.equal(targetReplica.next(),null,"received changes do not echo");

  source!.service.roles.setMemberState("project-a",member,"removed");
  source!.service.roles.setDefault("project-a",{layer:"project",selection:null});
  source!.service.roles.setDefault("project-b",{layer:"project",selection:null});
  assert.equal(sourceReplica.hasProjectChanges?.("project-a"),true);
  for(let entry=sourceReplica.next();entry;entry=sourceReplica.next()){
    if(JSON.parse(entry.key)[2]==="project-b")assert.equal(entry.value,null,"the last deleted role fact is a tombstone");
    targetReplica.receive({...entry,revision:++revision});
    sourceReplica.acknowledge(entry.key,entry.operationId,revision);
  }
  assert.deepEqual(target!.service.roles.memberIds("project-a"),[]);
  assert.equal(target!.service.get(original)?.title,"Writer");
  assert.deepEqual(target!.service.roles.defaults("project-b"),{personal:personal.role.current,project:null});
});
