import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

const AGENT='along.agent.v1',EVENT='along.event-connection.v1',USER='u_offline_upgrade';
const CACHE=`along.event-workspace.v1:${USER}`,SHARE='along.health-sharing.v1';
const CURRENT={baseURL:'https://along.example.com',token:'b'.repeat(64),bindingScopeId:'native-scope'};
const ORIGIN='https://along.example.com:443';
const grant={id:'dlg_offline',goalKey:'health',topics:['sleep','workout'],weeklyWorkoutMinutes:180};
const settle=async()=>{for(let i=0;i<4;i++)await new Promise(resolve=>setImmediate(resolve));};
let serial=0;
function seed() {
  const goal=id=>({id,domain:'custom',status:'active',revision:1,title:`原目标 ${id}`,metric:null,context:[],tasks:[{
    id:`t_${id}`,goalId:id,status:'open',revision:1,content:`原任务 ${id}`,scheduledAt:'2099-01-01T12:00:00Z',
    reminderPlan:{state:'scheduled',source:'user',repeat:'once',explanation:'用户原提醒'}}]});
  const a=goal('g_one'),b=goal('g_selected');
  const messages={
    direct_user:{eventId:'direct_user',goalId:b.id,role:'user',text:'本人原话',audience:'conversation',status:'received'},
    direct_reply:{eventId:'direct_reply',goalId:b.id,role:'assistant',text:'原直接答复',audience:'conversation',status:'received'},
    background:{eventId:'background',goalId:b.id,role:'assistant',text:'后台执行记录不可混入聊天',audience:'background',presentation:'execution',status:'received'},
  };
  return {
    [AGENT]:JSON.stringify(CURRENT),
    [EVENT]:JSON.stringify({userId:USER,bindingScopeId:CURRENT.bindingScopeId,bindingOrigin:ORIGIN}),
    [SHARE]:JSON.stringify({dailyDelegation:grant,dailyRecipient:CURRENT.bindingScopeId}),
    [CACHE]:JSON.stringify({version:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,executionVersion:2,taskCapabilityVersion:1,
      userId:USER,cursor:7,activeGoalId:b.id,returnGoalId:b.id,conversationId:null,composing:false,goals:{[a.id]:a,[b.id]:b},messages,
      drafts:{'goal:g_selected':'原未发送草稿'},notificationResults:[],notificationReceipts:[]}),
  };
}
async function start(storage,{native=CURRENT,late=false,request,save}={}) {
  const dom=installDomStub({storage}),calls=[],notifications=[],nativeCalls=[];
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView(){}}:null;
  delete window.AlongHealthBridge;document.visibilityState='visible';
  let resolveNative;
  const nativePromise=late?new Promise(resolve=>{resolveNative=resolve;}):Promise.resolve(native);
  window.AlongAgentBridge={
    connection:async(action)=>{nativeCalls.push(action);if(action==='load')return nativePromise;if(action==='save'&&save)return save();throw Error('unexpected native write '+action);},
    request:async input=>{calls.push(input);if(request)return request(input);throw Error('isolated offline transport');},
    notification:async(action,value)=>{notifications.push({action,value});return {};},
  };
  await import('../web/app.mjs?offline-upgrade='+ ++serial);await settle();
  return {...dom,calls,notifications,nativeCalls,restore:async()=>{resolveNative(native);await settle();},read:key=>JSON.parse(dom.storage.get(key))};
}
async function observableWorkspace(dom) {
  assert.match(dom.app.innerHTML,/<h1>原目标 g_selected<\/h1>/,'offline cold launch must render the original selected goal');
  assert.match(dom.app.innerHTML,/原目标 g_one/,'the other original goal stays selectable');
  assert.match(dom.app.innerHTML,/原任务 g_selected/);
  assert.match(dom.app.innerHTML,/data-goal-id="g_selected" role="menuitemradio" aria-checked="true"/);
  await dom.click({action:'event-task-detail',taskId:'t_g_selected'});
  assert.match(dom.app.innerHTML,/<h1>原任务 g_selected<\/h1>/,'the original task detail opens');
  assert.match(dom.app.innerHTML,/用户原提醒/);
  await dom.click({action:'event-task-back'});
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/本人原话/);assert.match(dom.app.innerHTML,/原直接答复/);
  assert.doesNotMatch(dom.app.innerHTML,/后台执行记录不可混入聊天/);
  assert.match(dom.app.innerHTML,/>原未发送草稿<\/textarea>/,'the selected goal draft survives');
  await dom.click({action:'agent-back'});
  await dom.fireWindow('along-notification-open',{detail:{userId:USER,goalId:'g_selected',taskId:'t_g_selected',kind:'reminder',eventId:'event_reminder'}});
  assert.match(dom.app.innerHTML,/<h1>原任务 g_selected<\/h1>/,'an original notification still opens its bound task');
  assert.ok(dom.notifications.some(call=>call.action==='eventTaskOpened'&&call.value.taskId==='t_g_selected'));
  await dom.click({action:'event-task-back'});
}
function preserved(dom,original,{online=false}={}) {
  const before=JSON.parse(original[CACHE]),after=dom.read(CACHE);
  for(const field of ['cursor','activeGoalId','returnGoalId','messages','drafts'])assert.deepEqual(after[field],before[field]);
  assert.deepEqual(after.goals.g_selected.tasks,before.goals.g_selected.tasks);
  assert.deepEqual(dom.read(SHARE).dailyDelegation,grant);assert.equal(dom.read(SHARE).dailyRevokedAt,undefined);
  for (const call of dom.calls) {
    if (call.path==='/profile') assert.deepEqual(call.body,{},'recovery may only read the nickname');
    else assert.ok(['/connection/status','/sync','/requests/status','/results/status'].includes(call.path),'recovery must never submit a user message or reconfigure the Host');
  }
  assert.ok(dom.notifications.every(call=>['eventTaskOpened',...(online?['eventTaskSync']:[])].includes(call.action)),'offline recovery must never reissue or withdraw a notification');
}

