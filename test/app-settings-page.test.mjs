import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installDomStub} from './dom-stub.mjs';

const sheetLabel=readFileSync(new URL('../web/index.html',import.meta.url),'utf8').match(/<dialog id="sheet" aria-labelledby="([^"]+)"/)?.[1];
function assertSheetName(title) {
  assert.equal(sheetLabel,'sheet-title');
  assert.match(document.querySelector('#sheet').innerHTML,new RegExp(`<h2 id="${sheetLabel}">${title}</h2>`));
}

// 设置页的验收（工单 TASK-88）：
//   - 能从应用内进入设置，看得到昵称、数据源、服务端配对三段与当前状态；
//   - 昵称可设可改，重启后显示最近一次保存的值，原 UID 保持有效；
//   - 数据源能授权、能连接，失败时显示实际状态并可重试；
//   - 未配对用户能在设置里完成配对，已配对用户升级后能继续连接。
//
// 复核补的回归（2026-11，独立复核提出的四项缺陷）：
//   - 健康读数全空时不能说「已连接」；读取失败要在当前页面立刻看得见；
//   - 昵称按「已核验的 Host + UID」隔离，换 Host、换 UID 都不串；
//   - 配对成功但服务检查没通过时，要说「已配对、服务暂不可用」，不能报「已连接」；
//   - OKX 状态重开设置页要回读，撤回排队要说清本机已停采集但仍待 Host 接收。
const PROFILE_KEY='along.user-profile.v1';
const AGENT_KEY='along.agent.v1';
const EVENT_KEY='along.event-connection.v1';
const HOST='https://along.example.com';
const ORIGIN='https://along.example.com:443';
const UID='u_12345678';

const settle=async()=>{for(let i=0;i<6;i++)await new Promise(r=>setImmediate(r));};
// 只看数据源那一段：「已连接」在 Along 服务那一段也会出现，不能整页匹配。
const sources=dom=>dom.app.innerHTML.split('aria-label="数据源"')[1]?.split('aria-label="Along 服务"')[0]??'';
let serial=0;

