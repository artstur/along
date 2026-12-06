import {HostError} from './host-error.mjs';

export function requireOwnedSourceGoal(detail,who,goalId) {
  if(detail?.goal?.id!==goalId||detail.goal.userId!==who.userId) {
    throw new HostError('这个目标当前无法连接 OKX，请同步目标后重试',403);
  }
}
export function requireOkxGoal(detail,who,goalId) {
  requireOwnedSourceGoal(detail,who,goalId);
  const goal=detail?.goal,revision=detail?.revision;
  if(goal?.id!==goalId||goal.userId!==who.userId||goal.status!=='active'||
    revision?.goalId!==goalId||revision.userId!==who.userId||revision.status!=='active'||
    revision.revision!==goal.currentRevision||
    !detail?.dataSources?.some(source=>source?.provider==='okx'&&source.status==='recommended')) {
    throw new HostError('这个目标当前无法连接 OKX，请同步目标后重试',403);
  }
}

// Sync may replay historical snapshots: always re-read the current goal before revoking.
export async function reconcileOkxSources(page,who,{status,readGoal,disconnect,isCurrent}) {
  const candidates=new Set();
  for(const item of page?.items??[]) {
    const snapshot=item?.payload?.snapshot,goal=snapshot?.goal;
    if(item?.kind!=='goal_updated'||goal?.id!==item.goalId||goal.userId!==who.userId||
      !Array.isArray(snapshot.dataSources))continue;
    if(goal.status!=='active'||!snapshot.dataSources.some(s=>s?.provider==='okx'&&s.status==='recommended'))candidates.add(goal.id);
  }
  for(const goalId of candidates) {
    if(!isCurrent())return;
    if((await status(goalId)).state!=='connected')continue;
    // Run the current-goal lookup inside the connector's queue, so a reconnect
    // completes after revocation rather than being deleted by an older lookup.
    if(isCurrent())await disconnect(goalId,async()=>{
      const detail=await readGoal(goalId);
      requireOwnedSourceGoal(detail,who,goalId);
      // Only the intended 403 refusal means the goal no longer needs OKX. Any other failure is an
      // unreadable answer, and an unreadable answer must never revoke a live connection.
      try {requireOkxGoal(detail,who,goalId);return false;}
      catch(error) {return error instanceof HostError&&error.status===403?isCurrent():false;}
    });
  }
}