test('current pairing keeps original goals, task details, direct chat and drafts on the next offline cold launch',async()=>{
  const original=seed(),first=await start(original,{late:true});
  await observableWorkspace(first);
  await first.restore();
  await observableWorkspace(first);preserved(first,original);
  assert.equal(first.read(AGENT).bindingScopeId,CURRENT.bindingScopeId,'native callback really persisted the current scope');
  // Use exactly what the first real App instance wrote, without correcting the event cache.
  const second=await start(Object.fromEntries(first.store),{late:true});
  await observableWorkspace(second);
  await second.restore();await observableWorkspace(second);preserved(second,original);
  assert.equal(second.read(EVENT).bindingScopeId,CURRENT.bindingScopeId);
});


for(const [label,record] of Object.entries({
  fingerprint:{userId:USER,fingerprint:'A'.repeat(64)},
  missing_origin:{userId:USER,bindingScopeId:CURRENT.bindingScopeId},
  foreign_scope:{userId:USER,bindingScopeId:'another-scope',bindingOrigin:ORIGIN},
  foreign_origin:{userId:USER,bindingScopeId:CURRENT.bindingScopeId,bindingOrigin:'https://other.example.com:443'},
}))test(`offline cache rejects a binding with ${label} without mutating the data`,async()=>{
  const original=seed();
  original[EVENT]=JSON.stringify(record);
  const dom=await start(original);
  assert.doesNotMatch(dom.app.innerHTML,/原目标 g_selected/);
  assert.equal(dom.storage.get(EVENT),original[EVENT]);
  assert.equal(dom.storage.get(CACHE),original[CACHE]);
  assert.deepEqual(dom.nativeCalls,['load']);
});

test('revoked daily authorization remains revoked while recovering the same offline workspace',async()=>{
  const original=seed(),revocation={dailyRevokedIds:[grant.id],dailyRevokedAt:12345};
  original[SHARE]=JSON.stringify(revocation);
  const dom=await start(original);await observableWorkspace(dom);
  assert.deepEqual(dom.read(SHARE),revocation);
});


for(const [label,next] of Object.entries({
  different_origin:{...CURRENT,baseURL:'https://other.example.com',bindingScopeId:'other-origin-scope'},
  different_token:{...CURRENT,token:'c'.repeat(64),bindingScopeId:'other-token-scope'},
}))test(`real native ${label} transition detaches the old event workspace and stays detached on another cold launch`,async()=>{
  const original=seed(),dom=await start(original,{native:next,late:true});
  await observableWorkspace(dom);const before=dom.storage.get(CACHE);await dom.restore();
  assert.doesNotMatch(dom.app.innerHTML,/<h1>原目标 g_selected<\/h1>/);
  assert.equal(dom.read(EVENT),null);assert.equal(dom.storage.get(CACHE),before);
  assert.deepEqual(dom.read(AGENT),next);assert.ok(!dom.nativeCalls.includes('workspace'),'changed identities cannot ask to migrate the old workspace');
  const again=await start(Object.fromEntries(dom.store),{native:next});
  assert.doesNotMatch(again.app.innerHTML,/<h1>原目标 g_selected<\/h1>/);assert.equal(again.read(EVENT),null);
});