async function app({storage={},paired=false,health=null,healthRefresh=null,request=null,source=null,locationBridge=null}={}) {
  const base={};
  if (paired) {
    base[AGENT_KEY]=JSON.stringify({baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'});
    base[EVENT_KEY]=JSON.stringify({bindingScopeId:'scope-1',userId:UID,bindingOrigin:ORIGIN});
  }
  if (health) base['along.health.v1']=JSON.stringify(health);
  const dom=installDomStub({storage:{...base,...storage}});
  const calls=[];
  globalThis.window.AlongHealthBridge={
    connect:async()=>{calls.push('health-connect');return {steps:1,selectedTypes:['steps'],contextReviewAllowed:true};},
    healthEvents:async()=>{calls.push('health-events');return {enabled:true};},
    clear:async()=>{},
    ...(healthRefresh?{refresh:healthRefresh}:{})};
  globalThis.window.AlongAgentBridge={
    connection:async (action,value)=>action==='load'
      ?(paired?{baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}:null)
      :{...value,bindingScopeId:value.token},
    request:async input=>{calls.push(input.path);
      if (input.path==='/pair') return {token:'c'.repeat(64),eventProtocol:1};
      if (input.path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID};
      return {};},
    notification:async()=>({scheduled:true}),
    ...(source?{source}:{}),
    ...(locationBridge?{location:locationBridge}:{})};
  if (request) globalThis.window.AlongAgentBridge.request=request;
  await import('../web/app.mjs?settings='+ ++serial);
  await settle();
  return {...dom,calls,read:key=>JSON.parse(dom.storage.get(key))};
}

test('the settings page is reachable from the app and shows the three functions with their current status',async()=>{
  const dom=await app({paired:true});
  assert.match(dom.app.innerHTML,/topbar-profile/,'顶部栏要有个人入口');
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/设置/);
  assert.match(dom.app.innerHTML,/昵称/,'设置页要有昵称');
  assert.match(dom.app.innerHTML,/数据源/,'设置页要有数据源');
  assert.match(dom.app.innerHTML,/Along 服务/,'设置页要有服务端配对');
  assert.doesNotMatch(dom.app.innerHTML,/当前身份|settings-note/,'已配对时昵称下不显示 UID 或额外身份说明');
  assert.doesNotMatch(dom.app.innerHTML,/topbar-caption/,'页头不重复显示设置小字');
  assert.match(dom.app.innerHTML,/settings-header/,'返回与标题使用紧凑页头');
  assert.doesNotMatch(dom.app.innerHTML,/data-action="workspace-reset"/);
});

test('pairing is collapsed for a paired user and immediately available for an unpaired user',async()=>{
  const paired=await app({paired:true});
  await paired.click({action:'open-settings'});
  assert.match(paired.app.innerHTML,/data-settings-pair/);
  assert.doesNotMatch(paired.app.innerHTML,/data-settings-pair open/,'已配对默认收起重新配对');
  const unpaired=await app();
  await unpaired.click({action:'open-settings'});
  assert.match(unpaired.app.innerHTML,/data-settings-pair open/,'未配对直接展开配对表单');
  assert.match(unpaired.app.innerHTML,/昵称先保存在本机/,'未配对仍说明昵称的本机归属');
});

test('an expanded pairing panel keeps its open state and unsent code across a redraw',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  const originalQuery=dom.app.querySelector.bind(dom.app);
  const field={name:'code',value:'123456',form:{id:'pair-form'}};
  const panel={open:true,querySelectorAll:()=>[field]};
  const nextInput={value:'',focus(){}};
  const nextPanel={open:false,querySelector:selector=>selector.includes('[name="code"]')?nextInput:null};
  dom.app.querySelector=selector=>{
    if(selector==='[data-settings-pair][open]'||selector==='[data-agent-connection][open]')return panel;
    if(selector==='[data-agent-connection]')return nextPanel;
    return originalQuery(selector);
  };
  await dom.click({action:'settings-retry-connection'});
  await settle();
  assert.match(dom.app.innerHTML,/data-settings-pair open/,'重画后仍保留展开状态');
  assert.equal(nextPanel.open,true,'重画不能关掉用户正在填写的面板');
  assert.equal(nextInput.value,'123456','重画不能清空未提交的一次性连接码');
});

test('workspace reset confirms once, reuses a lost receipt, and opens an empty workspace',async()=>{
  const resets=[];
  let metadata={version:0,afterSeq:0};
  const goalId='g_old';
  const oldGoal={seq:1,userId:UID,kind:'goal_updated',goalId,payload:{snapshot:{
    goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'旧目标'},tasks:[],
  }}};
  const dom=await app({paired:true,request:async ({path,body})=>{
    if (path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID,workspaceReset:1};
    if (path==='/sync') return {workspace:metadata,items:metadata.version===0&&body.after_seq<1?[oldGoal]:[]};
    if (path==='/sync/ack') return {acked:body.seqs.length};
    if (path!=='/workspace/reset') throw Error(path);
    resets.push(body);
    metadata={version:1,afterSeq:2};
    if (resets.length===1) throw Error('response lost after commit');
    return {request_id:body.request_id,workspace:metadata};
  }});
  assert.match(dom.app.innerHTML,/旧目标/);
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'小明'});
  const dialog=document.querySelector('#sheet');
  const choose=action=>dialog.dispatch('click',{target:{closest:()=>({dataset:{action}})}});
  await dom.click({action:'workspace-reset'});
  assert.match(dialog.innerHTML,/删除历史工单，停止提醒。已记住的长期偏好会保留/);
  assertSheetName('重置目标和任务？');
  await choose('workspace-reset-cancel');
  assert.deepEqual(resets,[]);
  await dom.click({action:'workspace-reset'});
  await choose('workspace-reset-confirm');
  await settle();
  assert.equal(resets.length,1);
  assert.match(dom.app.innerHTML,/正在确认重置结果/);
  await dom.click({action:'workspace-reset'});
  await settle();
  assert.deepEqual(resets,[resets[0],resets[0]]);
  assert.doesNotMatch(dom.app.innerHTML,/旧目标/);
  assert.match(dom.app.innerHTML,/新建/);
  assert.match(dom.app.innerHTML,/小明/);
  assert.deepEqual(dom.read(`along.event-workspace.v1:${UID}`).goals,{});
  assert.equal(dom.read(`along.event-workspace.v1:${UID}`).workspaceVersion,1);
  assert.equal(dom.read(EVENT_KEY).userId,UID);
});

