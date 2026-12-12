import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';
import {createEventWorkspace,safeWorkspaceGoal} from '../web/event-workspace.mjs';
import {pendingEvents,queueEvent,readEventFailures} from '../web/agent-client.mjs';

const config={userId:'u_workspace',baseURL:'https://localhost:4176',fingerprint:'a'.repeat(64),token:'b'.repeat(64)};
const snapshot=(title='睡眠目标',revision=1)=>({goal:{id:'g_sleep',domain:'custom',status:'active',currentRevision:revision},
  revision:{goalId:'g_sleep',revision,title,status:'active'},tasks:[{id:'t_sleep',goalId:'g_sleep',content:'睡前放下手机',status:'open',currentRevision:1}]});
const change=(seq,title,revision=1)=>({seq,userId:config.userId,kind:'goal_updated',goalId:'g_sleep',payload:{snapshot:snapshot(title,revision)}});
function setup(handler) {
  const dom=installDomStub();
  const calls=[];
  window.AlongAgentBridge={request:async input=>{calls.push(input);return handler(input,calls);}};
  return {dom,calls,workspace:createEventWorkspace({config})};
}

test('a late sync page cannot restore the old workspace after reset',async()=>{
  installDomStub();
  const calls=[];
  let finishOldPage;
  let waiting=false;
  window.AlongAgentBridge={request:async input=>{
    calls.push(input);
    if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
    if (input.path==='/workspace/reset') return {request_id:input.body.request_id,workspace:{version:1,afterSeq:3}};
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    if (waiting) return new Promise(resolve=>{finishOldPage=resolve;});
    return {workspace:{version:0,afterSeq:0},items:[change(1,'旧目标')]};
  }};
  const workspace=createEventWorkspace({config,canReset:()=>true});
  await workspace.sync();
  workspace.setDraft('旧草稿');
  waiting=true;
  const oldSync=workspace.sync();
  while (!finishOldPage) await Promise.resolve();
  await workspace.submit('旧消息');
  assert.equal(pendingEvents(config).length,1);
  await workspace.resetWorkspace(0);
  finishOldPage({workspace:{version:0,afterSeq:0},items:[change(2,'迟到的旧目标',2)]});
  await oldSync;
  assert.equal(workspace.workspaceVersion(),1);
  assert.deepEqual(workspace.view().goals,{});
  assert.equal(workspace.draft(),'');
  assert.deepEqual(pendingEvents(config),[]);
  await workspace.submit('新消息');
  assert.equal(pendingEvents(config)[0].envelope.workspace_version,1);
  assert.equal(calls.filter(call=>call.path==='/workspace/reset').length,1);
});

test('goal deletion removes scoped state and ignores a delayed sync without dropping other work',async()=>{
  installDomStub();
  const meta={version:0,afterSeq:0},reminder='2099-03-01T12:15:00+08:00';
  const kept={...change(2,'另一个目标'),goalId:'g_keep'};
  kept.payload.snapshot.goal.id='g_keep';
  kept.payload.snapshot.revision.goalId='g_keep';
  kept.payload.snapshot.tasks=[{id:'t_keep',goalId:'g_keep',content:'继续执行',status:'open',currentRevision:1,scheduledAt:reminder}];
  const retired=change(1,'要删除的目标');
  retired.payload.snapshot.tasks[0].scheduledAt=reminder;
  let finishPage,hold=false;
  const calls=[],projections=[];
  window.AlongAgentBridge={request:async ({path,body})=>{
    calls.push({path,body});
    if (path==='/sync/ack') return {acked:body.seqs.length};
    if (path==='/goals/delete') return {...body,conversation_id:'old_root'};
    if (path==='/events') return {status:'accepted',event_id:body.event_id};
    if (hold) return new Promise(resolve=>{finishPage=resolve;});
    return {workspace:meta,items:[retired,kept].filter(item=>item.seq>body.after_seq)};
  }};
  const workspace=createEventWorkspace({config,canDelete:()=>true,onNotifications:detail=>projections.push(detail)});
  await workspace.sync();
  workspace.select('g_keep');
  workspace.setDraft('保留的草稿');
  workspace.select('g_sleep');
  hold=true;
  const inFlight=workspace.sync();
  while (!finishPage) await Promise.resolve();
  await workspace.submit('随目标清除的待发消息');
  workspace.setDraft('随目标清除的草稿');
  workspace.select('g_keep');
  await workspace.submit('另一目标的待发消息');
  workspace.setDraft('保留的草稿');
  workspace.select('g_sleep');
  await workspace.deleteGoal('g_sleep',0);
  assert.deepEqual(pendingEvents(config).map(row=>row.envelope.goal_id),['g_keep']);
  const late=change(3,'迟到的旧目标',2);
  const unbound={seq:4,userId:config.userId,kind:'message',payload:{
    message:{id:'msg_old_root',eventId:'old_root',role:'user',direction:'inbound',text:'旧目标起始消息',seq:1},
  }};
  finishPage({workspace:meta,items:[late,unbound],notificationPlan:{userId:config.userId,complete:true,
    tasks:[...retired.payload.snapshot.tasks,...kept.payload.snapshot.tasks]}});
  await inFlight;
  assert.equal(workspace.view().error,'');
  assert.deepEqual(Object.keys(workspace.view().goals),['g_keep']);
  assert.equal(workspace.view().activeGoalId,'g_keep');
  assert.equal(workspace.draft(),'保留的草稿');
  assert.deepEqual(workspace.view().messages.map(message=>message.text),['另一目标的待发消息']);
  assert.deepEqual(projections.at(-1).reminders.map(row=>row.goalId),['g_keep']);
  workspace.dispose();
  const offline=createEventWorkspace({config,canSync:()=>false});
  assert.equal(offline.goalDeleted('g_sleep'),true);
  assert.deepEqual(Object.keys(offline.view().goals),['g_keep']);
  assert.equal(offline.draft(),'保留的草稿');
  assert.equal(calls.filter(row=>row.path==='/goals/delete').length,1);
});

test('invalid task reminder plans never invent or schedule a time and preserve the rest of the goal',()=>{
  const when='2099-03-01T12:15:00+08:00',valid={state:'scheduled',source:'agent',repeat:'weekly',weekday:1,explanation:'提前准备'};
  const clean=(plan,scheduledAt)=>{
    const wire=snapshot();Object.assign(wire.tasks[0],{reminderPlan:plan,scheduledAt});
    return safeWorkspaceGoal(wire).tasks[0];
  };
  for (const [plan,at] of [[{...valid,weekday:8},when],[{...valid,weekday:undefined},when],[{...valid,repeat:'daily'},when],
    [{...valid,source:'guess'},when],[{...valid,explanation:' '},when],[{...valid,explanation:'字'.repeat(241)},when],
    [{state:'needs_time',question:'什么时候？'},when],[{state:'off',reason:'untimed'},when],[{state:'needs_time',question:'?'},undefined],
    [{state:'off',reason:'unknown'},undefined],[valid,undefined],[valid,'2099-02-30T12:15:00Z'],[valid,'2099-03-01T12:15:00'],[null,when]]) {
    const task=clean(plan,at);
    assert.equal(task.content,'睡前放下手机');assert.equal(task.reminderPlan,undefined);assert.equal(task.scheduledAt,undefined);
  }
  assert.deepEqual(clean({...valid,explanation:'  提前准备  ',extra:'忽略'},when).reminderPlan,valid);
  assert.equal(clean(undefined,'2099-03-01T20:00').scheduledAt,'2099-03-01T20:00');
  assert.equal(clean(undefined,when).scheduledAt,when);
});

const receiptId='out:ticket_one:assignment_one';
const receiptMessage={id:'msg_result',eventId:receiptId,role:'assistant',direction:'outbound',text:'已完成这次执行',seq:2};
function cachedReceiptWorkspace() {
  const goal={id:'g_sleep',domain:'custom',status:'active',revision:1,title:'已设定的目标',metric:null,context:[],
    tasks:Array.from({length:5},(_,i)=>({id:'t_'+i,goalId:'g_sleep',content:'已设定的任务 '+i,status:'open',revision:1}))};
  const receipt={...receiptMessage,goalId:goal.id,presentation:'execution',status:'received',conversationId:receiptId};
  return {version:1,userId:config.userId,cursor:2,activeGoalId:goal.id,conversationId:null,
    goals:{[goal.id]:goal},messages:{[receiptId]:receipt},drafts:{}};
}

