import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, createReadStream, createWriteStream, lstatSync, mkdirSync, openSync, realpathSync, renameSync, rmSync, writeFileSync, type ReadStream } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import type { SyncBlobReference, SyncBlobSource } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { artifactErrors } from "./errors.js";
import type { ProjectDataDeclaration } from "@molis-ai/molis-work-contracts/modules/projects";
import type { HomeStoreDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";

/**
 * The 成果库's originals that are too big to sit in a version's record (onboarding limits, user 2026-10-22): one file per content
 * digest, per project, in the 成果库's own directory of the Home. An original up to this size stays inline in the version, as
 * `original_file.data_base64`; a bigger one is kept here and the version names it by `sha256` and `size_bytes`. Both shapes are
 * current: which one a version has follows from the original's size, so no version is ever rewritten from one to the other.
 */
export const ARTIFACT_ORIGINAL_INLINE_MAX_BYTES = 6_000_000;

/** This store in the Home's store registry: `artifacts/projects/<project>/originals/<sha256>`. */
export const ARTIFACTS_HOME_STORE: HomeStoreDeclaration = { path: "artifacts" };

/**
 * What the 成果库 keeps in the Home for a project, for the project's deletion: the project's directory of originals. It is the
 * module's, like Functions' and Characters' data, so the Host names this owner itself (PG-024); it works on the files, so any
 * process on the Home can run it, and it is idempotent.
 */
export const artifactsProjectData: ProjectDataDeclaration = {
  label: { key: "workbench.project-deletion.artifact-originals" },
  purge: (home, projectId) => rm(projectDirectory(home, projectId), { recursive: true, force: true }),
};

/** An original kept in the store, as a version names it. */
export interface StoredArtifactOriginal { sha256: string; size_bytes: number }

const DIGEST = /^[0-9a-f]{64}$/u;

function projectSegment(projectId: string): string {
  if (!projectId) throw new Error("project id required");
  return encodeURIComponent(projectId).replaceAll(".", "%2E");
}

function projectDirectory(home: string, projectId: string): string {
  return join(home, ARTIFACTS_HOME_STORE.path, "projects", projectSegment(projectId));
}

/** Where a stored original is; only a well-formed digest names one (never a path a caller wrote). */
export function artifactOriginalPath(home: string, projectId: string, sha256: string): string {
  if (!DIGEST.test(sha256)) throw new Error("invalid original digest");
  return join(projectDirectory(home, projectId), "originals", sha256);
}

/**
 * Copies a file into the project's store under its digest, streaming (no size limit, no whole file in memory). The same bytes
 * imported twice are one file. The source is the Host's: a file the person gave its entry (`ActionCallContext.original_file`).
 */
export async function storeArtifactOriginal(home: string, projectId: string, sourcePath: string, signal?: AbortSignal): Promise<StoredArtifactOriginal> {
  const directory = join(projectDirectory(home, projectId), "originals");
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, `.incoming-${randomUUID()}`);
  const hash = createHash("sha256");
  let size = 0;
  try {
    await pipeline(createReadStream(sourcePath), new Transform({ transform(chunk: Buffer, _encoding, done) { hash.update(chunk); size += chunk.length; done(null, chunk); } }),
      createWriteStream(temporary, { flags: "wx" }), ...signal ? [{ signal }] : []);
    const sha256 = hash.digest("hex");
    await rename(temporary, join(directory, sha256));
    return { sha256, size_bytes: size };
  } finally { await rm(temporary, { force: true }); }
}

/**
 * A stored original to send on, as a stream (any size, never whole in memory), or null when the store no longer has it as the version
 * names it (the version then says its file is missing).
 */
export async function openArtifactOriginal(home: string, projectId: string, original: StoredArtifactOriginal): Promise<ReadStream | null> {
  const handle = await open(artifactOriginalPath(home, projectId, original.sha256), "r").catch(() => null);
  if (!handle) return null;
  if ((await handle.stat()).size !== original.size_bytes) { await handle.close(); return null; }
  return handle.createReadStream();
}