test('the goal conversation confirms deletion and returns to the remaining goal or the empty workspace',async()=>{
  const deletes=[];
  const items=['g_first','g_second'].map((goalId,index)=>({seq:index+1,userId:UID,kind:'goal_updated',goalId,payload:{snapshot:{
    goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:['一个用于验证目标删除的长目标名称','另一个目标'][index]},tasks:[],
  }}}));
  const dom=await app({paired:true,request:async ({path,body})=>{
    if (path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID,goalDelete:1};
    if (path==='/sync') return {workspace:{version:0,afterSeq:0},items:items.filter(i=>i.seq>body.after_seq)};
    if (path==='/sync/ack') return {acked:body.seqs.length};
    if (path!=='/goals/delete') throw Error(path);
    deletes.push(body);
    if (deletes.length===1) throw Error('response lost after commit');
    return body;
  }});
  const dialog=document.querySelector('#sheet');
  const choose=action=>dialog.dispatch('click',{target:{closest:()=>({dataset:{action}})}});
  assert.doesNotMatch(dom.app.innerHTML,/data-action="goal-delete"/);
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/goal-conversation-title/);
  await dom.click({action:'goal-delete'});
  assert.match(dialog.innerHTML,/一个用于验证目标删除的长目标名称/);
  assert.match(dialog.innerHTML,/任务、对话、工单和提醒/);
  assertSheetName('删除目标？');
  await choose('goal-delete-cancel');
  assert.deepEqual(deletes,[]);
  await dom.click({action:'goal-delete'});
  await choose('goal-delete-confirm');
  await settle();
  assert.match(dom.app.innerHTML,/重试删除/);
  await dom.click({action:'goal-delete'});
  await settle();
  assert.deepEqual(deletes,[deletes[0],deletes[0]]);
  assert.equal(deletes[0].goal_id,'g_first');
  assert.doesNotMatch(dom.app.innerHTML,/一个用于验证目标删除的长目标名称/);
  assert.match(dom.app.innerHTML,/另一个目标/);
  await dom.click({action:'event-chat'});
  await dom.click({action:'goal-delete'});
  await choose('goal-delete-confirm');
  await settle();
  assert.equal(deletes[2].goal_id,'g_second');
  assert.deepEqual(dom.read(`along.event-workspace.v1:${UID}`).goals,{});
  assert.match(dom.app.innerHTML,/新建/);
  assert.doesNotMatch(dom.app.innerHTML,/data-action="goal-delete"/);
});

test('a nickname can be set and is shown again after a restart, and the UID is untouched',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'小明'});
  const saved=JSON.parse(dom.storage.get(PROFILE_KEY));
  assert.equal(saved.nicknames[`${ORIGIN}|${UID}`],'小明','昵称记在这一对身份下');
  assert.equal(saved.nickname,undefined,'昵称不再自己存一份身份，归属看作用域键');
  // 重启：换一份新的 app 模块实例，读同一份本机存储。
  const restarted=await app({storage:Object.fromEntries(dom.store)});
  await restarted.click({action:'open-settings'});
  assert.match(restarted.app.innerHTML,/小明/,'重启后要显示最近一次保存的昵称');
  // 原 UID 保持有效：设置昵称不动身份与配对关系。
  assert.equal(JSON.parse(restarted.storage.get(AGENT_KEY)).token,'b'.repeat(64),'改昵称不动配对凭据');
  assert.equal(JSON.parse(restarted.storage.get(EVENT_KEY)).userId,UID,'改昵称不动 UID');
});

test('an existing user can change the nickname they already set',async()=>{
  const dom=await app({paired:true,storage:{[PROFILE_KEY]:JSON.stringify({version:2,nicknames:{[`${ORIGIN}|${UID}`]:'旧名字'}})}});
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/旧名字/);
  await dom.submitForm('nickname-form',{nickname:'新名字'});
  assert.equal(JSON.parse(dom.storage.get(PROFILE_KEY)).nicknames[`${ORIGIN}|${UID}`],'新名字');
});

