import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { actionErrorFromResponse } from '@molis-ai/molis-work-plugin-sdk';
import { readPersonalNativeSession } from './personal-native-session.js';
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from './web-control-token.js';
import { modelUncertainDelivery, postToResidentHost, residentHostOrigin, type UncertainDelivery } from './resident-host-request.js';
import { cliText } from '@molis-ai/molis-work-app-cli';
import { probeMcpResident } from './mcp-resident-health.js';
import { ACTION_GATEWAY_PATH } from './action-gateway.js';

export interface ResidentAccountConnection { homeDirectory:string; controlToken:string; installation:boolean }

/** What a person at the command line is told when the account connection left and its result is unknown. */
export const cliAccountUncertain: UncertainDelivery = stage => cliText(stage === 'interrupted' ? 'workbench.cli.account-connect-interrupted' : 'workbench.cli.account-connect-incomplete');
/** The same for the MCP process, whose reply the model reads. */
export const modelAccountUncertain = modelUncertainDelivery('Reconnect the current account explicitly.');

/** A new OS process explicitly attaches to the installation owner's current account once; never follows later switches. */
export async function connectResidentAccount(homeDirectory:string,address:string,uncertain:UncertainDelivery,signal: AbortSignal = new AbortController().signal, requireInstallation=false):Promise<ResidentAccountConnection> {
 const origin=residentHostOrigin(address);signal.throwIfAborted();
 let nativeSession:string|undefined;
 try{nativeSession=readPersonalNativeSession(homeDirectory);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 if(requireInstallation&&!nativeSession)throw new ActionError('actions.forbidden', 'Missing installation credential', { text_key: 'workbench.mcp-access.error.installation-credential' });
 let controlToken:string;
 try{controlToken=(await readFile(path.join(homeDirectory,WEB_CONTROL_TOKEN_RELATIVE_PATH),{encoding:'utf8',signal})).trim();}
 catch{signal.throwIfAborted();throw new ActionError('actions.service_unavailable', 'No resident service for this Home', { text_key: 'common.error.unavailable' });}
 // A directly selected Home already has its scope. Only an installation owns the native capability and may choose an account.
 if(!nativeSession)return {homeDirectory,controlToken,installation:false};
 const health=await probeMcpResident(homeDirectory,origin,signal);
 if(health!=='ready')throw new ActionError('actions.service_unavailable', 'Workbench is not running or signed in', { text_key: 'workbench.mcp-access.error.sign-in' });
 const answer=await postToResidentHost({origin,homeDirectory,controlToken,nativeSession,path:ACTION_GATEWAY_PATH,body:{operation:'account.connect'},signal,uncertain});
 if(!answer)throw new ActionError('actions.service_unavailable', 'Installation is not connected', { text_key: 'common.error.connection-required' });
 if(!answer.ok)throw actionErrorFromResponse(answer.status,answer.body);
 const {homeDirectory:target,controlToken:credential}=answer.body;
 if(typeof target!=='string'||!path.isAbsolute(target)||typeof credential!=='string'||credential.length<32||credential.length>512||/[\r\n\0]/.test(credential))throw new ActionError('actions.transport_invalid', 'Invalid account connection response', { text_key: 'common.error.invalid' });
 return {homeDirectory:target,controlToken:credential,installation:true};
}