test('execution receipts keep their own event identity and explicit conversation roots across offline restart',async()=>{
  const key='along.event-workspace.v1:'+config.userId,root='chat_root';
  const execution=(seq,eventId,fields)=>({...change(seq,'已设定的目标'),kind:'message',payload:{
    snapshot:snapshot('已设定的目标'),presentation:'execution',...fields,message:{...receiptMessage,seq,eventId}}});
  const items=[execution(1,receiptId,{}),execution(2,'out:second:worker',{conversation_id:root})];
  const {workspace}=setup(input=>input.path==='/sync'?{items:input.body.after_seq?[]:items}:{acked:2});
  await workspace.sync();
  assert.equal(workspace.view().cursor,2);
  const stored=JSON.parse(localStorage.getItem(key));
  assert.equal(stored.messages[receiptId].conversationId,undefined);
  assert.equal(stored.messages['out:second:worker'].conversationId,root);
  window.AlongAgentBridge.request=async()=>{throw Error('offline');};
  const reopened=createEventWorkspace({config});await reopened.sync();
  assert.equal(reopened.view().activeGoalId,'g_sleep');
  assert.deepEqual(reopened.view().messages.map(m=>m.eventId),[receiptId,'out:second:worker']);
});
test('offline restart migrates a goal-bound execution receipt self-reference while retaining every task and message',async()=>{
  const key='along.event-workspace.v1:'+config.userId,seed=cachedReceiptWorkspace();
  installDomStub({storage:{[key]:JSON.stringify(seed)}});
  window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  const reopened=createEventWorkspace({config});await reopened.sync();
  assert.equal(reopened.view().activeGoalId,'g_sleep');
  assert.deepEqual(reopened.view().goals.g_sleep.tasks.map(t=>t.id),seed.goals.g_sleep.tasks.map(t=>t.id));
  const [message]=reopened.view().messages;
  assert.equal(message.eventId,receiptId);assert.equal(message.conversationId,undefined);
  assert.equal(message.text,receiptMessage.text);assert.equal(message.goalId,'g_sleep');
  assert.equal(JSON.parse(localStorage.getItem(key)).messages[receiptId].conversationId,undefined);
});
test('offline restart rejects invalid conversation references outside the known goal-bound execution receipt shape',()=>{
  const key='along.event-workspace.v1:'+config.userId;
  for (const change of [{presentation:'chat'},{goalId:'other_goal'},{goalId:undefined},
    {conversationId:'out:another:event'},{role:'user'},{status:'pending'}]) {
    const seed=cachedReceiptWorkspace();Object.assign(seed.messages[receiptId],change);
    const raw=JSON.stringify(seed);installDomStub({storage:{[key]:raw}});
    assert.equal(createEventWorkspace({config}).view().cursor,0);
    assert.equal(localStorage.getItem(key),raw);
  }
});
test('an execution receipt migration keeps the validated workspace accessible when the cache is read-only',()=>{
  const key='along.event-workspace.v1:'+config.userId,raw=JSON.stringify(cachedReceiptWorkspace());
  installDomStub({storage:{[key]:raw}});
  localStorage.setItem=()=>{throw Error('storage full');};
  const restored=createEventWorkspace({config}).view();
  assert.equal(restored.activeGoalId,'g_sleep');assert.equal(restored.goals.g_sleep.tasks.length,5);
  assert.equal(restored.messages[0].conversationId,undefined);
  assert.equal(localStorage.getItem(key),raw);
});

test('chat is durable before sending; same-id retry survives reopening and uses the bound user queue',async()=>{
  let online=false;
  const {workspace,calls}=setup(input=>{
    if (!online) throw Error('offline');
    return input.path==='/events'?{status:'accepted',event_id:input.body.event_id}:{items:[]};
  });
  const first=await workspace.submit('最近睡得不好');
  await workspace.submit('我想改善睡眠');
  assert.equal(calls.length,0,'submitting must save without waiting for the network');
  assert.equal(pendingEvents(config).length,2);
  assert.equal(pendingEvents({...config,userId:'u_other'}).length,0);
  await workspace.sync();
  const firstAttempt=calls.find(call=>call.path==='/events').body;
  assert.equal(firstAttempt.event_id,first);
  assert.equal(pendingEvents(config).length,2);
  const reopened=createEventWorkspace({config});
  assert.equal(reopened.view().messages.length,2);
  online=true;await reopened.sync();
  assert.deepEqual(calls.filter(call=>call.path==='/events')[1].body,firstAttempt);
  assert.equal(pendingEvents(config).length,0);
});

test('sync applies complete validated pages, follows pagination, caches before ack and rebuilds on reopen',async()=>{
  const {workspace,calls}=setup(input=>{
    if(input.path==='/sync/ack') {
      const cache=JSON.parse(localStorage.getItem(`along.event-workspace.v1:${config.userId}`));
      assert.equal(cache.cursor,input.body.seqs.at(-1));return {acked:input.body.seqs.length};
    }
    return input.body.after_seq===0?{items:[change(1,'初始目标')],nextCursor:'1'}:{items:[change(2,'更正后的目标',2)]};
  });
  const flight=workspace.sync();assert.equal(workspace.sync(),flight,'polling is single-flight');await flight;
  assert.equal(workspace.view().cursor,2);
  assert.equal(workspace.view().goals.g_sleep.title,'更正后的目标');
  assert.equal(createEventWorkspace({config}).view().goals.g_sleep.revision,2);
  assert.deepEqual(calls.filter(item=>item.path==='/sync').map(item=>item.body.after_seq),[0,1]);
});

test('a malformed later item rejects the entire page without advancing state or acknowledging',async()=>{
  const {workspace,calls}=setup(()=>({items:[change(1,'合法'),change(2,{bad:'title'})]}));
  await workspace.sync();
  assert.equal(workspace.view().cursor,0);
  assert.deepEqual(workspace.view().goals,{});
  assert.ok(workspace.view().error);
  assert.equal(calls.some(item=>item.path==='/sync/ack'),false);
});

test('ack failure is persisted and retried after reopening before fetching the next page',async()=>{
  let fail=true;
  const {workspace,calls}=setup(input=>{
    if(input.path==='/sync/ack') {if(fail)throw Error('ack failed');return {acked:1};}
    return input.body.after_seq===0?{items:[change(1,'目标')]}:{items:[]};
  });
  await workspace.sync();assert.equal(workspace.view().cursor,1);
  fail=false;calls.length=0;
  await createEventWorkspace({config}).sync();
  assert.equal(calls[0].path,'/sync/ack');
  assert.equal(calls[1].body.after_seq,1);
});

test('cache write failure leaves the cursor unchanged and prevents ack; queue write failure preserves the draft',async()=>{
  const {workspace,calls}=setup(()=>({items:[change(1,'目标')]}));
  const original=localStorage.setItem;
  localStorage.setItem=()=>{throw Error('storage full');};
  await workspace.sync();assert.equal(workspace.view().cursor,0);
  assert.equal(calls.some(item=>item.path==='/sync/ack'),false);
  await assert.rejects(workspace.submit('不能丢的原话'),/storage full/);
  assert.equal(workspace.view().messages.length,0);
  localStorage.setItem=original;
});

test('bad pagination and foreign ownership never enter the cache; terminal receipts remain visible',async()=>{
  const {workspace}=setup(input=>input.path==='/events'?{status:'rejected',event_id:input.body.event_id,reason:'not_found'}:
    {items:[{...change(1,'目标'),userId:'u_other'}],nextCursor:'wrong'});
  await workspace.submit('帮我安排');await workspace.sync();
  assert.equal(workspace.view().messages[0].status,'rejected');
  assert.equal(workspace.view().cursor,0);
  assert.equal(createEventWorkspace({config:{...config,userId:'u_other'}}).view().messages.length,0);
});

test('idle polls do not replace the composing form, and retired connections cannot overwrite a newer cache',async()=>{
  let changes=0,release;
  const {calls}=setup(()=>({items:[]}));
  const workspace=createEventWorkspace({config,onChange:()=>{changes++;}});
  await workspace.sync();await workspace.sync();assert.equal(changes,0);
  window.AlongAgentBridge.request=()=>new Promise(resolve=>{release=resolve;});
  const flight=workspace.sync();await new Promise(resolve=>setImmediate(resolve));
  workspace.dispose();
  release({items:[change(1,'来自旧连接的结果')]});await flight;
  assert.equal(createEventWorkspace({config}).view().cursor,0);
  assert.equal(changes,0);assert.ok(calls.length>=2);
});

test('leaving a new-goal conversation returns to the prior goal without rebinding its durable result',async()=>{
  let items=[];
  const {workspace,calls}=setup(input=>{
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    return {items:items.filter(item=>item.seq>input.body.after_seq)};
  });
  items=[change(1,'原目标')];
  await workspace.sync();
  workspace.select('g_sleep');
  workspace.select(null);
  workspace.setDraft('一条未发送草稿');
  assert.equal(createEventWorkspace({config}).draft(),'一条未发送草稿','重开后要恢复新对话的未发送文字');
  const eventId=await workspace.submit('新目标的原话');
  assert.equal(workspace.draft(),'','发送成功落队列后才清掉对应草稿');
  const conversationId=workspace.view().conversationId;
  workspace.setDraft('首句发送后的未发送补充');
  assert.equal(workspace.leaveConversation(),'g_sleep');
  assert.equal(workspace.view().activeGoalId,'g_sleep');
  assert.equal(workspace.view().conversationId,conversationId,'返回不能丢掉待同步对话的关联号');
  workspace.select(null);
  assert.equal(workspace.view().conversationId,conversationId,'重开未完成的新目标时要恢复原会话');
  assert.equal(workspace.draft(),'首句发送后的未发送补充','首句已发送后输入的第二句草稿也必须恢复');
  workspace.leaveConversation();
  const pending=pendingEvents(config).find(item=>item.event_id===eventId);
  assert.equal(pending.causation_id,undefined,'新对话的首条消息仍是原对话根');
  items=[change(2,'新目标'),{seq:3,userId:config.userId,kind:'message',goalId:'g_new',payload:{
    snapshot:{goal:{id:'g_new',domain:'custom',status:'active',currentRevision:1},revision:{goalId:'g_new',revision:1,title:'新目标',status:'active'},tasks:[]},
    conversation_id:conversationId,message:{id:'msg_new',eventId:'evt_new',role:'assistant',direction:'outbound',text:'已整理好',seq:3,causationId:eventId}}}];
  await workspace.sync();
  assert.equal(workspace.view().activeGoalId,'g_sleep','迟到的新目标结果不能抢走用户已返回的原目标');
  assert.equal(workspace.view().messages.find(message=>message.eventId==='evt_new').goalId,'g_new');
  assert.ok(calls.some(call=>call.path==='/events'));
});

