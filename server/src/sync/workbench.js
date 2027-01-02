// Rust supplies identity, billing facts and an Auth roster loader. Nothing in the
// payload grants authority. All content access goes through a guarded D1 batch.
const denied = () => { throw new Error('DENIED'); };
const key = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(v);
const present = (p,user,member) => p?.userId === user && p.membershipId === member;
const kinds = new Set(['document','note','task','table','slides','attachment','plugin']);
const identity = p => [p.userId,p.membershipId,p.version,p.role];
const rosterKey = rows => JSON.stringify([...rows.values()].map(identity).sort((a,b)=>a[0].localeCompare(b[0])));
async function fingerprint(fields) {
  const bytes = new TextEncoder().encode(JSON.stringify(fields));
  const hash = await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash), b=>b.toString(16).padStart(2,'0')).join('');
}

function archive(db,space,id,owner) {
  return [
    db.prepare('UPDATE team_desks SET archived=unixepoch(),custodian=? WHERE space=? AND id=? AND archived IS NULL').bind(owner,space,id),
    db.prepare(`INSERT INTO team_desk_events(space,desk,actor,actor_member,actor_name,action,result,target)
      SELECT ?,?,'system','system','system','archive','success',? WHERE changes()=1`).bind(space,id,owner),
  ];
}

// AuthInternal verify is an unpaginated lookup of a subset, not the public
// directory. Require its complete success shape before treating omissions as
// departures. The requested authors need not include the owner.
function verifiedMembers(reply,tenant,users) {
  const fields=(value,...keys)=>value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
  const data=reply?.data;
  if(!fields(reply,'data') || !fields(data,'tenantId','tenantStatus','activeMembers') ||
      data.tenantId!==tenant || data.tenantStatus!=='ACTIVE' || !Array.isArray(data.activeMembers))
    throw new Error('Invalid directory');

  const members=new Map();
  const authors=new Map();
  let owners=0;
  for(const row of data.activeMembers) {
    if(!fields(row,'userId','membershipId','role')) throw new Error('Invalid member');
    const {userId,membershipId,role}=row;
    if(!users.has(userId) || members.has(userId) || typeof membershipId!=='string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(membershipId) || authors.has(membershipId) ||
        !['OWNER','ADMIN','MEMBER'].includes(role)) throw new Error('Invalid member');
    if(role==='OWNER' && ++owners>1) throw new Error('Invalid directory');
    authors.set(membershipId,userId);
    members.set(userId,row);
  }
  return {members,authors};
}

// Bind the verified membership -> user pairs once. Drive indexed lookups from
// this list, including archived desks and desks outside the scheduled batch.
async function verifyDeskAuthors(db,space,authors) {
  if(!authors.size) return;
  const mismatch=await db.prepare(`SELECT 1 FROM json_each(?) r CROSS JOIN team_desks d
    WHERE d.space=? AND d.member=r.key AND d.author<>r.value LIMIT 1`)
    .bind(JSON.stringify(Object.fromEntries(authors)),space).first();
  if(mismatch) throw new Error('Invalid directory');
}

