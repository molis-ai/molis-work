// A project enablement can make a staged copy restorable. The current team's sync
// service rechecks remote admission before opening an owner or consuming any data.
const listeners=new Map<string,(project:string)=>void>();
export function watchTeamCopyEnablement(home:string,wake:(project:string)=>void){
  listeners.set(home,wake);
  return ()=>{if(listeners.get(home)===wake)listeners.delete(home);};
}
export function notifyTeamCopyEnablement(home:string|undefined,project:string){
  if(home)listeners.get(home)?.(project);
}