/** Only owner paths derived from the active Home, project and content digest participate in sync. */
function syncOriginalDirectory(home:string,projectId:string,create:boolean){
  let path=realpathSync(home);
  for(const segment of [ARTIFACTS_HOME_STORE.path,'projects',projectSegment(projectId),'originals']){
    path=join(path,segment);
    if(create)try{mkdirSync(path,{mode:0o700});}
    catch(error){if(!(error instanceof Error&&'code' in error&&error.code==='EEXIST'))throw error;}
    const stat=lstatSync(path,{throwIfNoEntry:false});
    if(!stat)return null;
    if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(path)!==path){
      throw artifactErrors['artifacts.artifact.scope_invalid']('成果同步原件目录不在当前空间内');
    }
  }
  return path;
}

export function artifactOriginalSource(home:string,projectId:string,ref:SyncBlobReference,authorize:()=>void):SyncBlobSource {
  return {
    ...ref,
    async readPart(offset,length,signal){
      authorize();signal?.throwIfAborted();
      const directory=syncOriginalDirectory(home,projectId,false);
      const unavailable=()=>artifactErrors['artifacts.artifact.not_found']('成果原件暂不可读');
      if(!directory||!DIGEST.test(ref.digest))throw unavailable();
      const handle=await open(join(directory,ref.digest),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK).catch(()=>{throw unavailable();});
      try{
        authorize();signal?.throwIfAborted();
        const stat=await handle.stat();
        const current=syncOriginalDirectory(home,projectId,false);
        const named=current===directory?lstatSync(join(directory,ref.digest),{throwIfNoEntry:false}):null;
        if(!stat.isFile()||stat.size!==ref.size||!named?.isFile()||named.dev!==stat.dev||named.ino!==stat.ino)throw unavailable();
        const data=Buffer.allocUnsafe(length);
        for(let read=0;read<length;){
          authorize();signal?.throwIfAborted();
          const {bytesRead}=await handle.read(data,read,length-read,offset+read);
          if(!bytesRead)throw unavailable();
          read+=bytesRead;
        }
        authorize();signal?.throwIfAborted();
        return data;
      }finally{await handle.close();}
    },
  };
}

/** The verified content becomes visible only after its same-directory temporary copy is complete. */
export async function deliverSyncedArtifactOriginal(home:string,projectId:string,ref:SyncBlobReference,parts:AsyncIterable<Uint8Array>,authorize:()=>void){
  authorize();
  if(!DIGEST.test(ref.digest))throw artifactErrors['artifacts.artifact.content_invalid']('成果同步附件引用无效');
  const directory=syncOriginalDirectory(home,projectId,true)!;
  const initial=lstatSync(directory);
  const temporary=join(directory,'.sync-incoming-'+randomUUID());
  const sameDirectory=()=>{
    try{
      const current=syncOriginalDirectory(home,projectId,false);
      if(current!==directory)return false;
      const actual=lstatSync(directory);
      return actual.dev===initial.dev&&actual.ino===initial.ino;
    }catch{return false;}
  };
  const fd=openSync(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  const hash=createHash('sha256');
  let size=0;
  try{
    try{
      for await(const bytes of parts){
        authorize();
        size+=bytes.byteLength;
        if(size>ref.size)throw artifactErrors['artifacts.artifact.hash_mismatch']('成果同步附件校验失败');
        hash.update(bytes);
        writeFileSync(fd,bytes);
      }
    }finally{closeSync(fd);}
    if(size!==ref.size||hash.digest('hex')!==ref.digest)throw artifactErrors['artifacts.artifact.hash_mismatch']('成果同步附件校验失败');
    if(!sameDirectory())throw artifactErrors['artifacts.artifact.scope_invalid']('成果同步原件目录已变更');
    authorize();
    renameSync(temporary,join(directory,ref.digest));
  }finally{
    if(sameDirectory())rmSync(temporary,{force:true});
  }
}