// The existing scheduled Worker has no user credentials. Ask the Auth binding
// only for the exact authors selected before the check. Never infer a departure
// from a missing seat, a disabled tenant, a transport error or an invalid response.
export async function sweepDesks(env) {
  const db=env.DB;
  const {results}=await db.prepare(`SELECT space,id,tenant,member,author FROM team_desks
    WHERE archived IS NULL ORDER BY checked,id LIMIT 40`).all();
  const teams=new Map();
  for(const desk of results) {
    if (!teams.has(desk.space)) teams.set(desk.space,[]);
    teams.get(desk.space).push(desk);
  }
  let failed=false;
  for(const desks of teams.values()) {
    const tenant=desks[0].tenant;
    const users=new Set(desks.map(d=>d.author));
    // Rotate even a failing tenant to the back, without changing any custody.
    await db.prepare('UPDATE team_desks SET checked=unixepoch() WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(desks.map(d=>d.id))).run();
    try {
      if(!env.AuthInternal || !env.AUTH_INTERNAL_SECRET || !env.AUTH_ORIGIN || !tenant ||
          desks.some(d=>d.tenant!==tenant)) throw new Error('Auth not configured');
      const response=await env.AuthInternal.fetch(new Request(new URL('/internal/v1/tenants/members/verify',env.AUTH_ORIGIN),{
        method:'POST',redirect:'manual',headers:{'Content-Type':'application/json','X-Molis-Internal-Secret':env.AUTH_INTERNAL_SECRET},
        body:JSON.stringify({tenantId:tenant,userIds:[...users]}),
      }));
      if (response.status!==200) throw new Error('Directory unavailable');
      const {members,authors}=verifiedMembers(await response.json(),tenant,users);
      const left=desks.filter(d=>!present(members.get(d.author),d.author,d.member));
      // The role is the custodian even before a named owner has been confirmed.
      if(left.length) {
        await verifyDeskAuthors(db,desks[0].space,authors);
        await db.batch(left.flatMap(d=>archive(db,d.space,d.id,null)));
      }
    } catch { failed=true; }
  }
  if(failed) throw new Error('Desk reconciliation pending');
}

async function run(db, roster, actor, input) {
  const {space,userId:user,membershipId:member,proof} = actor;
  const {action,operationId:op} = input;
  const owner = actor.role === 'OWNER';
  const query = (sql,...args) => db.prepare(sql).bind(...args);
  const guard = () => query('INSERT INTO team_access_guard(proof) VALUES(?)',JSON.stringify(proof));
  const assert = (sql,...values) => query('INSERT INTO team_project_cas(ok) SELECT '+sql,...values);
  const changed = () => assert('changes()=1');
  const tables = async authors => {
    const rows = await roster(authors);
    if (!present(rows.get(user),user,member)) denied();
    return rows;
  };
  const quota = () => query('INSERT INTO sync_quota(space,limit_bytes) VALUES(?,?) ON CONFLICT(space) DO UPDATE SET limit_bytes=excluded.limit_bytes',space,actor.limit);
  const me = await db.prepare('SELECT * FROM team_desks WHERE space=? AND member=?').bind(space,member).first();
  if (me && (me.author !== user || me.archived !== null)) denied();
  const mine = me?.id;
  const desk = input.desk || mine;
  const external = desk !== mine;
  const selfGuard = () => assert('EXISTS(SELECT 1 FROM team_desks WHERE space=? AND member=? AND author=? AND archived IS NULL)',space,member,user);
  const seat = id => query('SELECT seat FROM team_project_seats WHERE space=? AND user_id=?',space,id).first('seat');
  const checkSeat = (id,value) => assert('EXISTS(SELECT 1 FROM team_project_seats WHERE space=? AND user_id=? AND seat=? AND length(seat)>0)',space,id,value);
  let people;
  const directory = async authors => people ??= await tables(authors);
  const recheck = async authors => {
    const latest = authors && new Map();
    if (people && rosterKey(people) !== rosterKey(await tables(latest))) throw new Error('TEAM_PROJECT_CONFLICT');
    // Custody depends on the identities of historical rows too. Only the
    // active rows contribute to recipient lists and capability checks.
    if (authors && (authors.size !== latest.size || [...authors].some(([id,user])=>latest.get(id)!==user)))
      throw new Error('Invalid directory');
  };
  const audit = (where,what,item,result='success',target=null,operation=null,hash=null) =>
    query(`INSERT INTO team_desk_events(space,desk,actor,actor_member,actor_name,action,item,result,target,operation,fingerprint)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,space,where,user,member,people?.get(user)?.name || user,what,item||null,result,target,operation,hash);
  const ensure = () => query(`INSERT INTO team_desks(space,member,author,name,tenant) VALUES(?,?,?,?,?)
    ON CONFLICT(space,member) DO UPDATE SET name=excluded.name WHERE author=excluded.author AND archived IS NULL`,space,member,user,people.get(user).name,actor.tenant);

  // The candidate set precedes the authoritative roster read. A new join cannot be
  // archived by an older pagination snapshot. Only the first transition emits a notice.
  async function reconcile() {
    if (!owner) denied();
    const {results} = await query('SELECT id,author,member,archived,custodian FROM team_desks WHERE space=? AND (archived IS NULL OR custodian IS NOT ?)',space,member).all();
    const authors = new Map();
    const rows = await directory(authors);
    const left = results.filter(d=>d.archived!==null||!present(rows.get(d.author),d.author,d.member));
    if (left.length) {
      await verifyDeskAuthors(db,space,authors);
      await recheck(authors);
      for (const d of left) {
        if (d.archived===null) await db.batch([guard(),...archive(db,space,d.id,member)]);
        else await db.batch([guard(),
          query('UPDATE team_desks SET custodian=? WHERE space=? AND id=? AND archived IS NOT NULL AND custodian IS ?',
            member,space,d.id,d.custodian),
          query(`INSERT INTO team_desk_events(space,desk,actor,actor_member,actor_name,action,result,target)
            SELECT ?,?,'system','system','system',CASE WHEN ? IS NULL THEN 'custody-bound' ELSE 'custody' END,
              'success',? WHERE changes()=1`,space,d.id,d.custodian,member),
          query("UPDATE team_desk_offers SET state='expired' WHERE space=? AND desk=? AND state='pending' AND issuer_member<>?",space,d.id,member)]);
      }
    }
    return rows;
  }

  if (action === 'reconcile') { await reconcile(); return {accepted:true}; }
  if (action === 'index') {
    const rows = owner && input.writable ? await reconcile() : await directory();
    const [_,desks,offers,notices] = await db.batch([guard(),
      query(`SELECT d.id,d.name,d.archived,count(i.item) AS total,max(i.updated) AS updated
        FROM team_desks d JOIN team_desk_items i ON i.desk=d.id
        WHERE d.space=? AND ?=1 AND d.member<>? GROUP BY d.id ORDER BY d.archived DESC,d.name`,space,Number(owner),member),
      query(`SELECT o.id,o.desk,o.item,o.issuer,o.issuer_member,o.issuer_version,o.recipient,o.recipient_member,d.name
        FROM team_desk_offers o JOIN team_desks d ON d.id=o.desk
        WHERE o.space=? AND o.state='pending' AND (o.recipient_member=? OR ?=1)
          AND NOT EXISTS(SELECT 1 FROM team_revocations r WHERE r.space=o.space AND r.user_id=o.issuer
            AND r.scope='project.owner' AND (r.denied=1 OR r.version<>o.owner_epoch))`,space,member,Number(owner)),
      query(`SELECT e.action,e.created,d.name FROM team_desk_events e JOIN team_desks d ON e.desk=d.id
        WHERE e.space=? AND e.result='success' AND ((?=1 AND (e.action IN ('accept','decline','claim')
          OR (e.action IN ('archive','custody') AND NOT EXISTS (
            SELECT 1 FROM team_desk_events newer WHERE newer.space=e.space AND newer.desk=e.desk
              AND newer.action='custody' AND newer.result='success' AND newer.id>e.id))))
          OR (e.target=? AND e.action IN ('withdraw','accept'))) ORDER BY e.id DESC LIMIT 50`,space,Number(owner),member)]);
    const pending = offers.results.flatMap(o=>{
      const from=rows.get(o.issuer),to=rows.get(o.recipient);
      if(!present(from,o.issuer,o.issuer_member)||from.role!=='OWNER'||from.version!==o.issuer_version
        ||!present(to,o.recipient,o.recipient_member)) return [];
      return [{id:o.id,name:o.name,...(owner?{desk:o.desk,item:o.item,to:to.name}:{})}];
    });
    return {member,owner,desks:desks.results,pending,notices:notices.results,
      recipients:owner?[...rows.values()].filter(p=>p.userId!==user).map(({userId,membershipId,name})=>({userId,membershipId,name})):[]};
  }
  if (action === 'history') {
    if (external) denied();
    const [,page] = await db.batch([guard(),query(`SELECT e.id,e.actor_name AS name,e.action,e.created,i.title FROM team_desk_events e
      LEFT JOIN team_desk_items i ON i.desk=e.desk AND i.item=e.item
      WHERE e.space=? AND e.desk=? AND e.action IN ('read','list') AND e.result='success' AND e.actor_member<>?
      AND e.id<? ORDER BY e.id DESC LIMIT 51`,space,mine||'',member,Number(input.after)||Number.MAX_SAFE_INTEGER)]);
    return {rows:page.results};
  }
  if (action === 'list' || action === 'read') {
    const one = action==='read';
    if (one && !key(input.item)) denied();
    if (!desk && !one) return {rows:[],member};
    if (!key(desk) || (external && !owner)) denied();
    if (external || one) await directory();
    const target = await query('SELECT member FROM team_desks WHERE space=? AND id=?',space,desk).first();
    if (!target || (!owner && target.member!==member)) denied();
    const statements=[guard()];
    if (!external) statements.push(selfGuard());
    if (external) {
      await recheck();
      // A read is successful only if its result exists in this very transaction.
      if (one) statements.push(query(`INSERT INTO team_desk_events(space,desk,actor,actor_member,actor_name,action,item,result)
        SELECT ?,?,?,?,?, 'read',item,'success' FROM team_desk_items WHERE desk=? AND item=?`,
        space,desk,user,member,people.get(user).name,desk,input.item));
      else statements.push(audit(desk,action,null));
    }
    statements.push(one ?
      query(`SELECT item,revision,title,kind,updated,content,trashed,source FROM team_desk_items WHERE desk=? AND item=?`,desk,input.item) :
      query(`SELECT i.item,i.revision,i.title,i.kind,i.updated,i.trashed,i.source,o.state AS delivery
        FROM team_desk_items i LEFT JOIN team_desk_offers o ON o.desk=i.desk AND o.item=i.item AND o.revision=i.revision AND o.state IN ('pending','accepted')
        WHERE i.desk=? AND i.item>? ORDER BY i.item LIMIT 101`,desk,input.after||''));
    const page = (await db.batch(statements)).at(-1);
    if (one && !page.results.length) denied();
    return {member,rows:page.results};
  }
  if (!key(op)) return {error:'invalid'};
  const hash=await fingerprint([action,input.desk,input.item,input.revision,input.kind,input.title,input.content,input.trashed,
    input.recipient,input.recipientMember,input.offer]);
  const previous=await query('SELECT fingerprint,result FROM team_desk_events WHERE space=? AND actor_member=? AND operation=?',space,member,op).first();
  if (previous) return previous.fingerprint===hash && previous.result==='success'?{accepted:true}:{error:'conflict'};
  const rows=await directory();
  const batch=[guard()];
  if (action==='save') {
    const {item,title,kind,content,revision,trashed=false}=input;
    if (external || input.desk || !key(item) || !kinds.has(kind) || typeof title!=='string' || (!title.trim()&&!item.startsWith('native_')) || title.length>256 ||
        typeof content!=='string' || typeof trashed!=='boolean' || !Number.isSafeInteger(revision) || revision<0) return {error:'invalid'};
    batch.push(ensure(),selfGuard(),quota());
    const write = revision===0 ?
      query(`INSERT OR IGNORE INTO team_desk_items(desk,item,revision,title,kind,content,updated,trashed)
        SELECT id,?,1,?,?,?,unixepoch(),? FROM team_desks WHERE space=? AND member=? AND archived IS NULL`,
        item,title,kind,content,Number(trashed),space,member) :
      query(`UPDATE team_desk_items SET revision=revision+1,title=?,content=?,updated=unixepoch(),trashed=?
        WHERE desk=? AND item=? AND revision=? AND kind=?`,title,content,Number(trashed),mine||'',item,revision,kind);
    batch.push(write,changed(),query(`INSERT INTO team_desk_events(space,desk,actor,actor_member,actor_name,action,item,result,operation,fingerprint)
      SELECT space,id,author,member,name,'save',?,'success',?,? FROM team_desks WHERE space=? AND member=?`,item,op,hash,space,member));
    await db.batch(batch);
    return {accepted:true};
  }
  // Offers bind both seat assignments, the source revision and the owner's term.
  const responding=['accept','decline','withdraw'].includes(action);
  const consume=action==='accept'||action==='claim';
  const ownClaim=action==='claim';
  if (!responding && !ownClaim && action!=='offer') denied();
  let source=desk, item=input.item, revision=input.revision;
  let target=member, offerId=op;
  const epoch=proof.versions['project.owner'];
  if (responding) {
    const offer=await query("SELECT * FROM team_desk_offers WHERE id=? AND space=? AND state='pending'",input.offer||'',space).first();
    if (!offer) denied();
    const issuer=rows.get(offer.issuer);
    if(!present(issuer,offer.issuer,offer.issuer_member)||issuer.role!=='OWNER'||issuer.version!==offer.issuer_version) denied();
    if(action==='withdraw' ? (!owner||member!==offer.issuer_member) : !present(rows.get(offer.recipient),user,member)||member!==offer.recipient_member) denied();
    if(consume && input.verifiedSeat!==offer.issuer_seat) denied();
    source=offer.desk; item=offer.item; revision=offer.revision; target=offer.recipient_member; offerId=offer.id;
    batch.push(checkSeat(offer.issuer,offer.issuer_seat),checkSeat(offer.recipient,offer.recipient_seat),
      assert("NOT EXISTS(SELECT 1 FROM team_revocations WHERE space=? AND user_id=? AND scope='project.owner' AND (version<>? OR denied=1))",
        space,offer.issuer,offer.owner_epoch),
      query("UPDATE team_desk_offers SET state=? WHERE space=? AND id=? AND state='pending'",
        action==='withdraw'?'withdrawn':consume?'accepted':'declined',space,offerId),changed());
  } else {
    if (!owner||!key(source)||!key(item)||!Number.isSafeInteger(revision)) denied();
    const to=ownClaim ? rows.get(user) : rows.get(input.recipient);
    if (!to||(!ownClaim&&(to.membershipId!==input.recipientMember||to.userId===user))) denied();
    target=to.membershipId;
    const issuerSeat=await seat(user);
    const assignment=ownClaim ? issuerSeat : input.verifiedSeat;
    if (!assignment || !issuerSeat) denied();
    batch.push(checkSeat(user,issuerSeat),checkSeat(to.userId,assignment),
      query(`UPDATE team_desk_offers SET state='expired' WHERE space=? AND state='pending' AND
        (issuer_member<>? OR issuer_version<>? OR owner_epoch<>? OR NOT EXISTS
        (SELECT 1 FROM json_each(?) r WHERE r.value->>'membershipId'=recipient_member AND r.value->>'userId'=recipient))`,
        space,member,actor.version,epoch,JSON.stringify([...rows.values()].map(({membershipId,userId})=>({membershipId,userId})))),
      query(`INSERT OR IGNORE INTO team_desk_offers(id,space,desk,item,revision,issuer,issuer_member,issuer_version,owner_epoch,
        issuer_seat,recipient,recipient_member,recipient_seat,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        op,space,source,item,revision,user,member,actor.version,epoch,issuerSeat,to.userId,target,assignment,ownClaim?'accepted':'pending'),changed());
  }
  batch.push(assert(`EXISTS(SELECT 1 FROM team_desks d JOIN team_desk_items i ON i.desk=d.id
     WHERE d.space=? AND d.id=? AND d.archived IS NOT NULL AND i.item=? AND i.revision=? AND i.trashed=0)`,space,source,item,revision));
  if(consume){
    const delivery='received_'+(await fingerprint([space,offerId]));
    batch.push(ensure(),selfGuard(),quota(),
      query(`INSERT INTO team_desk_items(desk,item,revision,title,kind,content,updated,source)
        SELECT dest.id,?,1,i.title,i.kind,i.content,unixepoch(),d.name FROM team_desks d
        JOIN team_desk_items i ON i.desk=d.id JOIN team_desks dest ON dest.space=d.space
        WHERE d.id=? AND d.space=? AND i.item=? AND i.revision=? AND dest.member=? AND dest.archived IS NULL`,
        delivery,source,space,item,revision,member),changed(),
      query('UPDATE team_desk_offers SET delivery=? WHERE space=? AND id=?',delivery,space,offerId));
  }
  batch.push(audit(source,action,item,'success',target,op,hash));
  await recheck();
  await db.batch(batch);
  return {accepted:true};
}

export async function workbench(env,roster,identityText,inputText) {
  const actor=JSON.parse(identityText),input=JSON.parse(inputText);
  try {
    return JSON.stringify(await run(env.DB,roster,actor,input));
  } catch(error) {
    const message=String(error)+' '+String(error.cause);
    const result=error.message==='DENIED'?'denied':message.includes('DESK_QUOTA')?'quota':
      message.includes('TEAM_PROJECT_CONFLICT')||message.includes('TEAM_ACCESS_CHANGED')?'conflict':null;
    if (!result) throw error;
    await env.DB.prepare(`INSERT INTO team_desk_events(space,desk,actor,actor_member,actor_name,action,result)
      VALUES(?,?,?,?,?,?,?)`).bind(actor.space,key(input.desk)?input.desk:'',actor.userId,actor.membershipId,actor.userId,input.action,result).run();
    return JSON.stringify({error:result});
  }
}
