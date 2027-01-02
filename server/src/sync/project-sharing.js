// This module is invoked only after Rust has admitted a live team member and seat.
// Never accept a role, membership, proof or tenant from a client as caller identity.
const same = (a, b) => Boolean(a && b && a.userId === b.userId && a.membershipId === b.membershipId);
const principal = ({userId, membershipId}) => ({userId, membershipId});
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 200;
const directoryId = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(v);
const memberFields = new Set(['tenantId','userId','membershipId','status','role','version','displayName','email']);
const validRole = role => ['viewer', 'editor', 'manager'].includes(role);
const permitted = ok => { if (!ok) throw new Error('DENIED'); };

async function directory(origin, bearer, actor, memberships = new Map()) {
  const url = new URL('/api/v1/tenants/' + encodeURIComponent(actor.tenant) + '/members', origin);
  url.searchParams.set('limit', '100');
  const cursors = new Set();
  const rows = new Map();
  for (;;) {
    const response = await fetch(url, {redirect:'manual', headers:{Authorization:bearer}});
    if (response.status !== 200) throw new Error('Directory unavailable');
    // An omitted author can trigger custody transfer. Only a complete Auth
    // MembershipPage counts, including on the second read before the write.
    const reply = await response.json();
    const data = reply?.data;
    if (!Array.isArray(data?.items) || data.items.length > 100
        || Object.keys(reply).some(key => key !== 'data' && key !== 'requestId')
        || (Object.hasOwn(reply,'requestId') && !directoryId(reply.requestId))
        || Object.keys(data).some(key => key !== 'items' && key !== 'nextCursor')) throw new Error('Invalid directory');
    for (const row of data.items) {
      if (row?.tenantId !== actor.tenant || !['ACTIVE','LEFT','REMOVED'].includes(row.status) || !directoryId(row.userId)
          || !directoryId(row.membershipId) || memberships.has(row.membershipId)
          || Object.keys(row).some(key => !memberFields.has(key))
          || (row.displayName !== undefined && (typeof row.displayName !== 'string' || [...row.displayName].length > 120))
          || (row.email != null && (typeof row.email !== 'string' || row.email.length < 3 || row.email.length > 254))
          || !Number.isSafeInteger(row.version) || row.version < 0
          || !['OWNER','ADMIN','MEMBER'].includes(row.role)) throw new Error('Invalid membership');
      // A rejoin has a new membership ID, even when the user ID is unchanged.
      memberships.set(row.membershipId,row.userId);
      if (row.status !== 'ACTIVE') continue;
      if (rows.has(row.userId)) throw new Error('Invalid membership');
      rows.set(row.userId, {...principal(row), role:row.role, version:row.version, name:row.displayName || row.userId});
    }
    if (data.nextCursor === null) break;
    if (typeof data.nextCursor !== 'string' || !data.nextCursor.trim() || data.nextCursor.length > 2048
        || cursors.has(data.nextCursor)) throw new Error('Incomplete directory');
    cursors.add(data.nextCursor);
    url.searchParams.set('cursor', data.nextCursor);
  }
  const me = rows.get(actor.userId);
  if (!same(me,actor) || me.role !== actor.role || me.version !== actor.version
      || [...rows.values()].filter(row => row.role === 'OWNER').length !== 1) throw new Error('Directory changed');
  return rows;
}

export function workbenchDirectory(origin, bearer, identity) {
  const actor = JSON.parse(identity);
  return memberships => directory(origin, bearer, actor, memberships);
}

function permissions(state, rows, actor) {
  const active = p => same(rows.get(p.userId), p);
  const member = p => state.members.find(m => same(m,p));
  const lead = same(actor,state.lead) && member(actor)?.role === 'manager';
  const vacant = !active(state.lead);
  const recover = actor.role === 'OWNER' && vacant;
  const suspended = !vacant && !member(state.lead);
  const manager = member(actor)?.role === 'manager';
  const valid = invitation => {
    const by = rows.get(invitation.from.userId);
    if (!active(invitation.to) || !same(by,invitation.from)) return false;
    if (invitation.kind === 'reinstate') return suspended && same(invitation.to,state.lead) && by.role === 'OWNER' && by.version === invitation.version;
    if (invitation.kind === 'designate') return vacant && by.role === 'OWNER' && by.version === invitation.version;
    if (invitation.kind === 'transfer' || invitation.role === 'manager') return same(by,state.lead);
    return member(by)?.role === 'manager';
  };
  return {active,member,lead,vacant,recover,suspended,manager,valid};
}