test('explicit re-pairing to another user isolates old goals even if the same origin and token are returned',async()=>{
  let paired=false;
  const original=seed(),dom=await start(original,{native:CURRENT,save:()=>CURRENT,request:async input=>{
    if(input.path==='/pair'){paired=true;return {token:CURRENT.token,eventProtocol:1};}
    if(!paired)throw Error('isolated offline transport');
    if(input.path==='/connection/status')return {along:true,ready:true,eventProtocol:1,userId:'u_new',runtime:'dsh-superagent'};
    if(input.path==='/sync')return {items:[]};
    throw Error('unexpected route '+input.path);
  }});
  await observableWorkspace(dom);
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/id="pair-form"/);
  const before=dom.storage.get(CACHE);
  await dom.app.dispatch('submit',{target:{id:'pair-form',fields:{baseURL:CURRENT.baseURL,code:'12345678'},querySelector:()=>null},preventDefault(){}});
  await settle();
  assert.equal(dom.read(EVENT).userId,'u_new');assert.doesNotMatch(dom.app.innerHTML,/原目标 g_selected|本人原话|原未发送草稿/);
  assert.equal(dom.storage.get(CACHE),before);
  const again=await start(Object.fromEntries(dom.store));
  assert.equal(again.read(EVENT).userId,'u_new');assert.doesNotMatch(again.app.innerHTML,/原目标 g_selected|本人原话/);
});

test('network recovery continues the same user cache and cursor without resending chat or changing task reminders',async()=>{
  const original=seed(),first=await start(original);await observableWorkspace(first);
  const calls=[];
  const again=await start(Object.fromEntries(first.store),{request:async input=>{
    calls.push(input);
    if(input.path==='/connection/status')return {along:true,ready:true,eventProtocol:1,userId:USER,runtime:'dsh-superagent'};
    if(input.path==='/sync')return {items:[]};
    if(input.path==='/profile')return {nickname:null,revision:0};
    throw Error('unexpected mutation '+input.path);
  }});
  await observableWorkspace(again);preserved(again,original,{online:true});
  const projection=again.notifications.find(call=>call.action==='eventTaskSync')?.value;
  assert.deepEqual(projection?.results,[]);
  assert.equal(projection?.reminders.length,2);
  assert.ok(projection.reminders.every(row=>Date.parse(row.scheduledAt)===Date.parse('2099-01-01T12:00:00Z')));
  assert.equal(calls.find(call=>call.path==='/sync').body.after_seq,0,'new result projection hydrates once without reducing the acknowledged cursor');
  await again.tick(3000);await settle();
  assert.ok(calls.some(call=>call.path==='/sync'&&call.body.after_seq===7));
  assert.equal(again.read(CACHE).cursor,7);
  assert.ok(!calls.some(call=>call.path==='/events'));
});

test('another origin reporting the same UID cannot see cached goals or receive pending events',async()=>{
  const original=seed();
  const pendingKey=`along.events.pending.v1:${USER}`;
  original[pendingKey]=JSON.stringify([{event_id:'private',envelope:{event_id:'private',kind:'user.message'}}]);
  const next={...CURRENT,baseURL:'https://other.example.com',token:'c'.repeat(64),bindingScopeId:'other-origin-scope'};
  let paired=false;
  const dom=await start(original,{save:()=>next,request:async input=>{
    if(input.path==='/pair'){paired=true;return {token:next.token,eventProtocol:1};}
    if(!paired)throw Error('offline');
    if(input.path==='/connection/status')return {along:true,ready:true,eventProtocol:1,userId:USER};
    if(input.path==='/sync')return {items:[]};
    throw Error('unexpected request '+input.path);
  }});
  assert.match(dom.app.innerHTML,/原目标 g_selected/);
  await dom.click({action:'open-settings'});
  await dom.submitForm('pair-form',{baseURL:next.baseURL,code:'12345678'});
  await dom.click({action:'settings-back'});
  assert.equal(dom.read(EVENT).bindingOrigin,'https://other.example.com:443');
  assert.doesNotMatch(dom.app.innerHTML,/原目标 g_selected|原未发送草稿/);
  assert.ok(!dom.calls.some(call=>call.path==='/events'));
  assert.equal(dom.storage.get(pendingKey),original[pendingKey]);
  const again=await start(Object.fromEntries(dom.store),{native:next});
  assert.doesNotMatch(again.app.innerHTML,/原目标 g_selected|原未发送草稿/);
});

test('a successful status check cannot claim an unverified old event cache',async()=>{
  const original=seed();
  original[EVENT]=JSON.stringify({userId:USER,fingerprint:'A'.repeat(64)});
  const dom=await start(original,{request:async ({path})=>{
    if(path==='/connection/status')return {along:true,ready:true,eventProtocol:1,userId:USER};
    if(path==='/sync')return {items:[]};
    throw Error('unexpected request '+path);
  }});
  assert.doesNotMatch(dom.app.innerHTML,/原目标 g_selected/);
  assert.equal(dom.storage.get(CACHE),original[CACHE]);
  const again=await start(Object.fromEntries(dom.store));
  assert.doesNotMatch(again.app.innerHTML,/原目标 g_selected/);
  assert.equal(again.storage.get(CACHE),original[CACHE]);
});