test('a nickname set before pairing is kept and belongs to the identity once pairing succeeds',async()=>{
  const dom=await app({});
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'小明'});
  assert.equal(JSON.parse(dom.storage.get(PROFILE_KEY)).nicknames['|'],'小明','还没配对时昵称先记在本机');
  const paired=await app({storage:Object.fromEntries(dom.store),paired:true});
  await paired.click({action:'open-settings'});
  assert.match(paired.app.innerHTML,/小明/,'配对后昵称跟着走');
  assert.equal(JSON.parse(paired.storage.get(PROFILE_KEY)).nicknames[`${ORIGIN}|${UID}`],'小明','配对后昵称归到该身份下');
});

test('two Hosts returning the same UID do not see or overwrite each other nickname',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'OnlyHostA'});
  // 换一台 Host：回传的还是同一个 UID，但那是另一台机器的昵称。
  await dom.submitForm('pair-form',{baseURL:'https://other.example.com',code:'123456'});
  assert.doesNotMatch(dom.app.innerHTML,/OnlyHostA/,'Host B 不能看到 Host A 的昵称');
  await dom.submitForm('nickname-form',{nickname:'OnlyHostB'});
  await dom.submitForm('pair-form',{baseURL:HOST,code:'123456'});
  assert.match(dom.app.innerHTML,/OnlyHostA/,'回到 Host A 要恢复 A 上次保存的昵称');
  assert.doesNotMatch(dom.app.innerHTML,/OnlyHostB/,'Host B 的昵称不能跟过来');
});

test('another UID on the same Host neither sees nor overwrites the nickname',async()=>{
  let current=UID;
  const dom=await app({paired:true,request:async input=>{
    if (input.path==='/pair') return {token:'c'.repeat(64),eventProtocol:1};
    if (input.path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:current};
    return {};}});
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'FirstProfile'});
  current='u_87654321';
  await dom.submitForm('pair-form',{baseURL:HOST,code:'123456'});
  assert.doesNotMatch(dom.app.innerHTML,/FirstProfile/,'换个 UID 看不到别人的昵称');
  await dom.submitForm('nickname-form',{nickname:'SecondProfile'});
  current=UID;
  await dom.submitForm('pair-form',{baseURL:HOST,code:'123456'});
  assert.match(dom.app.innerHTML,/FirstProfile/,'回到原 UID 要拿回自己的昵称');
  assert.doesNotMatch(dom.app.innerHTML,/SecondProfile/,'另一个 UID 的昵称不覆盖原来的');
});

test('the data source section shows the real connection state and can retry a failed connection',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/Apple Health/,'数据源要列出 Apple Health');
  assert.match(dom.app.innerHTML,/未连接/,'没导入真实数据时要显示未连接');
  await dom.click({action:'event-health-connect'});
  assert.ok(dom.calls.includes('health-connect'),'健康连接走既有的原生授权流程');
});

test('the Apple Health fallback sheet has an accessible title',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  window.AlongHealthBridge=undefined;
  await dom.click({action:'event-health-connect'});
  assert.match(document.querySelector('#sheet').innerHTML,/只有 iPhone App 可以读取 Apple Health/);
  assertSheetName('连接 Apple Health');
});

