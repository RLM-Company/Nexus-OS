/** WARP: independent, read-only work in bounded batches. No model calls. */
export const WARP_READ_CONCURRENCY = 3;
export type ReadOutcome = PromiseSettledResult<string>;

/**
 * Contiguous prefix only: preserve the existing ranked order and stop before
 * a skipped/reused candidate or a second page on the same host.
 * Reserve no more slots than the remaining successful-source budget.
 */
export function planWarpBatch<T extends {url:string}>(candidates: readonly T[], start:number,
  remaining:number, eligible:(candidate:T)=>boolean, concurrency=WARP_READ_CONCURRENCY):T[] {
  const count=Math.max(0,Math.min(WARP_READ_CONCURRENCY,concurrency,remaining));
  const result:T[]=[];
  const hosts=new Set<string>();
  for(let i=start;i<candidates.length&&result.length<count;i++){
    const candidate=candidates[i]!;
    if(!eligible(candidate))break;
    const host=new URL(candidate.url).hostname.toLowerCase();
    if(hosts.has(host))break;
    hosts.add(host);result.push(candidate);
  }
  return result;
}

/** All started requests drain before return, even if a sibling fails. */
export async function readWarpBatch<T extends {url:string}>(batch:readonly T[],
  read:(candidate:T)=>Promise<string>, signal:AbortSignal):Promise<Map<string,ReadOutcome>> {
  signal.throwIfAborted();
  if(batch.length>WARP_READ_CONCURRENCY)throw Error("WARP_READ_LIMIT");
  const results=await Promise.allSettled(batch.map(async candidate=>{
    signal.throwIfAborted();
    return read(candidate);
  }));
  return new Map(batch.map((candidate,index)=>[candidate.url,results[index]!]));
}
