import {realpathSync} from 'node:fs';
import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';

// One Host process may use separate SQLite connections for UI and sync; the guard is bound to the actual Home.
const active=new Set<string>();
const errors=defineErrorCodes('host',{sync_execution_busy:'unavailable'});
const projectKey=(home:string,project:string)=>JSON.stringify([realpathSync(home),project]);
/** A lifecycle reservation blocks new work until the final catalog transaction has settled. */
export function assertPassiveProjectAvailable(home:string,project:string):void {
 if(active.has(projectKey(home,project)))throw errors.sync_execution_busy('项目生命周期正在变更，暂不能开始新的操作',undefined, {sync_waiting:true});
}
export async function withPassiveProjectChange<T>(home:string,project:string,run:()=>Promise<T>):Promise<T> {
 const id=projectKey(home,project);
 if(active.has(id))throw errors.sync_execution_busy('本机操作尚未结束，原内容已保留',undefined, {sync_waiting:true});
 active.add(id);
 try{return await run();}finally{active.delete(id);}
}
