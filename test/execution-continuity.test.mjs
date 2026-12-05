import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';
import {createEventWorkspace} from '../web/event-workspace.mjs';
import {requestCopy,cleanContinuity} from '../web/execution-continuity.mjs';
const config={userId:'u_continuity',baseURL:'https://localhost:4176',fingerprint:'a'.repeat(64),token:'b'.repeat(64)};
const snapshot={goal:{id:'g_continuity',domain:'custom',status:'active',currentRevision:1},revision:{goalId:'g_continuity',revision:1,title:'隔离验收',status:'active'},tasks:[{id:'t_continuity',goalId:'g_continuity',content:'调研结果',status:'open',currentRevision:1}]};
const base={seq:1,userId:config.userId,kind:'goal_updated',goalId:'g_continuity',payload:{snapshot}};
const result={result_id:'r_1',result_revision:'revision_1',goal_id:'g_continuity',task_id:'t_continuity',event_id:'answer_1',created_at:new Date(Date.now()-1800000).toISOString(),seen:false};
function harness({failSeen=false,legacy=false}={}) {
  installDomStub();const calls=[];let current='recoverable',revision='rev_1',seen=false,latest=result,requestId;
  window.AlongAgentBridge={request:async input=>{
    calls.push(input);const {path,body}=input;
    if(path==='/events'){requestId=body.event_id;return {status:'accepted',event_id:requestId};}
    if(path==='/sync/ack')return {};
    if(path==='/requests/status') {
      if(legacy)throw Error('404');
      return {version:1,items:body.event_ids.map(event_id=>({event_id,conversation_id:event_id,goal_id:'g_continuity',state:current,can_resume:current==='recoverable',reason_code:'worker_failed',revision,updated_at:new Date().toISOString()}))};
    }
    if(path==='/requests/resume'){assert.equal(body.event_id,requestId);assert.equal(body.revision,revision);current='queued';revision='rev_2';return {version:1};}
    if(path==='/results/status'){if(legacy)throw Error('404');return {version:1,items:[{...latest,seen}]};}
    if(path==='/results/seen'){if(failSeen)throw Error('offline');assert.equal(body.result_revision,latest.result_revision);seen=true;return {version:1,status:'seen'};}
    return {items:body.after_seq<1?[base]:[],remoteNotifications:false};
  }};
  const create=()=>createEventWorkspace({config,continuity:true});
  return {calls,create,setState:v=>current=v,setResult:v=>{latest=v;seen=false;},allowSeen:()=>failSeen=false};
}
test('accepted request reflects actual failure and resumes the same event without sending a second user message',async()=>{
  const h=harness(),w=h.create();await w.sync();await w.refreshContinuity();w.select('g_continuity');await w.submit('请安排');await w.sync();await w.refreshContinuity();
  assert.equal(w.view().awaiting,null);assert.equal(w.view().execution.state,'recoverable');assert.match(requestCopy(w.view().execution),/中断/);
  await Promise.all([w.resumeRequest(w.view().execution.event_id),w.resumeRequest(w.view().execution.event_id)]);
  assert.equal(h.calls.filter(r=>r.path==='/events').length,1);
  assert.equal(w.view().execution.state,'queued');w.dispose();
});
test('waiting input and stopped are not a spinning reply; legacy service retains existing behavior',async()=>{
  const h=harness(),w=h.create();await w.sync();await w.refreshContinuity();w.select('g_continuity');await w.submit('请安排');await w.sync();await w.refreshContinuity();
  for(const state of ['needs_input','stopped','superseded']){h.setState(state);await w.sync();await w.refreshContinuity();assert.equal(w.view().awaiting,null);assert.equal(w.view().execution.state,state);}
  w.dispose();const old=harness({legacy:true}),legacy=old.create();await legacy.sync();await legacy.refreshContinuity();legacy.select('g_continuity');await legacy.submit('请安排');await legacy.sync();await legacy.refreshContinuity();assert.ok(legacy.view().awaiting);assert.equal(legacy.view().execution,false);legacy.dispose();
});
test('a thirty-minute-old persistent result is discoverable without generating an old push and seen survives offline restart',async()=>{
  const h=harness({failSeen:true}),w=h.create();await w.sync();await w.refreshContinuity();
  assert.equal(w.view().continuity.results[0].seen,false);assert.equal(h.calls.filter(r=>r.path==='/results/seen').length,0,'sync is not reading');
  w.markResultSeen('r_1','wrong_revision');assert.equal(w.view().continuity.seenQueue.length,0);
  w.markResultSeen('r_1','revision_1');await w.sync({afterCurrent:true});await w.refreshContinuity();assert.equal(w.view().continuity.results[0].seen,true);
  w.dispose();const restored=h.create();assert.equal(restored.view().continuity.results[0].seen,true);h.allowSeen();await restored.sync();await restored.refreshContinuity();assert.equal(restored.view().continuity.results[0].seen,true);assert.equal(restored.view().continuity.seenQueue.length,0);
  h.setResult({...result,result_id:'r_2',result_revision:'revision_2',occurrence_id:'occ_2'});await restored.sync();await restored.refreshContinuity();assert.equal(restored.view().continuity.results[0].seen,false);restored.dispose();
});
test('invalid optional metadata does not corrupt the original goals, and cannot acknowledge another user result',async()=>{
  assert.deepEqual(cleanContinuity({requests:[{state:'running'}],results:[{...result,task_id:'../bad'}]}),{requests:[],results:[],seenQueue:[]});
  const h=harness(),w=h.create();await w.sync();await w.refreshContinuity();w.markResultSeen('unknown','revision_1');assert.equal(w.view().goals.g_continuity.title,'隔离验收');assert.equal(h.calls.filter(r=>r.path==='/results/seen').length,0);w.dispose();
});