test('the iOS projection follows final task state and forwards only explicit fresh local result events',async()=>{
  const now=new Date(), at=new Date(now.getTime()+60000).toISOString();
  const start=change(1,'测试目标');
  start.payload.snapshot.tasks[0].scheduledAt=at;
  const ready={...start,seq:2,kind:'task_updated',taskId:'t_sleep',createdAt:now.toISOString(),
    payload:{...start.payload,notification:{kind:'recommendation_ready',event_id:'ready_1',revision:1}}};
  let page=[start,ready], remote=false, batches=[];
  setup(input=>input.path==='/sync/ack'?{}:{items:page.filter(i=>i.seq>input.body.after_seq),remoteNotifications:remote});
  const ws=createEventWorkspace({config,onNotifications:async value=>{batches.push(value);}});
  await ws.sync();
  assert.deepEqual(batches.at(-1).reminders,[{goalId:'g_sleep',taskId:'t_sleep',revision:1,scheduledAt:at,body:'睡前放下手机'}]);
  assert.equal(batches.at(-1).results[0].eventId,'ready_1');
  await ws.sync();assert.equal(batches.at(-1).results.length,0);
  const done=change(3,'测试目标',2);done.payload.snapshot.tasks[0].status='done';
  remote=true;page=[done,{...ready,seq:4,payload:{...done.payload,notification:{...ready.payload.notification,event_id:'ready_2'}}}];
  await ws.sync();assert.deepEqual(batches.at(-1).reminders,[]);assert.deepEqual(batches.at(-1).results,[]);
});

test('native result failures survive restart and stale or unmarked progress never alerts',async()=>{
  const fresh=new Date().toISOString(), stale=new Date(Date.now()-86400000).toISOString();
  const make=(seq,createdAt,notification)=>({...change(seq,'测试'),createdAt,payload:{snapshot:snapshot('测试'),notification}});
  const mark=event_id=>({event_id,kind:'task_result',revision:1});
  const page=[make(1,fresh,mark('result_1')),make(2,stale,mark('result_2')),make(3,fresh)];
  setup(input=>input.path==='/sync/ack'?{}:{items:page.filter(i=>i.seq>input.body.after_seq),remoteNotifications:false});
  const first=createEventWorkspace({config,onNotifications:async()=>{throw Error('system unavailable');}});
  await first.sync();
  const batches=[];const reopened=createEventWorkspace({config,onNotifications:async value=>{batches.push(value);}});
  await reopened.sync();assert.deepEqual(batches[0].results.map(x=>x.eventId),['result_1']);
});

test('a stored notification boundary suppresses historical results and allows new ones',async()=>{
  const entry=seq=>({...change(seq,'测试目标'),createdAt:new Date().toISOString(),
    payload:{snapshot:snapshot('测试目标'),notification:{kind:'task_result',event_id:'result_'+seq,revision:1}}});
  const page=[entry(1),entry(2),entry(3)];
  const {dom}=setup(input=>input.path==='/sync/ack'?{}:{items:page.filter(row=>row.seq>input.body.after_seq),remoteNotifications:false});
  const key='along.event-workspace.v1:'+config.userId;
  dom.storage.set(key,JSON.stringify({version:1,userId:config.userId,cursor:0,activeGoalId:null,conversationId:null,goals:{},messages:{},notificationHandoffThrough:2}));
  const results=[];
  const workspace=createEventWorkspace({config,onNotifications:async batch=>results.push(...batch.results)});
  await workspace.sync();
  assert.equal(workspace.view().cursor,3);
  assert.deepEqual(results.map(result=>result.eventId),['result_3']);
});

test('reschedule, cancellation and archive each reconcile a complete authoritative projection',async()=>{
  const at=new Date(Date.now()+3600000).toISOString(), later=new Date(Date.now()+7200000).toISOString();
  const initial=change(1,'一号目标');initial.payload.snapshot.tasks[0].scheduledAt=at;
  let page=[initial];const batches=[];
  setup(input=>input.path==='/sync/ack'?{}:{items:page.filter(i=>i.seq>input.body.after_seq)});
  const ws=createEventWorkspace({config,onNotifications:async batch=>batches.push(batch)});
  await ws.sync();assert.equal(batches.at(-1).reminders[0].scheduledAt,at);
  const moved=structuredClone(initial);moved.seq=2;Object.assign(moved.payload.snapshot.tasks[0],{scheduledAt:later,currentRevision:2});
  page=[moved];await ws.sync();
  assert.deepEqual(batches.at(-1).reminders.map(t=>[t.goalId,t.taskId,t.revision,t.scheduledAt]),[['g_sleep','t_sleep',2,later]]);
  const canceled=structuredClone(moved);canceled.seq=3;canceled.payload.snapshot.tasks[0].status='cancelled';
  page=[canceled];await ws.sync();assert.deepEqual(batches.at(-1).activeTasks,[]);
  const archived=structuredClone(moved);archived.seq=4;
  archived.payload.snapshot.goal.status='archived';archived.payload.snapshot.revision.status='archived';
  page=[archived];await ws.sync();assert.deepEqual(batches.at(-1).reminders,[]);
  const invalid=structuredClone(initial);invalid.seq=5;invalid.userId='elsewhere';
  const count=batches.length;page=[invalid];await ws.sync();assert.equal(batches.length,count);
});

test('remote ownership follows each individual notice across registration changes',async()=>{
  const make=(seq,remote)=>({...change(seq,'测试'),remoteNotifications:remote,createdAt:new Date().toISOString(),
    payload:{snapshot:snapshot('测试'),notification:{event_id:'n_'+seq,kind:'task_result',revision:1}}});
  const items=[make(1,false),make(2,true),make(3,undefined)],results=[];
  setup(input=>input.path==='/sync/ack'?{}:{items:items.filter(i=>i.seq>input.body.after_seq),remoteNotifications:true});
  const ws=createEventWorkspace({config,onNotifications:async batch=>results.push(...batch.results)});
  await ws.sync();assert.deepEqual(results.map(n=>n.eventId),['n_1']);
});

test('a rejected APNs alert is handed back on an empty page after sync ack, survives crash and retries its receipt',async()=>{
  const at=new Date().toISOString(), initial=change(1,'测试');
  initial.createdAt=at;initial.remoteNotifications=true;
  initial.payload.notification={kind:'recommendation_ready',event_id:'handoff',revision:1};
  const fallback={userId:config.userId,kind:'recommendation_ready',eventId:'handoff',goalId:'g_sleep',revision:1,createdAt:at};
  let stage='remote';const calls=[],delivered=[];
  setup(input=>{
    if(input.path==='/sync/ack')return {};
    calls.push(input.body);
    if(stage==='remote')return {items:[initial],remoteNotifications:true};
    if(stage==='retryReceipt')throw Error('offline');
    return {items:[],notificationFallback:stage==='handoff'?[fallback]:[]};
  });
  let available=true;
  const callback=async batch=>{
    if(!available)throw Error('app suspended before adding');
    delivered.push(...batch.results.map(x=>x.eventId));
  };
  const first=createEventWorkspace({config,onNotifications:callback});
  await first.sync();assert.deepEqual(delivered,[]);assert.equal(first.view().cursor,1);
  stage='handoff';available=false;await first.sync();
  const saved=JSON.parse(localStorage.getItem('along.event-workspace.v1:'+config.userId));assert.equal(saved.notificationResults[0].eventId,'handoff');
  stage='recover';available=true;
  const resumed=createEventWorkspace({config,onNotifications:callback});
  await resumed.sync();assert.deepEqual(delivered,['handoff']);
  stage='retryReceipt';await resumed.sync();assert.deepEqual(calls.at(-1).notificationReceipts,['handoff']);
  stage='recover';await resumed.sync();assert.deepEqual(calls.at(-1).notificationReceipts,['handoff']);
  await resumed.sync();assert.deepEqual(calls.at(-1).notificationReceipts,[]);
});
test('a completed or revised recommendation is suppressed while a completed task can still report its result',async()=>{
  const at=new Date().toISOString(), page=[change(1,'测试',3)];
  const calc='calc_'+'f'.repeat(40);
  Object.assign(page[0].payload.snapshot.tasks[0],{status:'done',currentRevision:2,execution:{version:1,count:1,records:[{id:'done_calculation',kind:'calculation',outcome:'calculated',executedAt:at,calculationReceiptId:calc}]}});
  const fallback=[
    {kind:'recommendation_ready',eventId:'old_goal',goalId:'g_sleep',revision:2,createdAt:at},
    {kind:'recommendation_ready',eventId:'old_task',goalId:'g_sleep',taskId:'t_sleep',revision:1,createdAt:at},
    {kind:'recommendation_ready',eventId:'done_task',goalId:'g_sleep',taskId:'t_sleep',revision:2,createdAt:at},
    {kind:'task_result',eventId:'done_result',goalId:'g_sleep',taskId:'t_sleep',revision:2,createdAt:at,evidence:{kind:'calculation',id:calc}}];
  const batches=[];setup(input=>input.path==='/sync/ack'?{}:{items:page.filter(i=>i.seq>input.body.after_seq),notificationFallback:fallback.map(r=>({...r,userId:config.userId}))});
  const ws=createEventWorkspace({config,onNotifications:async b=>batches.push(b)});
  await ws.sync();assert.deepEqual(batches[0].results.map(r=>r.eventId),['done_result']);
});

