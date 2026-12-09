import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { TEAM_ID_HEADER } from '@molis-ai/molis-work-contracts/platform/storage';
import { inspectPluginProjectSchema } from '@molis-ai/molis-work-plugin-runtime';
import { partitionDatabasePath } from '@molis-ai/molis-work-module-projects';
import { LocalSqliteStorage, readDatabaseSpace, assertSqliteLibraryReady } from '@molis-ai/molis-work-storage';
import { builtinPluginByProjectKey } from './plugin-registry.js';
import { projectPluginSchemaInspector } from './plugin-library-inspection.js';
import type { ProjectCopySource } from '@molis-ai/molis-work-service-placement';
import { cloudServiceEndpoint } from './cloud-service-endpoint.js';
import type { PersonalAccountLease } from './personal-auth.js';

// The copy graph starts only at project owners. Home configuration, the personal partition,
// authorization databases and session stores are never sources, even when present on disk.
const privateNames = new Set([
  'appearance','promptoverrides','blueprints','judgmentrules','personsettings','shelf','memory','personalmemory',
  'externalsession','externalsessions','directorygrant','directorygrants','localdirectory','localdirectorygrants',
  'directorypermissions','credentials','credential','credentialref','apikey','apikeyref','accesstoken','refreshtoken',
  'secret','secretref','keychainref','password','privatekey','bearertoken','apikeys','credentialsref','tokenref',
  'localdirectorygrant','directorygrantid','grantref','personalmemories','personalpreferences','sessionid','externalsessionid','localpath','directorypath','workingdirectory','absolutepath',
]);
const normalized = (value:string) => value.replace(/[^a-z0-9]/gi,'').toLowerCase();
export const personalCopyOwner = (name:string) => privateNames.has(normalized(name.replace(/^system[.:]/i,'')));
const privateKind = (kind:string) => personalCopyOwner(kind.replace(/^system[.:]/i,'').split(':')[0]!);
const denied = () => new ActionError('actions.forbidden','复制内容引用了个人空间资产');

export function cleanTeamCopyValue(value:unknown, depth=0):unknown {
  if (depth>100) throw denied();
  if (Array.isArray(value)) return value.map(row=>cleanTeamCopyValue(row,depth+1));
  if (value && typeof value==='object') {
    const entries=Object.entries(value);
    for(const [key,item] of entries) {
      if (['scope','projectid','sourceprojectid','scopekind'].includes(normalized(key)) && item==='personal') throw denied();
      if (['owner','ownerid','pluginid','providerid','module','collectionid','kind','sourcetype'].includes(normalized(key))
        && typeof item==='string' && privateKind(item)) throw denied();
    }
    return Object.fromEntries(entries.filter(([key])=>!privateNames.has(normalized(key))).map(([key,item])=>{
      if (key==='source_refs_json') return [key,'[]'];
      if (key.endsWith('_json') && typeof item==='string' && item.trim()) {
        const parsed:unknown=JSON.parse(item);
        const filtered=cleanTeamCopyValue(parsed,depth+1);
        return [key,JSON.stringify(parsed)===JSON.stringify(filtered)?item:JSON.stringify(filtered)];
      }
      return [key,cleanTeamCopyValue(item,depth+1)];
    }));
  }
  if (typeof value==='string' && /^(?:file:|\/Users\/|\/home\/|[A-Za-z]:[\\/]|\/projects\/personal(?:[/?#]|$)|(?:system\.)?(?:shelf|personal_memory|external_session|directory_grant|credential):)/i.test(value)) throw denied();
  return value;
}

export function teamCopySources(sources:readonly ProjectCopySource[]):ProjectCopySource[] {
  return sources.filter(({ownerId})=>!personalCopyOwner(ownerId)).map(source=>({...source,owner:{...source.owner,
    references(asset) {
      const refs=source.owner.references(asset);
      if (refs.some(ref=>!ref.projectId || ref.projectId==='personal' || privateKind(ref.kind))) throw denied();
      return refs;
    },
    fork(asset,identity) {
      const target=source.owner.fork(asset,identity);
      return {...target,value:cleanTeamCopyValue(target.value)};
    },
  }}));
}

// A project may enable an empty plugin. Its membership can be copied without an object
// projection. If any declared store has saved data or cannot be inspected, require its owner.
export function hasUncopiedTeamContent(home:string,spaceId:string,project:string,plugin:string,check:()=>void):boolean {
  check();
  const manifest=builtinPluginByProjectKey(plugin)?.manifest;
  if (!manifest || manifest.owner_files || manifest.databases?.partition || manifest.databases?.home) return true;
  const declaration=manifest.databases?.project;
  if (!declaration) return true;
  const tables=inspectPluginProjectSchema(declaration,projectPluginSchemaInspector).tables;
  const path=partitionDatabasePath(home,project);
  assertSqliteLibraryReady(path);
  const file=new LocalSqliteStorage(path,{fileMustExist:true,readonly:true,journalMode:'preserve'});
  try {
    check();
    if (readDatabaseSpace(file.db)?.spaceId!==spaceId) throw denied();
    return tables.some(name=>{
      if (!file.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name)) return false;
      return !!file.db.prepare('SELECT 1 FROM "'+name.replaceAll('"','""')+'" LIMIT 1').get();
    });
  } finally { file.close();check(); }
}

export async function checkTeamCopyAccess(lease:PersonalAccountLease,teamId:string, bytes:number, plugins:boolean) {
  const origin=cloudServiceEndpoint();
  if (!origin) throw new ActionError('actions.unavailable','团队服务暂不可用');
  const token=await lease.accessToken();
  lease.assertCurrent();
  const response=await fetch(new URL('/v1/team/copy-access',origin),{method:'POST',redirect:'error',
    signal:AbortSignal.any([lease.signal,AbortSignal.timeout(15000)]),
    headers:{Authorization:'Bearer '+token,[TEAM_ID_HEADER]:teamId,'Content-Type':'application/json'},
    body:JSON.stringify({bytes,plugins})});
  const data=await response.json() as {teamId?:string;usedBytes:number;limitBytes:number};
  lease.assertCurrent();
  if (!response.ok || data.teamId!==teamId || !Number.isSafeInteger(data.usedBytes) || !Number.isSafeInteger(data.limitBytes)
    || data.usedBytes<0 || data.limitBytes<0 || bytes>data.limitBytes-data.usedBytes) throw new ActionError('actions.forbidden','当前团队没有复制权限或剩余空间不足');
  return {usedBytes:data.usedBytes,limitBytes:data.limitBytes};
}