test('a connected location uses a quiet refresh with unified icons and errors restore retry',async()=>{
  let value={permission:'always',last_synced_at:'2026-11-30T15:00:00Z'};
  const calls=[];
  const dom=await app({paired:true,locationBridge:async action=>{calls.push(action);return value;}});
  await dom.click({action:'open-settings'});
  await settle();
  assert.equal((sources(dom).match(/<svg/g)||[]).length,2,'健康与位置都使用统一的 SVG 图标');
  assert.doesNotMatch(sources(dom),/>♥<|>⌖</,'设置页不再混用文字符号');
  assert.match(sources(dom),/settings-quiet-action" data-action="settings-location"[^>]*>刷新/,'正常位置只显示弱化的刷新');
  assert.doesNotMatch(sources(dom),/>同步</,'不再把重新采集位置称为同步');
  await dom.click({action:'settings-location'});
  await settle();
  assert.deepEqual(calls,['status','connect'],'刷新仍走既有原生采集与上报');
  value={permission:'always',error:'location failed'};
  await dom.click({action:'settings-location'});
  await settle();
  assert.match(sources(dom),/data-action="settings-location"[^>]*>重试/,'位置失败时恢复重试操作');
});

test('a native readback without any value is not reported as connected',async()=>{
  const dom=await app({paired:true,healthRefresh:async()=>({steps:null,selectedTypes:['steps'],contextReviewAllowed:true})});
  await settle();
  await dom.click({action:'open-settings'});
  assert.match(sources(dom),/无可读取记录/,'读不到数值时要说读不到');
  assert.doesNotMatch(sources(dom),/已连接/,'不能把空读数说成已连接');
  assert.match(sources(dom),/重试/,'读不到时要能重试');
});

test('an asynchronous read failure shows up on the page that is open',async()=>{
  let fail;
  const dom=await app({paired:true,healthRefresh:()=>new Promise((_,reject)=>{fail=reject;})});
  await settle();
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/检查中/);
  fail(Error('isolated read error'));
  await settle();
  assert.match(dom.app.innerHTML,/读取失败/,'读取失败要在当前页面立刻看得见，不能只靠重开页面');
});

test('an unpaired user can complete pairing from the settings page',async()=>{
  const dom=await app();
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/未配对/,'没配对时要显示未配对');
  assert.match(dom.app.innerHTML,/pair-form/,'设置页要给出配对表单');
  await dom.submitForm('pair-form',{baseURL:HOST,code:'123456'});
  assert.ok(dom.calls.includes('/pair'),'设置页的配对走既有的 /pair 流程');
  assert.equal(JSON.parse(dom.storage.get(AGENT_KEY)).token,'c'.repeat(64),'配对凭据按既有方式落盘');
});

test('a healthy service hides retry and a broken connection restores it until recovery',async()=>{
  let available=false,probes=0;
  const dom=await app({paired:true,request:async input=>{
    if (input.path==='/connection/status') {
      probes++;
      if (!available) throw Error('offline');
      return {along:true,ready:true,eventProtocol:1,userId:UID};
    }
    return {};
  }});
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/服务暂不可用/);
  assert.match(dom.app.innerHTML,/data-action="settings-retry-connection"/,'失败时显示重试');
  available=true;
  await dom.click({action:'settings-retry-connection'});
  await settle();
  assert.match(dom.app.innerHTML,/已连接/,'恢复后显示已连接');
  assert.doesNotMatch(dom.app.innerHTML,/data-action="settings-retry-connection"/,'正常已连接时不显示重试');
  assert.equal(probes,2,'重试仍走既有连接检查');
  assert.equal(JSON.parse(dom.storage.get(AGENT_KEY)).token,'b'.repeat(64),'重试不换掉已有凭据');
});

test('pairing that succeeds while the service is unavailable is not reported as connected',async()=>{
  const dom=await app({request:async input=>{
    if (input.path==='/pair') return {token:'c'.repeat(64),eventProtocol:1};
    throw Object.assign(Error('DSH Along Source 未就绪（503）'),{status:503});}});
  await dom.click({action:'open-settings'});
  await dom.submitForm('pair-form',{baseURL:HOST,code:'123456'});
  assert.match(dom.app.innerHTML,/已配对/,'配对成功要说已配对');
  assert.match(dom.app.innerHTML,/服务暂不可用/,'服务检查没通过要说服务暂不可用');
  assert.doesNotMatch(dom.app.innerHTML,/连接需处理/,'不能说连接需处理：那会让用户以为配对没成');
  assert.doesNotMatch(document.querySelector('#toast').textContent,/已连接 Along/,'提示不能报「已连接 Along」');
  const token=JSON.parse(dom.storage.get(AGENT_KEY)).token;
  await dom.click({action:'settings-retry-connection'});
  await settle();
  assert.equal(JSON.parse(dom.storage.get(AGENT_KEY)).token,token,'重试复用已有凭据，不重新配对');
});