test('foreign fallback alerts and receipts never cross into the paired workspace',async()=>{
  const batches=[],incoming={userId:'someone_else',kind:'task_result',eventId:'foreign',goalId:'g_sleep',revision:1,createdAt:new Date().toISOString()};
  setup(()=>({items:[],notificationFallback:[incoming]}));
  const ws=createEventWorkspace({config,onNotifications:async b=>batches.push(b)});
  await ws.sync();assert.equal(batches.length,0);assert.ok(ws.view().error);
  assert.equal(localStorage.getItem('along.event-workspace.v1:'+config.userId),null);
});
test('previously accepted local timestamps become dated iOS instants',async()=>{
  const sample=change(1,'历史任务');sample.payload.snapshot.tasks[0].scheduledAt='2099-01-01T20:00';
  const batches=[];setup(input=>input.path==='/sync/ack'?{}:{items:[sample]});
  await createEventWorkspace({config,onNotifications:async b=>batches.push(b)}).sync();
  assert.equal(batches[0].reminders[0].scheduledAt,new Date('2099-01-01T20:00').toISOString());
});

test('archiving the selected goal clears navigation without deleting its conversation or draft',async()=>{
  let items=[change(1,'原目标')];
  const {workspace}=setup(input=>{
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    return {items:items.filter(item=>item.seq>input.body.after_seq)};
  });
  await workspace.sync();workspace.select('g_sleep');
  const messageId=await workspace.submit('这项合成目标先结束');
  workspace.setDraft('归档前未发送的补充');
  const archived=change(2,'原目标',2);
  archived.payload.snapshot.goal.status='archived';
  archived.payload.snapshot.revision.status='archived';
  items=[archived];await workspace.sync();
  const view=workspace.view();
  assert.equal(view.activeGoalId,null);
  assert.equal(view.returnGoalId,null);
  assert.equal(view.conversationId,null,'a new conversation must not inherit the archived goal root');
  assert.ok(view.messages.some(message=>message.eventId===messageId));
  assert.equal(view.drafts['goal:g_sleep'],'归档前未发送的补充');
  assert.equal(view.goals.g_sleep.status,'archived','history must stay cached');
  workspace.select('g_sleep');
  assert.equal(workspace.view().activeGoalId,null,'archived goals cannot be selected again');
  const nextId=await workspace.submit('另一个合成目标');
  const queued=pendingEvents(config).find(item=>item.event_id===nextId).envelope;
  assert.equal(queued.goal_id,undefined);
  assert.equal(queued.causation_id,undefined);
});

test('reopening an older cache removes archived selections and keeps an unbound conversation resumable',async()=>{
  const {workspace}=setup(input=>input.path==='/sync/ack'?{acked:1}:{items:[change(1,'原目标')]});
  await workspace.sync();workspace.select('g_sleep');workspace.select(null);
  const eventId=await workspace.submit('尚未完成的新目标');
  workspace.setDraft('新目标的第二句草稿');workspace.leaveConversation();
  const key=`along.event-workspace.v1:${config.userId}`;
  const cached=JSON.parse(localStorage.getItem(key));
  cached.goals.g_sleep.status='archived';
  localStorage.setItem(key,JSON.stringify(cached));
  const reopened=createEventWorkspace({config});
  assert.equal(reopened.view().activeGoalId,null);
  assert.equal(reopened.view().returnGoalId,null);
  assert.equal(reopened.view().conversationId,eventId,'unbound work must not be discarded with an unrelated archived goal');
  reopened.select(null);
  assert.equal(reopened.draft(),'新目标的第二句草稿');
  assert.ok(reopened.view().messages.some(message=>message.eventId===eventId));
});

test('archiving after switching goals detaches any previously bound conversation root',async()=>{
  const item=(seq,goalId,status='active',revision=1)=>({seq,userId:config.userId,kind:'goal_updated',goalId,payload:{snapshot:{
    goal:{id:goalId,domain:'custom',status,currentRevision:revision},
    revision:{goalId,revision,title:goalId,status},tasks:[]}}});
  let items=[item(1,'g_one'),item(2,'g_two')];
  const {workspace}=setup(input=>{
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    return {items:items.filter(item=>item.seq>input.body.after_seq)};
  });
  await workspace.sync();
  workspace.select('g_one');const first=await workspace.submit('First goal message');
  workspace.select('g_two');const second=await workspace.submit('Archive second goal');
  // 目标内的消息各自起一段会话（服务端只给未绑定目标的会话带 causation_id），
  // 切换目标后当前会话根必须跟着换，旧目标的会话根不能被沿用。
  assert.notEqual(workspace.view().conversationId,first,'the old root must not be reused after switching goals');
  assert.equal(workspace.view().conversationId,second,'the current goal owns the conversation root');
  items=[item(3,'g_two','archived',2)];await workspace.sync();
  assert.equal(workspace.view().activeGoalId,'g_one','upstream restores the remaining active goal');
  assert.equal(workspace.view().conversationId,null);
  workspace.select(null);
  const fresh=await workspace.submit('A fresh goal');
  const envelope=pendingEvents(config).find(item=>item.event_id===fresh).envelope;
  assert.equal(envelope.goal_id,undefined);
  assert.equal(envelope.causation_id,undefined);
});

test('a conversation draft stays reachable after goal binding without overwriting an existing goal draft',async()=>{
  for (const existingDraft of ['', 'An earlier draft for this goal']) {
    let items=[change(1,'已存目标')];
    const {workspace}=setup(input=>{
      if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
      if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
      return {items:items.filter(item=>item.seq>input.body.after_seq)};
    });
    await workspace.sync();workspace.select('g_sleep');
    if (existingDraft) workspace.setDraft(existingDraft);
    workspace.select(null);
    const root=await workspace.submit('Start a synthetic conversation');
    workspace.setDraft('The unsent second sentence');
    items=[{seq:2,userId:config.userId,kind:'message',goalId:'g_sleep',payload:{snapshot:snapshot(),conversation_id:root,
      message:{id:'msg_binding',eventId:'evt_binding',role:'assistant',direction:'outbound',text:'已关联目标',seq:2,causationId:root}}}];
    await workspace.sync();
    assert.equal(workspace.view().activeGoalId,'g_sleep');
    assert.equal(workspace.draft(),'The unsent second sentence');
    assert.equal(workspace.view().draftScope,`conversation:${root}`);
    const reopened=createEventWorkspace({config});
    assert.equal(reopened.draft(),'The unsent second sentence');
    // Losing the current root while visiting another conversation must not orphan the bound draft.
    reopened.select(null);reopened.select('g_sleep');
    assert.equal(reopened.draft(),'The unsent second sentence');
    const next=await reopened.submit(reopened.draft());
    const queued=pendingEvents(config).find(item=>item.event_id===next).envelope;
    assert.equal(queued.goal_id,'g_sleep');
    assert.equal(queued.payload.text,'The unsent second sentence');
    assert.equal(reopened.draft(),existingDraft,'an older goal draft stays separate until the newer conversation draft is sent');
  }
});


test('host execution history is optional, bounded and never inflated by malformed cache extensions',()=>{
  const record={id:'source_event_one',kind:'research',executedAt:'2099-01-01T12:00:00Z',outcome:'researched',summary:'已整理方案'};
  const wire=snapshot();wire.tasks[0].execution={version:1,count:1,records:[record]};
  assert.deepEqual(safeWorkspaceGoal(wire).tasks[0].execution,wire.tasks[0].execution);
  for (const value of [{version:2,count:100,records:[]},{version:1,count:-1,records:[]},{version:1,count:0,records:[record]},
    {version:1,count:2,records:[record,record]},{version:1,count:1,records:[{...record,kind:'notification'}]},
    {version:1,count:1,records:[{...record,executedAt:'invalid'}]}]) {
    wire.tasks[0].execution=value;const clean=safeWorkspaceGoal(wire);
    assert.equal(clean.tasks[0].execution,undefined);assert.equal(clean.tasks[0].content,'睡前放下手机');
  }
});

