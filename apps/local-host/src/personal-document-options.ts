import type { PluginOwnerFilesDeclaration } from '@molis-ai/molis-work-contracts/platform/plugin';
import {syncDocumentFiles} from './sync-document-files.js';
import path from 'node:path';
import { lstatSync, existsSync, realpathSync } from 'node:fs';
import { createAtomicFileDocument, ensureOwnerFilesBase, ensureStorageSpace } from '@molis-ai/molis-work-storage';
import { defineErrorCodes } from '@molis-ai/molis-work-contracts/platform/actions';

const errors=defineErrorCodes('host',{sync_document_path:'invalid'});
/**
 * Trusted catalog supplies a fixed document relative to the plugin's own folder, `<Home>/plugin-files/<plugin_uuid>/` (S-64), never an HTTP path
 * or network value. `root` is that folder, the one the binding's `open` receives.
 */
export function personalDocumentOptions(home:string,pluginUuid:string,relative:string,authorize:()=>void=()=>{},files?:{declaration:PluginOwnerFilesDeclaration;read():void;write():void}){
  const space=ensureStorageSpace(home);if(space.kind!=='personal')return undefined;
  const root=ensureOwnerFilesBase(realpathSync(home),pluginUuid),filename=path.resolve(root,relative);
  if(!filename.startsWith(root+path.sep)||relative.includes('\\')||relative.split('/').some(part=>!part||part==='.'||part==='..'))throw errors.sync_document_path('Sync document outside the current space', { key: 'common.error.invalid' });
  const check=()=>{
    authorize();let current=root;
    for(const part of relative.split('/')){current=path.join(current,part);if(existsSync(current)&&lstatSync(current).isSymbolicLink())throw errors.sync_document_path('Sync document path contains a symlink', { key: 'common.error.invalid' });}
  };
  return {root,spaceId:space.spaceId,authorize:check,storage:{...createAtomicFileDocument(filename,check),...(files?{files:syncDocumentFiles(root,files.declaration,()=>{check();files.read();},()=>{check();files.write();})}:{})}};
}