test('the settings page returns to where it was opened from',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  await dom.click({action:'settings-back'});
  assert.doesNotMatch(dom.app.innerHTML,/data-action="open-settings"[\s\S]*数据源/,'返回后不再显示设置页');
});

test('nickname save is enabled only by an effective edit and disabled again after saving',async()=>{
  const scope=`${ORIGIN}|${UID}`;
  const dom=await app({paired:true,storage:{[PROFILE_KEY]:JSON.stringify({version:2,nicknames:{[scope]:'旧名字'}})}});
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/<button class="button" type="submit" disabled>保存<\/button>/,'未修改时保存置灰');
  const save=dom.app.querySelector('#nickname-form button[type="submit"]');
  const input=value=>dom.app.dispatch('input',{target:{matches:selector=>selector.includes('nickname'),value}});
  await input('新名字');
  assert.equal(save.disabled,false,'有修改时保存可用');
  await input('  旧名字  ');
  assert.equal(save.disabled,true,'清洗后没有实际修改时仍置灰');
  await input('新名字');
  await dom.submitForm('nickname-form',{nickname:'新名字'});
  assert.match(dom.app.innerHTML,/<button class="button" type="submit" disabled>保存<\/button>/,'保存后重新置灰');
});

test('a nickname being typed survives a background redraw and is not saved until the user does',async()=>{
  const dom=await app({paired:true});
  await dom.click({action:'open-settings'});
  // 后台同步会重画整页：正在输入的昵称不能被抹掉。
  await dom.app.dispatch('input',{target:{matches:selector=>selector.includes('nickname'),value:'小明'}});
  assert.equal(dom.storage.get(PROFILE_KEY),null,'没点保存之前不落盘');
  await dom.submitForm('nickname-form',{nickname:'小明'});
  assert.equal(JSON.parse(dom.storage.get(PROFILE_KEY)).nicknames[`${ORIGIN}|${UID}`],'小明');
});