test('a hanging optional status endpoint cannot block sync acknowledgement or existing notifications',async()=>{
  installDomStub();let notifications=0,acked=0;
  window.AlongAgentBridge={request:async({path,body})=>{
    if(path==='/requests/status'||path==='/results/status')return new Promise(()=>{});
    if(path==='/sync/ack'){acked++;return {};}
    return {items:body.after_seq<1?[base]:[],remoteNotifications:false};
  }};
  const w=createEventWorkspace({config,continuity:true,onNotifications:()=>{notifications++;}});
  await w.sync();assert.equal(acked,1);assert.equal(notifications,1);assert.equal(w.view().goals.g_continuity.title,'隔离验收');w.dispose();
});
test('a permanently replaced result drops its exact seen retry while unknown transport errors retain it',async()=>{
  const h=harness({failSeen:true}),w=h.create();await w.sync();await w.refreshContinuity();w.markResultSeen('r_1','revision_1');await w.refreshContinuity();
  const original=window.AlongAgentBridge.request;
  window.AlongAgentBridge.request=async input=>{if(input.path==='/results/seen')throw Object.assign(Error('result_changed'),{status:409});return original(input);};
  await w.refreshContinuity();assert.equal(w.view().continuity.seenQueue.length,0);w.dispose();
});

test('seen confirmation queued while an older status response is in flight is preserved',async()=>{
  const h=harness({failSeen:true}),w=h.create();await w.sync();await w.refreshContinuity();
  const original=window.AlongAgentBridge.request;let finish;
  window.AlongAgentBridge.request=async input=>input.path==='/results/status'?new Promise(resolve=>finish=resolve):original(input);
  const inFlight=w.refreshContinuity();while(!finish)await Promise.resolve();w.markResultSeen('r_1','revision_1');
  finish({version:1,items:[result]});await inFlight;
  assert.equal(w.view().continuity.results[0].seen,true);assert.equal(w.view().continuity.seenQueue.length,1);w.dispose();
});