test('an older acknowledged cache hydrates host execution history once without replaying result alerts or drafts',async()=>{
  const wire=snapshot(),goal=safeWorkspaceGoal(wire),key='along.event-workspace.v1:'+config.userId;
  const seed={version:1,recommendationsVersion:1,conversationVersion:1,userId:config.userId,cursor:50,activeGoalId:goal.id,
    conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{'goal:g_sleep':'未发送的偏好'}};
  installDomStub({storage:{[key]:JSON.stringify(seed)}});
  wire.tasks[0].execution={version:1,count:1,records:[{id:'business_result',kind:'research',executedAt:new Date().toISOString(),outcome:'researched'}]};
  const calls=[],projections=[];
  window.AlongAgentBridge={request:async input=>{
    calls.push(input);
    if(input.path==='/sync')return {items:input.body.after_seq===0?[{seq:1,userId:config.userId,goalId:goal.id,taskId:'t_sleep',kind:'message',createdAt:new Date().toISOString(),remoteNotifications:false,
      payload:{snapshot:wire,notification:{kind:'task_result',event_id:'old_result',revision:1},
        message:{id:'m_history',eventId:'old_result',role:'assistant',direction:'outbound',text:'历史结果',seq:1,audience:'background'}}}]:[]};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};throw Error(input.path);
  }};
  const workspace=createEventWorkspace({config,onNotifications:value=>projections.push(value)});
  await workspace.sync();assert.equal(workspace.view().error,'');
  assert.equal(workspace.view().goals[goal.id].tasks[0].execution.count,1);
  assert.equal(workspace.draft(),'未发送的偏好');
  assert.equal(projections.flatMap(p=>p.results).length,0);
  await workspace.sync();
  assert.deepEqual(calls.filter(c=>c.path==='/sync').map(c=>c.body.after_seq),[0,50]);
  const cache=JSON.parse(localStorage.getItem(key));assert.equal(cache.cursor,50);assert.equal(cache.executionVersion,2);
});

test('host calculation receipts and typed trigger labels survive cache normalization without becoming authorization',()=>{
 const wire=snapshot(),receipt='calc_'+'a'.repeat(40),task=wire.tasks[0];
 task.trigger={version:1,kind:'event',actor:'agent',capability:'calculation',state:'waiting',label:'数据源连接并可读取后执行',conditions:[{kind:'source_ready',provider:'okx',capability:'trading_account_summary'}],notifyBefore:false};
 task.execution={version:1,count:1,records:[{id:'calc_execution',kind:'calculation',outcome:'calculated',executedAt:'2026-11-18T00:00:00Z',summary:'计算结果：1990 CNY',calculationReceiptId:receipt}]};
 assert.deepEqual(safeWorkspaceGoal(wire).tasks[0].trigger,task.trigger);assert.deepEqual(safeWorkspaceGoal(wire).tasks[0].execution,task.execution);
 const valid=task.trigger;
 for(const trigger of [{...valid,label:'x'.repeat(241)},{...valid,actor:'user'},{...valid,kind:'script'},{...valid,conditions:[{kind:'source_ready',provider:'foreign',capability:'credentials'}]}]){
  task.trigger=trigger;const normalized=safeWorkspaceGoal(wire).tasks[0];assert.equal(normalized.trigger,undefined);assert.equal(normalized.content,task.content);
 }
});

test('the capability projection replays once into an acknowledged cache without new alerts, lost drafts or cursor regression',async()=>{
 const wire=snapshot(),old=safeWorkspaceGoal(wire),key='along.event-workspace.v1:'+config.userId,receipt='calc_'+'e'.repeat(40);
 const saved={version:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,executionVersion:1,userId:config.userId,cursor:50,goals:{g_sleep:old},messages:{},drafts:{'goal:g_sleep':'keep this draft'},activeGoalId:'g_sleep',conversationId:null,returnGoalId:null};
 installDomStub({storage:{[key]:JSON.stringify(saved)}});
 wire.tasks[0].trigger={version:1,kind:'immediate',actor:'agent',capability:'calculation',state:'settled',label:'立即执行',conditions:[],notifyBefore:false};
 wire.tasks[0].status='done';wire.tasks[0].execution={version:1,count:1,records:[{id:'new_calc_projection',kind:'calculation',outcome:'calculated',executedAt:new Date().toISOString(),summary:'计算结果：7 CNY',calculationReceiptId:receipt}]};
 const calls=[],alerts=[];
 window.AlongAgentBridge={request:async input=>{calls.push(input);if(input.path==='/sync/ack')return{};return {items:input.body.after_seq===0?[{seq:5,userId:config.userId,goalId:'g_sleep',taskId:'t_sleep',kind:'task_updated',createdAt:new Date().toISOString(),remoteNotifications:false,payload:{snapshot:wire,calculation_receipt_id:receipt,notification:{kind:'task_result',event_id:'old_calculation',revision:1}}}]:[]};}};
 const workspace=createEventWorkspace({config,onNotifications:async batch=>alerts.push(...batch.results)});await workspace.sync();
 assert.equal(calls.find(c=>c.path==='/sync').body.after_seq,0);assert.equal(workspace.view().cursor,50);assert.equal(workspace.view().goals.g_sleep.tasks[0].execution.count,1);assert.equal(workspace.view().goals.g_sleep.tasks[0].trigger.kind,'immediate');
 assert.equal(JSON.parse(localStorage.getItem(key)).drafts['goal:g_sleep'],'keep this draft');assert.deepEqual(alerts,[]);
 const restarted=createEventWorkspace({config});await restarted.sync();assert.equal(calls.filter(c=>c.path==='/sync').at(-1).body.after_seq,50);assert.equal(restarted.view().goals.g_sleep.tasks[0].execution.records[0].calculationReceiptId,receipt);
});

test('full sync projects only legacy, user and explicitly retained advance reminders while keeping Agent results and task identity',async()=>{
  const at=new Date(Date.now()+3600000).toISOString(),now=new Date().toISOString(),batches=[];
  const trigger=(actor,notifyBefore)=>({version:1,kind:'time',actor,capability:actor==='user'?'reminder':'research',
    state:'scheduled',label:'按计划执行',conditions:[],notifyBefore});
  const wire=snapshot('真实排期的目标');
  const task=(id,extra={})=>({id,goalId:'g_sleep',content:'行动 '+id,status:'open',currentRevision:1,scheduledAt:at,...extra});
  const daily={state:'scheduled',source:'agent',repeat:'daily',timezone:'Asia/Shanghai',wallTime:at,explanation:'按照原委托保留时刻'};
  wire.tasks=[task('legacy'),task('user',{trigger:trigger('user',false)}),
    task('agent_quiet',{trigger:trigger('agent',false),reminderPlan:daily}),
    task('agent_preserved',{trigger:trigger('agent',true),reminderPlan:daily})];
  const result={seq:2,userId:config.userId,kind:'message',goalId:'g_sleep',taskId:'agent_quiet',createdAt:now,
    payload:{snapshot:wire,notification:{kind:'task_result',event_id:'agent_result',revision:1},audience:'background',
      message:{id:'msg_agent_result',eventId:'agent_result',role:'assistant',direction:'outbound',audience:'background',text:'研究结果保存在原任务详情',seq:2}}};
  let items=[{seq:1,userId:config.userId,kind:'goal_updated',goalId:'g_sleep',payload:{snapshot:wire}},result];
  setup(input=>input.path==='/sync/ack'?{}:{items:items.filter(item=>item.seq>input.body.after_seq),remoteNotifications:false});
  const ws=createEventWorkspace({config,onNotifications:async batch=>batches.push(batch)});
  await ws.sync();
  assert.equal(ws.view().error,'');
  const expected=[{goalId:'g_sleep',taskId:'legacy',revision:1,scheduledAt:at,body:'行动 legacy'},
    {goalId:'g_sleep',taskId:'user',revision:1,scheduledAt:at,body:'行动 user'},
    {goalId:'g_sleep',taskId:'agent_preserved',revision:1,scheduledAt:at,body:'行动 agent_preserved',repeat:'daily',timezone:'Asia/Shanghai',wallTime:at}];
  assert.deepEqual(batches.at(-1).reminders,expected);
  assert.deepEqual(batches.at(-1).activeTasks.map(t=>t.taskId),['legacy','user','agent_quiet','agent_preserved']);
  assert.equal(batches.at(-1).results[0].eventId,'agent_result');
  await ws.sync();assert.deepEqual(batches.at(-1).reminders,expected);assert.deepEqual(batches.at(-1).results,[]);
  const reopened=createEventWorkspace({config,onNotifications:async batch=>batches.push(batch)});
  await reopened.sync();assert.deepEqual(batches.at(-1).reminders,expected);assert.deepEqual(batches.at(-1).results,[]);
  const corrected=structuredClone(wire);corrected.goal.currentRevision=2;corrected.revision.revision=2;
  corrected.tasks.find(t=>t.id==='agent_preserved').currentRevision=2;
  corrected.tasks.find(t=>t.id==='agent_preserved').trigger.notifyBefore=false;
  items.push({seq:3,userId:config.userId,kind:'goal_updated',goalId:'g_sleep',payload:{snapshot:corrected}});
  await reopened.sync();assert.deepEqual(batches.at(-1).reminders,expected.slice(0,2));
  assert.equal(batches.at(-1).activeTasks.length,4);
});