function transition(state, rows, actor, input) {
  const {action,role} = input;
  const {active,member,lead,recover,suspended,manager,valid} = permissions(state,rows,actor);
  const target = rows.get(input.userId);
  const responding = ['accept','decline','withdraw'].includes(action);
  permitted(responding ? text(input.invitationId) && input.userId === undefined : input.invitationId === undefined);
  const pending = responding ? state.pending.find(i => i.id === input.invitationId) : undefined;
  const before = principal(state.lead);
  const oldRole = (pending?.to ?? target) && member(pending?.to ?? target)?.role;
  let to = target && principal(target);
  let handover = false;
  function appoint(person) {
    const grant = member(person);
    if (grant) grant.role = 'manager';
    else state.members.push({...person,role:'manager'});
    state.lead = person;
    state.assistant = false;
    state.pending = state.pending.filter(i => i.kind === 'invite' && !same(i.to, person));
  }
  switch (action) {
    case 'invite':
    case 'transfer':
    case 'designate': {
      handover = action !== 'invite';
      permitted(target && !same(target,actor) && input.membershipId === target.membershipId);
      if (action === 'invite') {
        permitted(manager && !same(target,state.lead) && validRole(role) && (role !== 'manager' || lead) && !member(target)
          && !state.pending.some(i => valid(i) && same(i.to,target)));
      } else {
        permitted(action === 'transfer' ? lead : recover);
        state.pending = state.pending.filter(i => i.kind === 'invite' && !same(i.to,target));
      }
      state.pending.push({kind:action,role:handover?'manager':role,from:principal(actor),
        version:actor.version,ownerEpoch:actor.proof.versions["project.owner"],to,id:input.operationId});
      break;
    }
    case 'change':
    case 'remove': {
      permitted(manager && target && target.membershipId === input.membershipId && oldRole
        && !same(target,actor) && !same(target,state.lead)
        && (lead || (oldRole !== 'manager' && role !== 'manager')));
      if (action === 'change') {
        permitted(validRole(role));
        member(target).role = role;
      } else {
        state.members = state.members.filter(m => !same(m,target));
        handover = state.pending.some(i => same(i.to,target) && i.kind !== 'invite');
        state.pending = state.pending.filter(i => !same(i.to,target) && !same(i.from,target));
      }
      break;
    }
    case 'accept':
    case 'decline':
    case 'withdraw':
      permitted(pending && valid(pending));
      handover = pending.kind !== 'invite';
      to = pending.to;
      permitted(action === 'withdraw' ? same(pending.from,actor) || (!handover && lead) : same(to,actor));
      state.pending = state.pending.filter(i => i !== pending);
      if (action === 'accept') {
        if (handover) appoint(to);
        else {
          permitted(!member(to));
          state.members.push({...to,role:pending.role});
        }
      }
      break;
    case 'reinstate':
      permitted(actor.role === 'OWNER' && suspended && input.confirm === true);
      handover = true;
      to = principal(state.lead);
      state.pending = state.pending.filter(i => i.kind === 'invite' && !same(i.to,to));
      if (same(actor,to)) appoint(to);
      else state.pending.push({kind:action,role:'manager',from:principal(actor),version:actor.version,
        ownerEpoch:actor.proof.versions['project.owner'],to,id:input.operationId});
      break;
    case 'takeover':
      permitted(recover && input.confirm === true);
      handover = true;
      to = principal(actor);
      appoint(to);
      break;
    case 'template':
      permitted(actor.canTemplate && manager);
      break;
    case 'assistant':
      permitted(lead && typeof input.enabled === 'boolean');
      state.assistant = input.enabled;
      state.assistantEpoch = input.revision + 1;
      break;
    default: throw new Error('DENIED');
  }
  state.members = state.members.filter(m => active(m));
  state.pending = state.pending.filter(permissions(state,rows,actor).valid);
  return {before, to, oldRole, newRole:to && member(to)?.role, lead:state.lead, handover,
    kind:pending?.kind ?? action, enabled:state.assistant};
}

async function inbox(db, actor, rows) {
  const {space,userId,membershipId} = actor;
  const invitations = await db.prepare(`SELECT a.project AS projectId,a.revision,a.state
    FROM team_project_access a JOIN team_live_projects p ON p.space=a.space AND p.project=a.project
    WHERE a.space=? AND EXISTS(SELECT 1 FROM json_each(a.state,'$.pending') i
      WHERE i.value->>'$.to.userId'=? AND i.value->>'$.to.membershipId'=?)`).bind(space,userId,membershipId).all();
  const pending = invitations.results.flatMap(({projectId,revision,state}) => {
    const data = JSON.parse(state);
    return data.pending.filter(i => same(i.to,actor) && permissions(data,rows,actor).valid(i))
      .map(i => ({projectId,revision,id:i.id,kind:i.kind,role:i.role,from:i.from.userId}));
  });
  const notices = await db.prepare(`SELECT a.id,a.project AS projectId,a.actor,a.action,a.created_at AS createdAt,
      a.detail->>'$.to.userId' AS target,a.detail->>'$.lead.userId' AS lead,a.detail->>'kind' AS kind
    FROM team_project_inbox n JOIN team_project_audit a ON a.id=n.event
    JOIN team_live_projects p ON p.space=a.space AND p.project=a.project
    WHERE a.space=?1 AND n.user_id=?2 AND n.membership=?3 AND (?4=1 OR EXISTS
      (SELECT 1 FROM team_project_grants g WHERE g.space=a.space AND g.project=a.project AND g.user_id=?2 AND g.membership=?3))
    ORDER BY n.event DESC LIMIT 50`).bind(space,userId,membershipId,Number(actor.role==='OWNER')).all();
  return {pending,notices:notices.results};
}

