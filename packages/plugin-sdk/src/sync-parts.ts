import type {SyncBlobReader} from '@molis-ai/molis-work-contracts/platform/sync-transport';

/** Run up to four parts at once, refilling each slot as soon as it becomes free. */
export async function transferSyncParts(
  count: number,
  transfer: (part: number, signal: AbortSignal) => Promise<void>,
  parent?: AbortSignal,
): Promise<void> {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
  let next = 0;

  async function worker() {
    while (!signal.aborted && next < count) {
      try {
        await transfer(next++, signal);
      } catch (error) {
        controller.abort(error);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(4, count) }, worker));
  signal.throwIfAborted();
}

/** Preserve the attachment reader through an owner scope without weakening its deferred checks. */
export function guardSyncBlobReader(reader:SyncBlobReader,authorize:()=>void):SyncBlobReader{
  const guarded:SyncBlobReader=async reference=>{
    authorize();
    const bytes=await reader(reference);
    authorize();
    return bytes;
  };
  const stage=reader.stage;
  if(stage)guarded.stage=async(reference,install)=>{
    authorize();
    await stage.call(reader,reference,async(parts,authorizeTransfer)=>{
      const check=()=>{authorizeTransfer();authorize();};
      const guardedParts=async function*(){
        for await(const bytes of parts){check();yield bytes;}
        check();
      };
      check();
      await install(guardedParts(),check);
      check();
    });
    authorize();
  };
  return guarded;
}
