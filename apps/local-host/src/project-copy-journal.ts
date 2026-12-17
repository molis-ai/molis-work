import {mkdirSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createAtomicFileDocument,readStorageSpace} from '@molis-ai/molis-work-storage';
import {createProjectCopyJournal} from '@molis-ai/molis-work-service-placement';
import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';

const errors=defineErrorCodes('host',{copy_space_refused:'forbidden'});
/** Trusted target Home composition, without starting a Host, Runtime or sync loop. */
export function openProjectCopyJournal(home:string,targetSpaceId:string,authorize:()=>void){
 const root=resolve(home),directory=join(root,'placement');let opened=false;
 const check=()=>{authorize();const space=readStorageSpace(root);if(space?.kind!=='personal'||space.spaceId!==targetSpaceId)throw errors.copy_space_refused("Copy target is outside the current personal space", { key: "common.error.forbidden" });if(opened){try{const stat=lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(directory)!==join(realpathSync(root),'placement'))throw errors.copy_space_refused("Copy receipt directory changed", { key: "common.error.forbidden" });}catch{throw errors.copy_space_refused("Copy receipt directory changed", { key: "common.error.forbidden" });}}};
 check();
 try{const stat=lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink())throw errors.copy_space_refused("Invalid copy receipt directory", { key: "common.error.forbidden" });}catch(error){if(error&&typeof error==='object'&&'code' in error&&error.code==='ENOENT'){check();mkdirSync(directory,{mode:0o700});}else throw error;}
 if(realpathSync(directory)!==join(realpathSync(root),'placement'))throw errors.copy_space_refused("Copy receipts are outside the target space", { key: "common.error.forbidden" });
 opened=true;
 const storage=createAtomicFileDocument(join(directory,'project-copies.json'),check);return createProjectCopyJournal(storage,targetSpaceId,check);
}

/** Open the copy journal read-only if it already exists on disk; never creates directories. */
function readExistingProjectCopyJournal(home: string, targetSpaceId: string, authorize: () => void) {
  const root = resolve(home);
  const directory = join(root, 'placement');
  const file = join(directory, 'project-copies.json');
  const check = () => {
    authorize();
    const space = readStorageSpace(root);
    if (space?.kind !== 'personal' || space.spaceId !== targetSpaceId) {
      throw errors.copy_space_refused("Copy target is outside the current personal space", { key: "common.error.forbidden" });
    }
  };
  check();
  let dirStat;
  try {
    dirStat = lstatSync(directory);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || realpathSync(directory) !== join(realpathSync(root), 'placement')) {
    throw errors.copy_space_refused("Invalid copy receipt directory", { key: "common.error.forbidden" });
  }
  try {
    lstatSync(file);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  return createProjectCopyJournal(createAtomicFileDocument(file, check), targetSpaceId, check);
}

/** Read-only lookup of one copy operation receipt without creating directories on a fresh target Home. */
export function readProjectCopyReceipt(home: string, targetSpaceId: string, operationId: string, authorize: () => void) {
  return readExistingProjectCopyJournal(home, targetSpaceId, authorize)?.get(operationId) ?? null;
}

/** Read-only lookup of target project IDs belonging to incomplete local-to-personal copies (never creates directories). */
export function readUnpublishedCopyProjectIds(home: string, targetSpaceId: string, authorize: () => void): ReadonlySet<string> {
  const journal = readExistingProjectCopyJournal(home, targetSpaceId, authorize);
  const unpublished = new Set<string>();
  if (!journal) return unpublished;
  for (const receipt of journal.list()) {
    if (receipt.state === 'complete') continue;
    const published = new Set(receipt.published);
    for (const project of receipt.plan.projects) {
      if (!published.has(project.targetId)) {
        unpublished.add(project.targetId);
      }
    }
  }
  return unpublished;
}