async function serve(env, origin, bearer, actor, input) {
  const db = env.DB;
  const {space,userId} = actor;
  const {action,projectId,operationId,revision} = input;
  const rows = await directory(origin,bearer,actor);
  if (action === 'inbox') return inbox(db,actor,rows);
  const record = await db.prepare(`SELECT revision,state FROM team_project_access a
    WHERE space=? AND project=? AND EXISTS(SELECT 1 FROM team_live_projects p WHERE p.space=a.space AND p.project=a.project)`)
    .bind(space,projectId).first();
  if (!record) return {error:'denied'};
  const state = JSON.parse(record.state);
  const {member,active,valid,manager,vacant,recover,suspended,lead} = permissions(state,rows,actor);
  // Internal only. The public sharing route never accepts this action.
  if (action === 'material') {
    permitted(member(actor) || actor.role==='OWNER');
    const {source}=input;
    if (source === 'discussion') {
      permitted(state.assistant === true && !vacant && member(state.lead)?.role==='manager');
      const through=input.through===null ? Number.MAX_SAFE_INTEGER : Number(input.through);
      permitted(Number.isSafeInteger(through) && through>0);
      const page=await db.prepare(`SELECT m.body,m.sequence FROM im_rooms r JOIN im_messages m ON m.room_id=r.id
        WHERE r.tenant_id=? AND r.catalog_space=? AND r.project_id=? AND r.archived_at IS NULL
          AND m.sequence<=? AND m.retracted_at IS NULL AND m.shared_message_id IS NULL ORDER BY m.sequence DESC LIMIT 50`)
        .bind(actor.tenant,space,projectId,through).all();
      return {source,epoch:state.assistantEpoch,through:page.results[0]?.sequence,
        sequences:page.results.map(m=>m.sequence),items:page.results.map(m=>m.body).reverse()};
    }
    permitted(source==='guidance');
    const page=await db.prepare(`SELECT g.value->>'content' AS content,h.revision FROM sync_heads h
      JOIN sync_events e ON h.revision=e.revision AND h.space=e.space AND h.namespace=e.namespace AND h.key=e.key,
      json_each(e.value,'$.entries') g WHERE h.space=? AND h.namespace=? AND h.key=?
      AND h.deleted_at IS NULL AND h.purged_at IS NULL AND g.value->>'active'=1 AND g.value->>'project_id'=?
      ORDER BY g.value->>'position',g.value->>'guidance_id'`)
      .bind(space,'["system.project-guidance","guidance"]',JSON.stringify([projectId,'project_guidance',projectId]),projectId).all();
    return {source,revision:page.results[0]?.revision,items:page.results.map(g=>g.content)};
  }
  if (action === 'show') {
    permitted(member(actor) || actor.role === 'OWNER');
    return {revision:record.revision,lead:state.lead.userId,vacant,recover,manager,responsible:lead,
      discussion:!vacant && !suspended && state.assistant===true,reinstate:suspended && actor.role==='OWNER',me:userId,assistant:lead && state.assistant === true,canTemplate: manager && actor.canTemplate,
      directory:[...rows.values()].filter(p => manager || recover || same(p,state.lead) || member(p) || p.role==='OWNER'),
      members:state.members.filter(active),pending:state.pending.filter(i => valid(i) &&
        (manager || recover || same(i.from,actor) || same(i.to,actor)))};
  }
  permitted(text(operationId) && Number.isSafeInteger(revision));
  const previous = await db.prepare('SELECT project,action,detail,result FROM team_project_audit WHERE space=? AND actor=? AND operation=?')
    .bind(space,userId,operationId).first();
  const request = JSON.stringify([actor.membershipId,projectId,action,revision,input.userId,input.membershipId,input.role,input.invitationId,input.enabled,input.confirm]);
  if (previous) return JSON.parse(previous.detail).request === request && previous.result === 'success' ? {accepted:true} : {error:'conflict'};
  const audit = (result, detail) => db.prepare(`INSERT INTO team_project_audit(space,project,actor,operation,action,detail,result)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(space,projectId,userId,operationId,action,JSON.stringify({...detail,request}),result);
  const before = principal(state.lead);
  const answering = ['accept','decline','withdraw'].includes(action);
  const offer = answering ? state.pending.find(i => i.id === input.invitationId) : undefined;
  // Keep the original target and lead of a superseded offer for failed, late replies.
  const historic = answering && !offer && text(input.invitationId) ? await db.prepare(
    "SELECT detail FROM team_project_audit WHERE space=? AND project=? AND operation=? AND action IN ('designate','transfer','reinstate','invite') AND result='success' AND detail->>'$.to.userId'=? AND detail->>'$.to.membershipId'=? ORDER BY id DESC LIMIT 1"
  ).bind(space,projectId,input.invitationId,userId,actor.membershipId).first() : null;
  const earlier = historic && JSON.parse(historic.detail);
  const fail = async error => {
    const target = offer?.to.userId ?? (action==='takeover' ? userId : action==='reinstate' ? before.userId : input.userId);
    await audit(error,{before:earlier?.before ?? before,target:earlier?.to.userId ?? target,kind:earlier?.kind ?? offer?.kind ?? action}).run();
    return {error};
  };
  if (!member(actor) && actor.role !== 'OWNER' && !state.pending.some(i => same(i.to,actor))) return earlier ? fail('denied') : {error:'denied'};
  if (revision !== record.revision) return fail('conflict');
  let detail;
  try { detail = transition(state,rows,actor,input); }
  catch (error) { if (error.message==='DENIED') return fail('denied'); throw error; }
  // A decision based on a previous directory page cannot outlive an ownership transfer.
  // Check the author again after loading the offer, and compare their recorded denial
  // counter in the very transaction which consumes it.
  const dependsOnOwner = ['designate','reinstate'].includes(offer?.kind) && action === 'accept';
  const owner = dependsOnOwner ? offer.from : actor;
  const ownerGuard = detail.handover && (dependsOnOwner || action === 'reinstate' || action === 'takeover' || action === 'designate');
  if (detail.handover || action === 'accept' || action === 'invite') {
    const latest = await directory(origin,bearer,actor);
    if (JSON.stringify([...latest]) !== JSON.stringify([...rows])) return fail('conflict');
  }
  const recipients = detail.handover ? [...state.members,...[...rows.values()].filter(m => m.role==='OWNER')] : [];
  const guard = db.prepare('INSERT INTO team_access_guard(proof) VALUES(?)').bind(JSON.stringify(actor.proof));
  const check = db.prepare(`INSERT INTO team_project_cas(ok) SELECT EXISTS(
    SELECT 1 FROM team_project_access a JOIN team_live_projects p ON p.space=a.space AND p.project=a.project
    WHERE a.space=? AND a.project=? AND a.revision=?)`).bind(space,projectId,revision);
  const update = db.prepare('UPDATE team_project_access SET state=?,revision=revision+1 WHERE space=? AND project=?')
    .bind(JSON.stringify(state),space,projectId);
  const notify = db.prepare(`INSERT OR IGNORE INTO team_project_inbox(event,user_id,membership)
    SELECT a.id,p.value->>'userId',p.value->>'membershipId' FROM team_project_audit a,json_each(?) p
    WHERE a.space=? AND a.actor=? AND a.operation=? AND a.result='success'`)
    .bind(JSON.stringify(recipients),space,userId,operationId);
  try {
    const checks = [guard,check];
    if (ownerGuard) checks.push(db.prepare(`INSERT INTO team_project_cas(ok) SELECT NOT EXISTS(
      SELECT 1 FROM team_revocations WHERE space=? AND user_id=? AND scope='project.owner'
        AND (denied=1 OR version<>?))`).bind(space,owner.userId,dependsOnOwner ? offer.ownerEpoch : actor.proof.versions['project.owner']));
    if (action === 'template') checks.push(db.prepare(
      "INSERT INTO team_project_template(space,revision,plugins) SELECT space,1,json_extract(value,'$.plugins') FROM team_live_projects WHERE space=? AND project=? ON CONFLICT(space) DO UPDATE SET revision=revision+1,plugins=excluded.plugins"
    ).bind(space,projectId));
    await db.batch([...checks,update,audit('success',detail),
      db.prepare('INSERT INTO team_project_cas(ok) VALUES(changes()=1)'),notify]);
  } catch (error) {
    if (String(error).includes('TEAM_PROJECT_CONFLICT') || String(error).includes('TEAM_ACCESS_CHANGED')) return fail('conflict');
    throw error;
  }
  return {accepted:true};
}

export async function projectSharing(env, origin, bearer, identity, payload) {
  try {
    return JSON.stringify(await serve(env,origin,bearer,JSON.parse(identity),JSON.parse(payload)));
  } catch (error) {
    if (error.message === 'DENIED') return '{"error":"denied"}';
    throw error;
  }
}