test('a finance goal from the real event workspace is not falsely labeled as demonstration data',()=>{
  const wire=snapshot('核对我输入的月度预算');wire.goal.domain='finance';
  wire.revision.metric={type:'budget',target:10000,unit:'元',period:'month'};
  wire.tasks[0].content='核对本月预算余额';
  const goal=safeWorkspaceGoal(wire);
  assert.equal(goal.layout.summary,'按你的目标持续调整');
  assert.equal(goal.tasks[0].content,'核对本月预算余额');assert.equal(goal.metric.target,10000);
});

test('execution-v1 ACKed private history replays the same result and current proof without losing drafts or repeating an alert',async()=>{
 const wire=snapshot(),goal=safeWorkspaceGoal(wire),key='along.event-workspace.v1:'+config.userId,event='followup_due_history';
 const seed={version:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,taskCapabilityVersion:1,executionVersion:1,executionReplayAfter:80,userId:config.userId,cursor:109,activeGoalId:goal.id,conversationId:null,returnGoalId:null,goals:{[goal.id]:goal},messages:{},drafts:{'goal:g_sleep':'保留策略草稿'},notificationReceipts:[event]};
 installDomStub({storage:{[key]:JSON.stringify(seed)}});wire.tasks[0].status='done';wire.tasks[0].execution={version:1,count:1,records:[{id:'actual_history_exec',kind:'research',executedAt:new Date().toISOString(),outcome:'researched',recommendationEventId:event}]};
 const calls=[],notices=[];window.AlongAgentBridge={request:async input=>{
  calls.push(input);if(input.path==='/sync')return {items:input.body.after_seq===0?[{seq:109,userId:config.userId,goalId:goal.id,taskId:'t_sleep',kind:'message',createdAt:new Date().toISOString(),remoteNotifications:false,payload:{snapshot:wire,task_execution_revision:1,notification:{kind:'task_result',event_id:event,revision:1},message:{id:'history_msg',eventId:event,role:'assistant',direction:'outbound',text:'合成历史成本与规则缺口',seq:1,audience:'background'}}}]:[]};if(input.path==='/sync/ack')return {acked:input.body.seqs.length};throw Error(input.path);
 }};
 const w=createEventWorkspace({config,onNotifications:x=>notices.push(x)});await w.sync();const v=w.view();assert.equal(v.error,'');
 const m=v.messages.find(x=>x.eventId===event);assert.equal(m.text,'合成历史成本与规则缺口');assert.deepEqual(m.resultEvidence,{kind:'research',id:event});assert.equal(m.notificationRevision,1);assert.equal(v.goals[goal.id].tasks[0].execution.records[0].recommendationEventId,event);
 assert.equal(w.draft(),'保留策略草稿');assert.equal(notices.flatMap(x=>x.results).length,0);assert.equal(JSON.parse(localStorage.getItem(key)).cursor,109);assert.equal(JSON.parse(localStorage.getItem(key)).executionVersion,2);
 await w.sync();assert.deepEqual(calls.filter(c=>c.path==='/sync').map(c=>c.body.after_seq),[0,109]);assert.equal(calls.some(c=>c.path==='/events'),false);
 const restored=createEventWorkspace({config});assert.equal(restored.view().messages.find(x=>x.eventId===event).notificationRevision,1);assert.equal(restored.draft(),'保留策略草稿');assert.equal(restored.view().goals[goal.id].tasks[0].execution.count,1);
});

test('an upgraded cache replays previously acknowledged progress once without losing the draft',async()=>{
  const key='along.event-workspace.v1:'+config.userId,goal=safeWorkspaceGoal(snapshot());
  const saved={version:1,dynamicTasksVersion:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,
    taskCapabilityVersion:1,resultPresentationVersion:1,executionVersion:2,userId:config.userId,cursor:4,
    activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{'goal:g_sleep':'保存草稿'}};
  installDomStub({storage:{[key]:JSON.stringify(saved)}});
  const after=[];
  const item=change(4,goal.title);
  const progress={text:'已连续一周规律入睡。',occurredAt:'2026-11-29T08:00:00Z'};
  item.payload.snapshot={...item.payload.snapshot,latestProgress:progress};
  window.AlongAgentBridge={request:async ({path,body})=>{
    if(path==='/sync'){after.push(body.after_seq);return {items:body.after_seq===0?[item]:[]};}
    if(path==='/sync/ack')return {acked:body.seqs.length};
    throw Error(path);
  }};
  const workspace=createEventWorkspace({config});
  await workspace.sync();
  assert.deepEqual(workspace.view().goals[goal.id].latestProgress,progress);
  assert.equal(workspace.draft(),'保存草稿');
  assert.equal(workspace.view().cursor,4);
  await workspace.sync();
  assert.deepEqual(after,[0,4]);
});

