import test from 'node:test';
import assert from 'node:assert/strict';
import {requireOkxGoal,requireOwnedSourceGoal,reconcileOkxSources} from '../host/source-access.mjs';
const who={userId:'u_one'},goalId='g_one';
const goal=()=>({goal:{id:goalId,userId:who.userId,status:'active',currentRevision:3},
  revision:{goalId,userId:who.userId,status:'active',revision:3},dataSources:[{provider:'okx',status:'recommended'}]});
test('source connection requires the current owned active goal and its trusted recommendation',()=>{
  requireOkxGoal(goal(),who,goalId);
  for(const alter of [d=>d.goal.userId='u_other',d=>d.goal.id='g_other',d=>d.goal.status='paused',d=>d.revision.revision=2,
    d=>d.revision.userId='u_other',d=>d.dataSources=[],d=>d.dataSources[0].status='connected']) {
    const detail=goal();alter(detail);assert.throws(()=>requireOkxGoal(detail,who,goalId),/无法连接/);
  }
});

test('revocation clears only a current owned connection and never trusts historical sync alone',async()=>{
  const old=goal();old.dataSources=[];
  const page={items:[{kind:'goal_updated',goalId,payload:{snapshot:old}}]};
  let current=goal(),cleared=[];
  const deps={status:async()=>({state:'connected'}),readGoal:async()=>current,disconnect:async(id,revokeIf)=>{if(await revokeIf())cleared.push(id);},isCurrent:()=>true};
  await reconcileOkxSources(page,who,deps);assert.deepEqual(cleared,[]);
  current.dataSources=[];
  await reconcileOkxSources(page,who,deps);assert.deepEqual(cleared,[goalId]);
  cleared=[];current=goal();current.goal.status='archived';
  await reconcileOkxSources(page,who,deps);assert.deepEqual(cleared,[goalId]);
  assert.doesNotThrow(()=>requireOwnedSourceGoal(current,who,goalId));
  current.goal.userId='u_other';
  assert.throws(()=>requireOwnedSourceGoal(current,who,goalId));
  cleared=[];await assert.rejects(reconcileOkxSources(page,who,deps));assert.deepEqual(cleared,[]);
  await reconcileOkxSources(page,who,{...deps,isCurrent:()=>false});assert.deepEqual(cleared,[]);
});

// 上游返回的形状不可信：读不出结论时一律不吊销，畸形项也不许把 /sync 打成 400。
test('an unreadable goal answer never revokes a live connection and malformed items are skipped',async()=>{
  const old=goal();old.dataSources=[];
  const page={items:[{kind:'goal_updated',goalId,payload:{snapshot:old}}]};
  const deps=()=>({status:async()=>({state:'connected'}),disconnect:async(id,revokeIf)=>{if(await revokeIf())cleared.push(id);},isCurrent:()=>true});
  let cleared=[];
  // dataSources 不是数组：requireOkxGoal 抛 TypeError，而不是它唯一会抛的 403。
  for(const dataSources of [{},'none',42]) {
    cleared=[];
    await reconcileOkxSources(page,who,{...deps(),readGoal:async()=>({...goal(),dataSources})});
    assert.deepEqual(cleared,[],`dataSources=${JSON.stringify(dataSources)} 不应吊销`);
  }
  // 数组里含 null 元素：不能抛 TypeError；它不含 OKX 推荐，按 403 拒绝即可。
  cleared=[];
  await assert.doesNotReject(reconcileOkxSources(page,who,{...deps(),readGoal:async()=>({...goal(),dataSources:[null]})}));
  assert.deepEqual(cleared,[goalId]);
  // items 里含 null：整页跳过，不抛。
  cleared=[];
  await assert.doesNotReject(reconcileOkxSources({items:[null,undefined,{kind:'other'}]},who,{...deps(),readGoal:async()=>goal()}));
  assert.deepEqual(cleared,[]);
  // 对照：真正的 403 拒绝仍然吊销。
  cleared=[];
  await reconcileOkxSources(page,who,{...deps(),readGoal:async()=>{const d=goal();d.dataSources=[];return d;}});
  assert.deepEqual(cleared,[goalId]);
});