test('a late answer for the previous input cannot hide a recoverable newest input', async () => {
  installDomStub();
  const message=(seq,eventId,role,replyToMessageId)=>({...base,seq,kind:'message',
    payload:{snapshot,conversation_id:'root',message:{id:'msg_'+eventId,eventId,role,
      direction:role==='user'?'inbound':'outbound',text:eventId,seq,replyToMessageId}}});
  const items=[base,message(2,'old','user'),message(3,'new','user'),message(4,'answer','assistant','msg_old')];
  window.AlongAgentBridge={request:async ({path,body})=>{
    if(path==='/sync') return {items:items.filter(r=>r.seq>body.after_seq),remoteNotifications:false};
    if(path==='/requests/status') return {version:1,items:body.event_ids.map(event_id=>({
      event_id,conversation_id:'root',goal_id:'g_continuity',state:event_id==='new'?'recoverable':'answered',
      can_resume:event_id==='new',reason_code:'fixture',revision:'rev',updated_at:result.created_at
    }))};
    return {version:1,items:[]};
  }};
  const w=createEventWorkspace({config,continuity:true});
  await w.sync();await w.refreshContinuity();
  assert.equal(w.view().execution?.event_id,'new');
  assert.equal(w.view().execution?.state,'recoverable');
  w.dispose();
});

test('two readings while the first acknowledgement is in flight survive reconnect and restart', async () => {
  const h=harness(),w=h.create(),first=result,second={...result,result_id:'r_2',result_revision:'rev_2'};
  const original=window.AlongAgentBridge.request,confirmed=new Set();
  let entered,finish;
  const started=new Promise(resolve=>entered=resolve);
  window.AlongAgentBridge.request=async input=>{
    if(input.path==='/results/status') return {version:1,items:[first,second].map(r=>({...r,seen:confirmed.has(r.result_id)}))};
    if(input.path==='/results/seen') {
      if(input.body.result_id===first.result_id){entered();await new Promise(resolve=>finish=resolve);}
      confirmed.add(input.body.result_id);
      return {version:1,status:'seen'};
    }
    return original(input);
  };
  await w.sync();await w.refreshContinuity();
  w.markResultSeen(first.result_id,first.result_revision);
  await started;
  w.markResultSeen(second.result_id,second.result_revision);
  finish();await w.refreshContinuity();
  assert.ok(w.view().continuity.results.every(r=>r.seen));
  w.dispose();
  const reopened=h.create();
  await reopened.refreshContinuity();
  assert.deepEqual(confirmed,new Set([first.result_id,second.result_id]));
  reopened.dispose();
});

test('unavailable request lookup does not hide independent task results; legacy endpoint 404 retains queued seen', async () => {
  const h=harness(),w=h.create(),original=window.AlongAgentBridge.request;
  let canSee=false;
  window.AlongAgentBridge.request=async input=>{
    if(input.path==='/requests/status') throw Object.assign(Error('not_found'),{status:404});
    if(input.path==='/results/seen'&&!canSee) throw Object.assign(Error('未找到接口'),{status:404});
    return original(input);
  };
  await w.sync();await w.refreshContinuity();
  w.select('g_continuity');await w.submit('继续');await w.sync();await w.refreshContinuity();
  h.setResult({...result,result_revision:'rev_after_404'});
  await w.refreshContinuity();
  assert.equal(w.view().continuity.results[0].result_revision,'rev_after_404');
  w.markResultSeen(result.result_id,'rev_after_404');await w.refreshContinuity();
  assert.equal(w.view().continuity.seenQueue.length,1);
  canSee=true;await w.refreshContinuity();assert.equal(w.view().continuity.seenQueue.length,0);
  w.dispose();
});

test('resumed and currently unavailable states describe their verified action',()=>{
  assert.equal(requestCopy({reason_code:'original_request_resumed',state:'queued'}),'已恢复，等待继续处理');
  assert.equal(requestCopy({reason_code:'original_request_resumed',state:'running'}),'已恢复，正在处理');
  assert.match(requestCopy({state:'recoverable',can_resume:false}),/暂时无法继续/);
});