test('only this projection version can resume its interrupted execution replay cursor',async()=>{
 const goal=safeWorkspaceGoal(snapshot()),key='along.event-workspace.v1:'+config.userId;
 for(const marker of [undefined,1,2]){
  const saved={version:1,dynamicTasksVersion:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,taskCapabilityVersion:1,resultPresentationVersion:1,goalProgressVersion:1,executionVersion:1,executionReplayAfter:40,...(marker?{executionReplayVersion:marker}:{}),userId:config.userId,cursor:109,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  installDomStub({storage:{[key]:JSON.stringify(saved)}});const after=[];window.AlongAgentBridge={request:async r=>{if(r.path==='/sync'){after.push(r.body.after_seq);return {items:[]};}if(r.path==='/sync/ack')return {acked:0};throw Error(r.path);}};
  const w=createEventWorkspace({config});await w.sync();assert.equal(after[0],marker===2?40:0);const cache=JSON.parse(localStorage.getItem(key));assert.equal(cache.executionVersion,2);assert.equal(cache.executionReplayVersion,undefined);
 }
});

test('the chat waiting state follows the newest input and only its own visible reply ends it',async()=>{
  const goal={id:'g_wait',domain:'custom',status:'active',revision:1,title:'等待目标',metric:null,context:[],tasks:[]};
  const other={id:'g_other',domain:'custom',status:'active',revision:1,title:'另一个目标',metric:null,context:[],tasks:[]};
  const wire={goal:{id:goal.id,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:goal.id,revision:1,title:goal.title,status:'active'},tasks:[]};
  const key='along.event-workspace.v1:'+config.userId;
  const seed={version:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,executionVersion:2,
    taskCapabilityVersion:1,resultPresentationVersion:1,userId:config.userId,cursor:0,activeGoalId:goal.id,
    conversationId:null,returnGoalId:goal.id,goals:{[goal.id]:goal,[other.id]:other},messages:{},drafts:{}};
  installDomStub({storage:{[key]:JSON.stringify(seed)}});
  let items=[];
  window.AlongAgentBridge={request:async input=>{
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    if (input.path==='/sync') return {items:items.filter(item=>item.seq>input.body.after_seq)};
    if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
    throw Error(input.path);
  }};
  const workspace=createEventWorkspace({config});
  const sent=await workspace.submit('今晚想早点睡');
  assert.equal(workspace.view().awaiting?.eventId,sent,'刚提交的原话立即进入等待');
  await workspace.sync();
  assert.equal(workspace.view().awaiting?.eventId,sent,'送达后仍在等待回复');
  items=[
    {seq:1,userId:config.userId,kind:'message',goalId:goal.id,payload:{snapshot:wire,presentation:'execution',
      message:{id:'msg_exec',eventId:'out:wait:worker',role:'assistant',direction:'outbound',text:'后台执行完成',seq:1}}},
    {seq:2,userId:config.userId,kind:'message',goalId:goal.id,payload:{snapshot:wire,conversation_id:'another_chat',
      message:{id:'msg_other',eventId:'reply_other',role:'assistant',direction:'outbound',text:'其他会话的回复',seq:2}}},
  ];
  await workspace.sync();
  assert.equal(workspace.view().awaiting?.eventId,sent,'后台结果和其他会话的回复都不会提前结束等待');
  workspace.select(other.id);
  assert.equal(workspace.view().awaiting,null,'切到其他目标时不显示原请求的等待');
  workspace.select(goal.id);
  assert.equal(workspace.view().awaiting?.eventId,sent,'回到原目标时等待仍在');
  items.push({seq:3,userId:config.userId,kind:'message',goalId:goal.id,payload:{snapshot:wire,
    message:{id:'msg_user',eventId:sent,role:'user',direction:'inbound',text:'今晚想早点睡',seq:3}}});
  await workspace.sync();
  assert.equal(workspace.view().awaiting?.eventId,sent,'服务端回显原话后仍在等待答复');
  items.push({seq:4,userId:config.userId,kind:'message',goalId:goal.id,payload:{snapshot:wire,conversation_id:sent,
    message:{id:'msg_reply',eventId:'reply_wait',role:'assistant',direction:'outbound',text:'那就十一点前放下手机',seq:4,causationId:sent}}});
  await workspace.sync();
  assert.equal(workspace.view().awaiting,null,'同一会话的可见回复结束等待');
});

test('a newer input supersedes the earlier request so no stale waiting outlives its answer',async()=>{
  installDomStub();
  window.AlongAgentBridge={request:async input=>{
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    if (input.path==='/sync') return {items:[]};
    if (input.path==='/sync/ack') return {acked:0};
    throw Error(input.path);
  }};
  const workspace=createEventWorkspace({config});
  const first=await workspace.submit('第一句');
  const second=await workspace.submit('第二句');
  assert.equal(workspace.view().awaiting?.eventId,second,'等待跟随最新原话');
  const root=workspace.view().conversationId;
  window.AlongAgentBridge.request=async input=>{
    if (input.path==='/sync') return {items:[
      {seq:1,userId:config.userId,kind:'message',payload:{message:{id:'msg_first',eventId:first,role:'user',direction:'inbound',text:'第一句',seq:1}}},
      {seq:2,userId:config.userId,kind:'message',payload:{message:{id:'msg_second',eventId:second,role:'user',direction:'inbound',text:'第二句',seq:2,causationId:root}}},
      {seq:3,userId:config.userId,kind:'message',payload:{conversation_id:root,
        message:{id:'msg_second_reply',eventId:'reply_second',role:'assistant',direction:'outbound',text:'收到第二句',seq:3,causationId:root}}},
    ].filter(item=>item.seq>input.body.after_seq)};
    if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
    throw Error(input.path);
  };
  await workspace.sync();
  assert.equal(workspace.view().awaiting,null,'最新原话得到回复后不再等待，也不会为被取代的旧请求保留等待');
});

test('an offline queued input shows the pending-sync state instead of a false waiting row',async()=>{
  installDomStub();
  window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  const workspace=createEventWorkspace({config});
  const sent=await workspace.submit('离线的一句话');
  await workspace.sync();
  assert.notEqual(workspace.view().error,'');
  assert.ok(pendingEvents(config).some(item=>item.event_id===sent));
  assert.equal(workspace.view().awaiting,null,'明确的离线待同步不再声称 Agent 正在回复');
  assert.equal(workspace.view().messages.find(message=>message.eventId===sent).status,'pending');
});

test('a rejected input ends the waiting state instead of leaving it spinning',async()=>{
  installDomStub();
  window.AlongAgentBridge={request:async input=>{
    if (input.path==='/events') return {status:'rejected',event_id:input.body.event_id,reason:'invalid_envelope'};
    if (input.path==='/sync') return {items:[]};
    if (input.path==='/sync/ack') return {acked:0};
    throw Error(input.path);
  }};
  const workspace=createEventWorkspace({config});
  const sent=await workspace.submit('会被拒绝的一句话');
  assert.equal(workspace.view().awaiting?.eventId,sent);
  await workspace.sync();
  assert.equal(workspace.view().awaiting,null);
  assert.equal(workspace.view().messages.find(message=>message.eventId===sent).status,'rejected');
});

// 会话被绑定到目标那一刻，等待态不能消失：本机刚提交、服务端还没回填 goalId 的原话，
// 仍然属于这个会话。范围判定只认原话自己的 conversationId，目标只决定它算不算当前可见的目标。
test('binding the conversation to a goal keeps the waiting row and the original message',async()=>{
  const goal={id:'g_bound',domain:'custom',status:'active',revision:1,title:'绑定目标',metric:null,context:[],tasks:[]};
  const wire={goal:{id:goal.id,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:goal.id,revision:1,title:goal.title,status:'active'},tasks:[]};
  const key='along.event-workspace.v1:'+config.userId;
  const seed={version:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,executionVersion:2,
    taskCapabilityVersion:1,resultPresentationVersion:1,userId:config.userId,cursor:0,activeGoalId:null,
    conversationId:null,returnGoalId:null,goals:{},messages:{},drafts:{}};
  installDomStub({storage:{[key]:JSON.stringify(seed)}});
  let items=[];
  window.AlongAgentBridge={request:async input=>{
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    if (input.path==='/sync') return {items:items.filter(item=>item.seq>input.body.after_seq)};
    if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
    throw Error(input.path);
  }};
  const workspace=createEventWorkspace({config});
  const sent=await workspace.submit('我在新对话里说的第一句');
  assert.equal(workspace.view().awaiting?.eventId,sent,'刚提交的原话进入等待');
  const root=workspace.view().conversationId;
  items=[
    {seq:1,userId:config.userId,kind:'message',payload:{message:{id:'msg_bound_user',eventId:sent,role:'user',direction:'inbound',text:'我在新对话里说的第一句',seq:1}}},
    // 一条带 goalId、但不是用户原话回链的消息行：会话因此被绑定到目标，原话自己的 goalId 仍是空的。
    {seq:2,userId:config.userId,kind:'message',goalId:goal.id,payload:{snapshot:wire,presentation:'execution',conversation_id:root,
      message:{id:'msg_bound_worker',eventId:'out:bound:worker',role:'assistant',direction:'outbound',text:'后台执行完成',seq:2}}},
  ];
  await workspace.sync();
  const view=workspace.view();
  assert.equal(view.activeGoalId,goal.id,'会话被绑定到目标');
  assert.equal(view.awaiting?.eventId,sent,'绑定目标不结束等待：还没有任何可见回复');
  assert.equal(view.scopedMessages?.filter(message=>message.eventId===sent).length,1,'原话仍在可见范围里');
});

test('an upload retry and later queued inputs remain pending across a successful pull and a restart',async()=>{
  let uploadsFail=true,replyReady=false,first,second;
  const {workspace,calls}=setup(({path,body})=>{
    if (path==='/events') {
      if (uploadsFail) throw Error('upload timed out');
      return {status:body.event_id===first?'duplicate':'accepted',event_id:body.event_id};
    }
    if (path==='/sync/ack') return {acked:body.seqs.length};
    const items=[change(1,'拉取仍然成功')];
    if (replyReady) {
      items.push({seq:2,userId:config.userId,kind:'message',payload:{conversation_id:first,
        message:{id:'msg_first',eventId:first,role:'user',direction:'inbound',text:'第一条',seq:2}}});
      items.push({seq:3,userId:config.userId,kind:'message',payload:{conversation_id:first,
        message:{id:'msg_second',eventId:second,role:'user',direction:'inbound',text:'第二条',seq:3}}});
      items.push({seq:4,userId:config.userId,kind:'message',payload:{conversation_id:first,
        message:{id:'msg_answer',eventId:'answer_retry',role:'assistant',direction:'outbound',text:'已收到第二条',seq:4}}});
    }
    return {items:items.filter(row=>row.seq>body.after_seq)};
  });
  first=await workspace.submit('第一条');
  second=await workspace.submit('第二条');
  const queue=pendingEvents(config);
  assert.equal(workspace.view().awaiting?.eventId,second);
  await workspace.sync();
  assert.equal(workspace.view().error,'');
  assert.equal(workspace.view().cursor,1);
  assert.equal(workspace.view().awaiting,null);
  assert.deepEqual(pendingEvents(config),queue);
  assert.deepEqual(calls.filter(x=>x.path==='/events').map(x=>x.body),[queue[0].envelope]);

  workspace.dispose();
  const reopened=createEventWorkspace({config});
  assert.equal(reopened.view().awaiting,null);
  assert.deepEqual(reopened.view().visibleMessages.map(x=>x.status),['pending','pending']);
  uploadsFail=false;
  await reopened.sync();
  assert.deepEqual(calls.filter(x=>x.path==='/events').slice(1).map(x=>x.body),queue.map(x=>x.envelope));
  assert.equal(reopened.view().awaiting?.eventId,second);
  assert.deepEqual(reopened.view().visibleMessages.map(x=>x.status),['received','received']);
  replyReady=true;
  await reopened.sync();
  assert.equal(reopened.view().awaiting,null);
  assert.equal(reopened.view().visibleMessages.at(-1).text,'已收到第二条');
});

test('terminal chat receipts stay on their original messages after other failures evict the diagnostics',async()=>{
  const {workspace}=setup(({path,body})=>path==='/events'
    ?{status:body.payload.text==='第二条'?'conflict':'rejected',event_id:body.event_id,reason:'declined'}
    :{items:[]});
  const first=await workspace.submit('第一条');
  const second=await workspace.submit('第二条');
  for (let i=0;i<50;i++) {
    await queueEvent(config,{event_type:'along.user_message',occurred_at:'2026-12-01T10:00:00Z',
      timezone:'Asia/Shanghai',goal_id:'g_other',payload:{event_type:'along.user_message',text:'其他目标的原话 '+i}},{send:false});
  }
  await workspace.sync();
  assert.deepEqual(pendingEvents(config),[]);
  assert.equal(readEventFailures(config).length,50);
  assert.ok(readEventFailures(config).every(row=>row.event_id!==first&&row.event_id!==second));
  workspace.dispose();
  const reopened=createEventWorkspace({config});
  assert.deepEqual(reopened.view().visibleMessages.map(m=>[m.eventId,m.status]),[[first,'rejected'],[second,'rejected']]);
  assert.equal(reopened.view().awaiting,null);
});

test('older pending chat messages keep only the terminal rejections still evidenced at upgrade',async()=>{
  const {workspace}=setup(()=>({items:[]}));
  const proven=await workspace.submit('有拒收回执');
  const unknown=await workspace.submit('下落未知');
  workspace.dispose();
  // The earlier client removed terminal events and kept only its bounded receipt log.
  localStorage.removeItem('along.events.pending.v1:'+config.userId);
  const failedKey='along.events.failed.v1:'+config.userId;
  localStorage.setItem(failedKey,JSON.stringify([{event_id:proven,status:'conflict',reason:'conflict'}]));
  const upgraded=createEventWorkspace({config});
  assert.deepEqual(upgraded.view().messages.map(m=>[m.eventId,m.status]),[[proven,'rejected'],[unknown,'pending']]);
  upgraded.dispose();
  localStorage.removeItem(failedKey);
  const reopened=createEventWorkspace({config});
  assert.deepEqual(reopened.view().messages.map(m=>[m.eventId,m.status]),[[proven,'rejected'],[unknown,'pending']]);
});

function unrelatedFeedback(index) {
  return {event_id:'evt_feedback_'+index,event_type:'along.message',kind:'task.feedback',task_id:'t_feedback',
    occurred_at:'2026-11-15T08:30:00+08:00',timezone:'Asia/Shanghai',
    payload:{event_type:'along.message',kind:'task.feedback',task_id:'t_feedback',note:'已反馈'}};
}

test('a chat rejection is durable while the next queue item is still in flight',async()=>{
  let nextStarted,finishNext;
  const started=new Promise(resolve=>{nextStarted=resolve;});
  const {workspace}=setup(({path,body})=>{
    if (path!=='/events') return {items:[]};
    if (body.event_type==='along.user_message') return {status:'rejected',event_id:body.event_id,reason:'not_found'};
    nextStarted();
    return new Promise(resolve=>{finishNext=()=>resolve({status:'accepted',event_id:body.event_id});});
  });
  const eventId=await workspace.submit('本条回执不等待后续事件');
  await queueEvent(config,unrelatedFeedback(0),{send:false});
  const flight=workspace.sync();
  await started;
  const cache=JSON.parse(localStorage.getItem('along.event-workspace.v1:'+config.userId));
  workspace.dispose();
  finishNext();
  await flight;
  assert.equal(cache.messages[eventId].status,'rejected');
});

test('an interrupted queue removal cannot mask the chat receipt already saved on disk',async()=>{
  let connected=true;
  const {workspace}=setup(({path,body})=>{
    if (path!=='/events') return {items:[]};
    if (!connected) throw Error('offline');
    return {event_id:body.event_id,status:'rejected',reason:'not_found'};
  });
  const eventId=await workspace.submit('这条原话的队列清理被中断');
  const write=localStorage.setItem;
  localStorage.setItem=(key,value)=>{
    if (key==='along.events.pending.v1:'+config.userId&&value==='[]') throw Error('queue write interrupted');
    return write(key,value);
  };
  try { await workspace.sync(); } finally { localStorage.setItem=write; }
  assert.equal(pendingEvents(config)[0].event_id,eventId);
  for (let i=0;i<50;i++) await queueEvent(config,unrelatedFeedback(i));
  assert.equal(readEventFailures(config).some(row=>row.event_id===eventId),false);
  workspace.dispose();
  const reopened=createEventWorkspace({config});
  assert.equal(reopened.view().messages[0].status,'rejected');
  assert.equal(reopened.view().awaiting,null);
  connected=false;
  await reopened.sync();
  const cache=JSON.parse(localStorage.getItem('along.event-workspace.v1:'+config.userId));
  assert.equal(cache.messages[eventId].status,'rejected');
  connected=true;
  await reopened.sync();
  assert.equal(pendingEvents(config).length,0);
});

test('failure to cache a chat rejection keeps the exact envelope for recovery',async()=>{
  const {workspace,calls}=setup(({path,body})=>path==='/events'?{event_id:body.event_id,status:'rejected',reason:'not_found'}:{items:[]});
  const eventId=await workspace.submit('写入失败后仍能恢复这条回执');
  const original=pendingEvents(config)[0].envelope;
  const write=localStorage.setItem;
  localStorage.setItem=(key,value)=>{
    if (key==='along.event-workspace.v1:'+config.userId) throw Error('message cache is full');
    return write(key,value);
  };
  try { await workspace.sync(); } finally { localStorage.setItem=write; }
  assert.deepEqual(pendingEvents(config).map(row=>row.envelope),[original]);
  for (let i=0;i<50;i++) await queueEvent(config,unrelatedFeedback(i));
  assert.equal(readEventFailures(config).some(row=>row.event_id===eventId),false);
  workspace.dispose();
  const reopened=createEventWorkspace({config});
  await reopened.sync();
  const deliveries=calls.filter(call=>call.path==='/events'&&call.body.event_id===eventId);
  assert.deepEqual(deliveries.map(call=>call.body),[original,original]);
  assert.equal(pendingEvents(config).length,0);
  assert.equal(reopened.view().messages[0].status,'rejected');
  assert.equal(reopened.view().awaiting,null);
});

test('health completion is delivered once for the original day while tomorrow stays scheduled',async()=>{
  const today=change(1,'运动'),task=today.payload.snapshot.tasks[0],batches=[];
  const now=Date.now(),at=n=>new Date(now+n*60000).toISOString();
  const walk=(id,offset)=>({id,taskId:task.id,weekly:true,reminderRepeat:'daily',revision:1,timezone:'Asia/Shanghai',
    walking:{target:40,outdoor:true},result:'pending',arrangement:{title:'户外快走40分钟',detail:'户外快走40分钟',
      action_at:at(offset-30),prepare_at:at(offset-30),scheduled_at:at(offset),remind_at:at(offset),action_until:at(offset+60)}});
  task.occurrence=walk('occ_today',10);task.additionalOccurrences=[walk('occ_next',1450)];
  const page=[today];
  setup(input=>input.path==='/sync/ack'?{}:{items:page.filter(i=>i.seq>input.body.after_seq),remoteNotifications:false});
  const ws=createEventWorkspace({config,onNotifications:async value=>{batches.push(value);}});
  await ws.sync();
  const {occurrenceActions}=await import('../web/event-workspace.mjs');
  assert.ok(!ws.view().error,ws.view().error);
  assert.deepEqual(occurrenceActions(ws.view().goals.g_sleep.tasks[0].occurrence),[]);
  assert.equal(batches.at(-1).reminders.length,2);
  const item=structuredClone(today),updated=item.payload.snapshot.tasks[0],day=updated.occurrence;
  Object.assign(day,{result:'completed',revision:2,completionSource:'health'});day.walking.minutes=48;
  updated.occurrence=updated.additionalOccurrences[0];updated.additionalOccurrences=[day];
  Object.assign(item,{seq:2,kind:'task_updated',taskId:task.id,createdAt:at(0)});
  item.payload.occurrence_id=day.id;
  item.payload.notification={kind:'task_completed',event_id:'completed_today',revision:2,occurrence_id:day.id};
  page.push(item);await ws.sync();
  assert.deepEqual(batches.at(-1).reminders.map(r=>r.occurrenceId),['occ_next']);
  assert.deepEqual(batches.at(-1).results.map(r=>[r.kind,r.occurrenceId]),[['task_completed','occ_today']]);
  assert.equal(ws.historyTasks()[0].occurrence.walking.minutes,48);
  await ws.sync();assert.deepEqual(batches.at(-1).results,[]);
});

test('foreground health completions survive ack or pagination failure and reload, then use the latest evidence once',async()=>{
  const at=new Date().toISOString();
  const completed=change(1,'步行');
  const task=completed.payload.snapshot.tasks[0];
  task.status='done';
  task.occurrence={id:'occ_walk',taskId:task.id,revision:2,timezone:'Asia/Shanghai',
    result:'completed',completionSource:'health',arrangement:{title:'步行',detail:'步行40分钟',prepare_at:at,action_at:at,scheduled_at:at}};
  Object.assign(completed,{taskId:task.id,kind:'task_updated',createdAt:at});
  completed.payload.occurrence_id='occ_walk';
  completed.payload.notification={kind:'task_completed',event_id:'walk_result',revision:2,occurrence_id:'occ_walk'};
  for (const failure of ['ack','page']) for (const corrected of [false,true]) {
    let interrupted=false;
    const page=[completed],shown=[],acks=[];
    setup(({path,body})=>{
      if (path==='/sync/ack') {
        acks.push(body.seqs);
        if (failure==='ack'&&acks.length===1) throw Error('ack offline');
        return {};
      }
      if (failure==='page'&&!interrupted) {
        if (body.after_seq===0) return {items:[completed],nextCursor:1};
        interrupted=true;
        throw Error('page offline');
      }
      return {items:page.filter(i=>i.seq>body.after_seq)};
    });
    const open=()=>createEventWorkspace({config,onCompletion:rows=>shown.push(...rows.map(r=>r.eventId))});
    const first=open();
    await first.sync();
    assert.ok(first.view().error);
    assert.deepEqual(acks,[[1]]);
    assert.deepEqual(shown,[]);
    first.dispose();
    if (corrected) page.push(change(2,'已纠正',2));
    const resumed=open();
    await resumed.sync();
    assert.deepEqual(acks.filter(([seq])=>seq===1),failure==='ack'?[[1],[1]]:[[1]]);
    assert.ok(!resumed.view().error,resumed.view().error);
    assert.deepEqual(shown,corrected?[]:['walk_result']);
    resumed.dispose();
    await open().sync();
    assert.deepEqual(shown,corrected?[]:['walk_result']);
  }
});