test('the OKX row is re-read when the settings page is reopened and speaks the revoke state',async()=>{
  const goal={id:'g_okx',domain:'custom',status:'active',revision:1,title:'OKX 目标',metric:null,context:[],tasks:[],
    dataSources:[{provider:'okx',status:'recommended',reason:'只读接入账户摘要'}]};
  const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  const config={baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'};
  let status={provider:'okx',state:'connected',syncState:'pending'};
  const calls=[];
  const dom=installDomStub({storage:{
    [AGENT_KEY]:JSON.stringify(config),
    [EVENT_KEY]:JSON.stringify({bindingScopeId:'scope-1',userId:'u_app_b',bindingOrigin:ORIGIN}),
    'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  globalThis.window.AlongHealthBridge={connect:async()=>({}),healthEvents:async()=>({enabled:true}),clear:async()=>{}};
  globalThis.window.AlongAgentBridge={
    connection:async()=>config,
    request:async input=>{
      if (input.path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:'u_app_b'};
      if (input.path==='/sync') return {items:[]};
      return {};},
    notification:async()=>({scheduled:true}),
    source:async(action,id)=>{calls.push([action,id]);return status;}};
  await import('../web/app.mjs?settings-okx='+ ++serial);
  await settle();
  await dom.click({action:'open-settings'});
  await settle();
  assert.match(dom.app.innerHTML,/OKX/,'有 OKX 数据源的目标要在设置页列出 OKX');
  assert.match(dom.app.innerHTML,/等待同步到云端/,'还没收到回执时要说明在等 Host 接收');
  // Host 确认收到后，重开设置页要回读，不能还停在旧状态。
  status={provider:'okx',state:'connected',syncState:'received'};
  await dom.click({action:'settings-back'});
  await dom.click({action:'open-settings'});
  await settle();
  assert.match(dom.app.innerHTML,/云端已收到摘要/,'重开设置页要回读原生状态');
  // 撤回排队：本机已停采集，但还等 Host 接收——不能只说「尚未连接」。
  status={provider:'okx',state:'disconnected',syncState:'pending'};
  await dom.click({action:'settings-back'});
  await dom.click({action:'open-settings'});
  await settle();
  assert.match(dom.app.innerHTML,/已停止采集/,'撤回排队要说本机已停采集');
  assert.match(dom.app.innerHTML,/撤回仍待 Host 接收/,'撤回排队要说明仍待 Host 接收');
  assert.ok(calls.some(([action,id])=>action==='status'&&id==='g_okx'),'状态要从原生读');
});

test('the verified pairing syncs a saved legacy nickname, later edits, and clearing',async()=>{
  const scope=`${ORIGIN}|${UID}`;
  let nickname=null,revision=0;
  let failed=false,offline=false;
  const writes=[];
  const request=async ({path,body,bindingScopeId})=>{
    if(offline) throw Error('offline');
    if(path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID};
    if(path==='/profile') {
      assert.equal(bindingScopeId,'scope-1');
      if ('nickname' in body) {
        writes.push(body);
        if (revision===body.revision&&nickname!==body.nickname) {
          nickname=body.nickname;
          revision++;
        }
        if (failed) throw Error('response lost');
      }
      return {nickname,revision};
    }
    return {};
  };
  const initial=await app({paired:true,storage:{
    [PROFILE_KEY]:JSON.stringify({version:2,nicknames:{[scope]:'旧昵称'}})
  },request});
  assert.equal(nickname,'旧昵称');
  await initial.click({action:'open-settings'});
  failed=true;
  await initial.submitForm('nickname-form',{nickname:'新昵称'});
  await settle();
  assert.equal(nickname,'新昵称');
  assert.match(initial.app.innerHTML,/新昵称/);
  nickname='另一台设备的昵称';
  revision++;
  failed=false;
  await initial.click({action:'settings-retry-connection'});
  await settle();
  assert.equal(nickname,'另一台设备的昵称');
  assert.match(initial.app.innerHTML,/另一台设备的昵称/);

  offline=true;
  const dom=await app({paired:true,storage:Object.fromEntries(initial.store),request});
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'离线昵称'});
  nickname='远端更新';
  revision++;
  offline=false;
  await dom.click({action:'settings-retry-connection'});
  await settle();
  assert.equal(nickname,'远端更新');
  assert.match(dom.app.innerHTML,/远端更新/);
  await dom.submitForm('nickname-form',{nickname:''});
  await settle();
  assert.equal(nickname,'');
  assert.doesNotMatch(dom.app.innerHTML,/远端更新/);
  assert.deepEqual(writes,[
    {nickname:'旧昵称',revision:0},
    {nickname:'新昵称',revision:1},
    {nickname:'新昵称',revision:1},
    {nickname:'离线昵称',revision:3},
    {nickname:'',revision:4},
  ]);
});

test('a second nickname save follows the first acknowledged edit',async()=>{
  let nickname='初始昵称',revision=0;
  const writes=[];
  let releaseFirst;
  const firstResponse=new Promise(resolve=>{releaseFirst=resolve;});
  const dom=await app({paired:true,request:async ({path,body})=>{
    if(path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID};
    if(path!=='/profile') return {};
    if ('nickname' in body) {
      writes.push(body);
      if (body.revision===revision) {nickname=body.nickname;revision++;}
      if (writes.length===1) await firstResponse;
    }
    return {nickname,revision};
  }});
  await dom.click({action:'open-settings'});
  await dom.submitForm('nickname-form',{nickname:'第一次'});
  await settle();
  await dom.submitForm('nickname-form',{nickname:'第二次'});
  releaseFirst();
  await settle();
  assert.equal(nickname,'第二次');
  assert.deepEqual(writes,[{nickname:'第一次',revision:0},{nickname:'第二次',revision:1}]);
});

test('我的记忆 uses a plain-text reading card without copy actions and discards replies after leaving',async()=>{
  const text='偏好 <em>轻徒步</em>。';
  let delayed=false,finish;
  const version='a'.repeat(64);
  const dom=await app({paired:true,request:async ({path})=>{
    if (path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID};
    if (path==='/memory/document') {
      if (delayed) return new Promise(resolve=>{finish=resolve;});
      return {version,workspace_version:0,updated_at:'2026-11-30T01:00:00Z',sections:[{title:'活动偏好',paragraphs:[text]}]};
    }
    return {items:[]};
  }});
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/settings-account-card[\s\S]*settings-memory-link/,'账号卡片要包含记忆入口');
  assert.match(dom.app.innerHTML,/settings-memory-copy">查看 Along 记住的背景与偏好/,'入口要有简短用途');
  await dom.click({action:'memory-open'});
  await settle();
  assert.match(dom.app.innerHTML,/memory-card/,'正文要放在独立阅读卡片中');
  assert.match(dom.app.innerHTML,/最后更新/);
  assert.match(dom.app.innerHTML,/<h2>我的记忆<\/h2>[\s\S]*<h3>活动偏好<\/h3>/);
  assert.match(dom.app.innerHTML,/偏好 &lt;em&gt;轻徒步&lt;\/em&gt;/);
  assert.doesNotMatch(dom.app.innerHTML,/<em>轻徒步|memory-copy|复制全文|>复制</);
  delayed=true;
  await dom.fireWindow('along-foreground');
  assert.equal(typeof finish,'function');
  await dom.click({action:'memory-back'});
  finish({version:'b'.repeat(64),workspace_version:0,updated_at:null,sections:[{title:'旧回复',paragraphs:['过时正文']}]});
  await settle();
  assert.doesNotMatch(dom.app.innerHTML,/过时正文|轻徒步/);
});

test('the demo explains iPhone pairing before either entry point accepts a code',async()=>{
  const dom=installDomStub({});
  await import('../web/app.mjs?demo-pair-availability');
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/<summary>[^<]*iPhone[^<]*<\/summary>/);
  function assertUnavailable(html) {
    const form=html.match(/<form id="pair-form">([\s\S]*?)<\/form>/)[1];
    for(const control of form.match(/<(?:input|button)\b[^>]*>/g))assert.match(control,/\bdisabled\b/);
  }
  assertUnavailable(dom.app.innerHTML);
  await dom.click({action:'agent-back'});
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/<p>请在 iPhone 的 Along App 中连接 Along<\/p>/);
  assertUnavailable(dom.app.innerHTML);
  const phone=await app();
  await phone.click({action:'open-settings'});
  const form=phone.app.innerHTML.match(/<form id="pair-form">([\s\S]*?)<\/form>/)[1];
  assert.doesNotMatch(form,/\bdisabled\b/);
});

for (const boundary of ['offline','along-foreground','focus']) {
  test('the '+boundary+' boundary invalidates an in-flight memory read before any late private text can render',async()=>{
    const previous='之前只在这个目标晨跑',corrected='改成晚上散步';
    const documentOf=(text,hash)=>({version:hash.repeat(64),workspace_version:0,updated_at:null,sections:[{title:'活动偏好',paragraphs:[text]}]});
    let reads=0,finish;
    const dom=await app({paired:true,request:async ({path})=>{
      if (path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID};
      if (path==='/memory/document') {
        reads++;
        if (reads===1) return documentOf(previous,'a');
        if (reads===2) return new Promise(resolve=>{finish=resolve;});
        return documentOf(corrected,'b');
      }
      return {items:[]};
    }});
    await dom.click({action:'open-settings'});
    await dom.click({action:'memory-open'});await settle();
    assert.match(dom.app.innerHTML,new RegExp(previous));
    await dom.tick(3000);await settle();
    assert.equal(typeof finish,'function');
    await dom.fireWindow(boundary);await settle();
    assert.doesNotMatch(dom.app.innerHTML,new RegExp(previous));
    finish(documentOf(previous,'a'));await settle();
    assert.doesNotMatch(dom.app.innerHTML,new RegExp(previous));
    if (boundary==='offline') {
      assert.match(dom.app.innerHTML,/暂时读不到记忆文档/);
      await dom.fireWindow('online');await settle();
    }
    assert.match(dom.app.innerHTML,new RegExp(corrected));
    assert(!Array.from(dom.store.values()).some(value=>value.includes(previous)||value.includes(corrected)));
  });
}
