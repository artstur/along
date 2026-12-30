import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installDomStub} from './dom-stub.mjs';

const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-local-test',token:'b'.repeat(64)};

function installEventBridge(state={syncItems:[]}) {
  const requests=[];
  window.AlongAgentBridge={request:async input=>{
    requests.push(input);
    if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:'u_app_b'};
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync')return {items:state.syncItems.filter(item=>item.seq>input.body.after_seq)};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    if(['/requests/status','/results/status'].includes(input.path))
      throw Object.assign(Error('未找到接口'),{status:404});
    throw Error(`Unexpected old endpoint: ${input.path}`);
  }};
  return requests;
}

const settle=()=>new Promise(resolve=>setTimeout(resolve,30));

test('a manual reminder moves to history on confirmation and returns with a different occurrence the next day',async()=>{
  const userId='u_app_b', goalId='g_daily_manual', taskId='t_daily_manual';
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const start='2026-11-29T16:00:00Z', midnight='2026-11-30T16:00:00Z', following='2026-12-01T16:00:00Z';
  const day=(id,at,end,reminder)=>({id,taskId,weekly:true,reminderRepeat:'daily',timezone:'Asia/Shanghai',revision:1,result:'pending',rolloverAt:end,
    arrangement:{title:'晨间拉伸',detail:'晨间拉伸十分钟',prepare_at:at,action_at:at,scheduled_at:reminder,confirm_until:end,remind_at:reminder}});
  const today=day('occ_today',start,midnight,'2026-11-30T01:45:00Z');
  const tomorrow=day('occ_tomorrow',midnight,following,'2026-12-01T01:45:00Z');
  const task={id:taskId,goalId,status:'open',content:'晨间拉伸十分钟',currentRevision:1,scheduledAt:today.arrangement.remind_at,
    trigger:{version:1,actor:'user',capability:'reminder',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true},
    reminderPlan:{state:'scheduled',source:'user',explanation:'在指定时间提醒',timezone:'Asia/Shanghai',repeat:'daily'}};
  const snapshot=(occurrence,additionalOccurrences)=>({occurrenceContract:1,goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'改善活动习惯'},tasks:[{...task,occurrence,additionalOccurrences}]});
  const syncItems=[{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot:snapshot(today,[tomorrow])}}];
  const requests=installEventBridge({syncItems});
  const bridge=window.AlongAgentBridge.request;
  let now='2026-11-30T01:00:00Z', event, completeRequest;
  window.AlongAgentBridge.request=async input=>{
    if (input.path==='/events') {
      event=input.body;
      await new Promise(resolve=>{completeRequest=resolve;});
    }
    if (input.path==='/sync'&&!input.body.tasks_page) return {...await bridge(input),clock:{serverTime:now,nextBoundary:null}};
    if (input.path==='/sync'&&input.body.tasks_page) return {tasks_page:{items:[]}};
    return bridge(input);
  };
  await import('../web/app.mjs?manual-recurring-occurrences');await settle();
  const card=id=>new RegExp(`id="event-task-${id}"`);
  assert.match(dom.app.innerHTML,card(today.id));
  assert.doesNotMatch(dom.app.innerHTML,card(tomorrow.id));
  const tap=()=>dom.click({action:'event-occurrence-action',taskId,occurrenceId:today.id,revision:'1',choice:'completed'});
  const sheet=document.querySelector('#sheet');
  const choose=action=>sheet.dispatch('click',{target:{closest:()=>({dataset:{action,taskId}})}});
  void tap();await settle();
  assert.match(sheet.innerHTML,/确认完成/);
  assert.equal(event,undefined,'the initial tap must never submit');
  await choose('event-task-complete-cancel');
  assert.match(dom.app.innerHTML,card(today.id));
  await tap();await choose('close');
  assert.equal(event,undefined,'closing the sheet sends nothing');
  await tap();await choose('event-task-complete-confirm');await choose('event-task-complete-confirm');
  await settle();
  assert.doesNotMatch(dom.app.innerHTML,card(today.id));
  await dom.click({action:'event-task-history'});
  assert.match(dom.app.innerHTML,card(today.id));
  assert.match(dom.app.innerHTML,/已完成 · 待同步/);
  assert.doesNotMatch(dom.app.innerHTML,/提交中/);
  await dom.click({action:'event-task-pending'});
  assert.equal(event.payload.occurrence_id,today.id);
  assert.equal(event.payload.expected_revision,1);
  const completed={...today,revision:2,result:'completed'};
  syncItems.push({seq:2,userId,goalId,taskId,kind:'task_updated',
    payload:{snapshot:snapshot(tomorrow,[completed]),occurrence_id:today.id,changed_task:{...task,occurrence:completed}}});
  completeRequest();await settle();
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_(?:today|tomorrow)"/);
  assert.equal(document.querySelector('#toast').textContent,'本次已完成');
  await dom.click({action:'event-task-history'});
  assert.match(dom.app.innerHTML,card(today.id));
  assert.doesNotMatch(dom.app.innerHTML,card(tomorrow.id));
  now=midnight;
  await dom.tick(3000);await settle();
  await dom.click({action:'event-task-pending'});
  assert.match(dom.app.innerHTML,card(tomorrow.id));
  assert.doesNotMatch(dom.app.innerHTML,card(today.id));
  assert.equal(requests.filter(input=>input.path==='/events').length,1);
});

test('goal cards summarize synced and cached goals without exposing historical context',async()=>{
  const healthId='g_summary_health',plainId='g_summary_plain',metricId='g_summary_metric';
  const health={id:healthId,domain:'custom',status:'active',currentRevision:1};
  const plain={id:plainId,domain:'custom',status:'active',currentRevision:1};
  const metricGoal={id:metricId,domain:'health',status:'active',currentRevision:1};
  const context=['观测活动：今日步数 8694（旧记录）',{text:'健康数据源原始单位为分钟，展示前必须换算'}];
  const summary={kind:'goal_summary',text:'持续关注整体健康，从改善睡眠入手，逐步建立更规律的作息。'};
  const tasks=[
    ['a','done','已经完成的测试安排'],['b','open','睡前准备 <留出二十分钟>'],
    ['c','open','睡前准备 <留出二十分钟>'],['d','open','早上看健康小结'],['e','open','第三条当前任务'],
  ].map(([id,status,content])=>({id:'t_summary_'+id,goalId:healthId,status,content,currentRevision:1}));
  const snapshot=(goal,title,fields={})=>({goal,revision:{goalId:goal.id,revision:1,status:'active',title,context,...fields},
    tasks:goal.id===healthId?tasks:[]});
  const healthSnapshot={...snapshot(health,'改善我的健康'),linkedProgress:['关联安排需要改期'],
    dataSources:[{provider:'apple-health',status:'recommended',reason:'查看已选的健康摘要'}]};
  const syncItems=[
    {seq:1,userId:'u_app_b',kind:'goal_updated',goalId:healthId,payload:{snapshot:healthSnapshot}},
    {seq:2,userId:'u_app_b',kind:'goal_updated',goalId:plainId,payload:{snapshot:snapshot(plain,'读完这本书')}},
    {seq:3,userId:'u_app_b',kind:'goal_updated',goalId:metricId,payload:{snapshot:snapshot(metricGoal,'增加每周运动',
      {metric:{type:'workout',target:120,unit:'分钟',period:'每周'}})}},
  ];
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),'along.health.v1':JSON.stringify({
    version:1,source:'healthkit',goals:[],snapshot:{contextReviewAllowed:true,selectedTypes:['sleep','steps']},
  })}});
  document.visibilityState='visible';
  installEventBridge({syncItems});
  await import('../web/app.mjs?goal-card-summary');await settle();
  const select=(page,id)=>page.click({action:'goal-option',goalPicker:'event-goal-select',goalId:id});
  const card=page=>page.app.innerHTML.match(/<section class="goal-card">([\s\S]*?)<\/section>/)?.[1]??'';
  await select(dom,healthId);
  const assertHealthCard=(page,expected)=>{
    const html=card(page);
    assert.match(html,/<h1>改善我的健康<\/h1>/);
    assert.doesNotMatch(html,/8694|展示前必须换算|已选健康数据|步数、睡眠/);
    assert.equal(html.match(/<p class="event-goal-summary">([^<]*)<\/p>/)?.[1],expected);
    assert.doesNotMatch(html,/已经完成的测试安排|第三条当前任务|<留出二十分钟>/);
    assert.match(html,/data-action="event-chat"/);
    assert.match(page.app.innerHTML,/<strong>第三条当前任务<\/strong>/);
  };
  assertHealthCard(dom,undefined);
  assert.doesNotMatch(card(dom),/睡前准备|早上看健康小结|关联安排需要改期/);
  assert.match(dom.app.innerHTML,/aria-label="待完成">[\s\S]*关联安排需要改期/);
  await select(dom,plainId);
  assert.match(card(dom),/<h1>读完这本书<\/h1>/);
  assert.doesNotMatch(card(dom),/event-goal-summary|8694|展示前必须换算|睡眠/);
  await select(dom,metricId);
  assert.match(card(dom),/<p class="goal-note">120 分钟 · 每周<\/p>/);
  await select(dom,healthId);
  syncItems.push({seq:4,userId:'u_app_b',kind:'goal_updated',goalId:healthId,payload:{snapshot:{
    ...healthSnapshot,goal:{...health,currentRevision:2},
    revision:{...healthSnapshot.revision,revision:2,context:[summary,...context]},
  }}});
  await dom.tick(3000);await settle();
  assertHealthCard(dom,summary.text);
  assert.doesNotMatch(card(dom),/睡前准备|早上看健康小结/);

  const current=syncItems.at(-1).payload.snapshot;
  const showProgress=async (seq,latestProgress)=>{
    syncItems.push({seq,userId:'u_app_b',kind:'goal_updated',goalId:healthId,payload:{snapshot:{...current,latestProgress}}});
    await dom.tick(3000);await settle();
  };
  await showProgress(5,{text:'已经持续一周按时入睡。',occurredAt:'2026-11-24T03:00:00Z'});
  assert.match(card(dom),/event-goal-progress">已经持续一周按时入睡。/);
  await showProgress(6,{text:'已经连续两周在 11 点前入睡。',occurredAt:'2026-11-29T03:00:00Z'});
  assert.equal(card(dom).match(/event-goal-progress/g)?.length,1);
  assert.doesNotMatch(card(dom),/持续一周/);
  await select(dom,plainId);
  assert.doesNotMatch(card(dom),/event-goal-progress/);
  await select(dom,healthId);

  const cached=JSON.parse(dom.storage.get('along.event-workspace.v1:u_app_b'));
  assert.deepEqual(cached.goals[healthId].context,[summary,...context]);
  const storage=Object.fromEntries(dom.store);
  await showProgress(7,{text:'错误进展',occurredAt:'2026-02-30T03:00:00Z'});
  assertHealthCard(dom,summary.text);
  assert.doesNotMatch(card(dom),/event-goal-progress/);
  await showProgress(8,{text:'已过期的进展',occurredAt:'2000-01-01T01:00:00Z',validUntil:'2000-01-02T01:00:00Z'});
  assert.doesNotMatch(card(dom),/event-goal-progress/);
  await showProgress(9,undefined);
  assert.doesNotMatch(card(dom),/event-goal-progress/);

  const offline=installDomStub({storage});
  window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  await import('../web/app.mjs?goal-card-summary-offline');await settle();
  assertHealthCard(offline,summary.text);
  assert.match(card(offline),/event-goal-progress">已经连续两周在 11 点前入睡。/);
});

test('task reminder text preserves the Agent timezone, cadence and escaped explanation in the existing task row',async()=>{
  const goal={id:'g_plan_ui',domain:'custom',status:'active',revision:1,title:'有提醒的目标',metric:null,context:[],tasks:[
    {id:'t_plan_ui',goalId:'g_plan_ui',status:'open',content:'准备休息',revision:1,scheduledAt:'2099-01-01T17:30:00Z',
      reminderPlan:{state:'scheduled',source:'agent',repeat:'daily',timezone:'Asia/Shanghai',explanation:'留出准备时间 <script>bad()</script>'}},
    {id:'t_ask',goalId:'g_plan_ui',status:'open',content:'等待必要信息',revision:1,reminderPlan:{state:'needs_time',question:'哪一天有空？'}},
    {id:'t_off',goalId:'g_plan_ui',status:'open',content:'已退出的提醒',revision:1,reminderPlan:{state:'off',reason:'opt_out'}},
  ]};
  const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  installEventBridge();await import(`../web/app.mjs?reminder-timezone=${Date.now()}`);await settle();
  const expected=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Shanghai'}).format(new Date('2099-01-01T17:30:00Z'));
  assert.ok(dom.app.innerHTML.includes(expected));
  await dom.click({action:'event-task-detail',taskId:'t_plan_ui'});
  assert.match(dom.app.innerHTML,/Agent 安排 · 下次 .* · 每天/);
  assert.match(dom.app.innerHTML,/留出准备时间 &lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(dom.app.innerHTML,/<script>bad/);
  await dom.click({action:'event-task-back'});await dom.click({action:'event-task-detail',taskId:'t_ask'});
  assert.match(dom.app.innerHTML,/提醒时间待补 · 哪一天有空？/);
  await dom.click({action:'event-task-back'});await dom.click({action:'event-task-detail',taskId:'t_off'});
  assert.match(dom.app.innerHTML,/已关闭提醒/);
});

test('offline recurring task never labels an elapsed anchor as its next reminder',async()=>{
  const goal={id:'g_elapsed_ui',domain:'custom',status:'active',revision:1,title:'离线重复目标',metric:null,context:[],tasks:[
    {id:'t_elapsed_ui',goalId:'g_elapsed_ui',status:'open',content:'整理物品',revision:1,scheduledAt:'2020-01-01T17:30:00Z',
      reminderPlan:{state:'scheduled',source:'agent',repeat:'daily',timezone:'Asia/Shanghai',explanation:'提前留出准备时间'}}]};
  const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  installEventBridge();await import(`../web/app.mjs?elapsed-reminder-review=${Date.now()}`);await settle();
  assert.doesNotMatch(dom.app.innerHTML,/下次 2020/);
  assert.match(dom.app.innerHTML,/每天 .*01:30/);
});

test('a new-goal conversation always has a standard way back',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const bridge={syncItems:[]};
  const requests=installEventBridge(bridge);
  await import(`../web/app.mjs?event-back=${Date.now()}`);
  await settle();
  assert.match(dom.app.innerHTML,/data-action="agent-back"/,'空白新对话也必须有返回入口');
  assert.doesNotMatch(dom.app.innerHTML,/data-agent-connection|pair-form/,'新对话不显示配对模块');
  assert.match(dom.app.innerHTML,/class="back-button icon-only"/,'要复用全局的标准返回组件');
  await dom.app.dispatch('input',{target:{matches:selector=>selector==='#agent-form textarea',value:'一条未发送的合成草稿',style:{},scrollHeight:48}});
  assert.match(dom.app.innerHTML,/data-action="agent-back"/,'输入草稿时返回入口不得消失');
  await dom.click({action:'agent-back'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-composer/,'没有已存目标时要回到简洁首页，不能留在同一个对话页');
  assert.doesNotMatch(dom.app.innerHTML,/data-agent-connection|pair-form/,'空工作区的目标页不显示配对模块');
  assert.match(dom.app.innerHTML,/data-action="new-goal"/,'空工作区仍可从当前目标页新建');
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/一条未发送的合成草稿/,'返回再重开新对话时，未发送文字必须恢复');
  const submit=message=>dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message},querySelector:()=>null,reset(){},setAttribute(){}},preventDefault(){}});
  await submit('一条合成目标');await settle();
  const eventId=requests.find(item=>item.path==='/events').body.event_id;
  assert.match(dom.app.innerHTML,/data-action="agent-back"/,'本地队列已保存时返回入口不得消失');
  await dom.app.dispatch('input',{target:{matches:selector=>selector==='#agent-form textarea',value:'首句发送后的合成补充',style:{},scrollHeight:48}});
  await dom.click({action:'agent-back'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/一条合成目标/,'重开时要恢复已发送的原会话');
  assert.match(dom.app.innerHTML,/首句发送后的合成补充/,'重开时要恢复首句后的未发送补充');
  bridge.syncItems=[{seq:1,userId:'u_app_b',kind:'delivery_failed',payload:{event_id:eventId}}];
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/发送未完成/);
  assert.match(dom.app.innerHTML,/data-action="agent-back"/,'发送失败时返回入口不得消失');
  bridge.syncItems.push({seq:2,userId:'u_app_b',kind:'message',payload:{conversation_id:eventId,
    message:{id:'msg_reply',eventId:'evt_reply',role:'assistant',direction:'outbound',text:'这是脱敏的合成回复',seq:2,causationId:eventId}}});
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/这是脱敏的合成回复/);
  assert.match(dom.app.innerHTML,/data-action="agent-back"/,'已有回复时返回入口不得消失');
  await dom.click({action:'agent-back'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  assert.match(dom.app.innerHTML,/当前目标/);
});

test('the real app discovers the new protocol, uses events during ongoing work, and renders synced goals without adoption or direct mutation',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  let current=[],seq=0;
  const requests=[];
  let healthImports=0,healthEventBindings=0;
  window.AlongHealthBridge={healthEvents:async()=>{healthEventBindings++;return {enabled:true};},connect:async()=>{
    healthImports++;return {contextReviewAllowed:true,selectedTypes:['steps'],steps:1200,capturedAt:new Date().toISOString()};
  }};
  window.AlongAgentBridge={request:async input=>{
    requests.push(input);
    if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:'u_app_b'};
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync')return {items:current.filter(item=>item.seq>input.body.after_seq)};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    throw Error(`Unexpected old endpoint: ${input.path}`);
  }};
  await import(`../web/app.mjs?event-app=${Date.now()}`);
  await settle();
  assert.match(dom.app.innerHTML,/说说你想做什么/);
  const submit=message=>dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message},querySelector:()=>null,reset(){},setAttribute(){}},preventDefault(){}});
  await submit('我想改善睡眠');await settle();
  await submit('先从睡前放下手机开始');await settle();
  const sent=requests.filter(item=>item.path==='/events');
  assert.equal(sent.length,2,'a second message is allowed while the agent is still working');
  assert.equal(sent[1].body.causation_id,sent[0].body.event_id);
  const snapshot={goal:{id:'g_app_b',domain:'custom',status:'active',currentRevision:1},revision:{goalId:'g_app_b',revision:1,title:'改善睡眠',status:'active'},
    dataSources:[{provider:'apple-health',status:'recommended',reason:'用睡眠摘要评估这个目标'}],
    tasks:[{id:'t_app_b',goalId:'g_app_b',content:'睡前放下手机',status:'open',currentRevision:1}]};
  current=[{seq:++seq,userId:'u_app_b',kind:'message',goalId:'g_app_b',payload:{snapshot,conversation_id:sent[0].body.event_id,
    message:{id:'msg:u_app_b:'+sent[0].body.event_id,eventId:sent[0].body.event_id,role:'user',direction:'inbound',text:'我想改善睡眠',seq:1}}}];
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/改善睡眠/);
  assert.doesNotMatch(dom.app.innerHTML,/data-agent-connection|pair-form/,'已有目标的聊天不显示配对模块');
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/aria-label="Along 服务"[\s\S]*id="pair-form"/,'聊天可以从设置管理配对');
  await dom.click({action:'settings-back'});
  assert.match(dom.app.innerHTML,/id="agent-form"/,'离开设置返回聊天');
  await dom.click({action:'agent-back'});
  assert.match(dom.app.innerHTML,/睡前放下手机/);
  assert.match(dom.app.innerHTML,/event-health-connect/);
  assert.doesNotMatch(dom.app.innerHTML,/data-agent-connection|pair-form/,'有目标时也不显示配对模块');
  await dom.click({action:'open-settings'});
  assert.match(dom.app.innerHTML,/aria-label="Along 服务"[\s\S]*id="pair-form"/,'设置页仍提供配对');
  await dom.click({action:'settings-back'});
  await dom.click({action:'event-health-connect'});await settle();
  assert.equal(healthImports,1);
  assert.ok(healthEventBindings>=2,'protocol discovery and import both configure native event delivery');
  assert.match(dom.app.innerHTML,/所选健康摘要变化后/);
  assert.equal(requests.filter(item=>item.path==='/events').length,2,'the native outbox owns health uploads; the web app sends only chat');
  assert.doesNotMatch(dom.app.innerHTML,/accept-goal|accept-task|edit-goal|delete-goal|select-runtime|采用/);
  await dom.click({action:'accept-goal',requestId:'forged'});
  assert.equal(requests.some(item=>item.path.startsWith('/super-agent/')),false);
});

test('a system notification opens its bound goal and focuses the exact task before acknowledging',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const item=(id,seq)=>({seq,userId:'u_app_b',kind:'goal_updated',goalId:id,payload:{snapshot:{
    goal:{id,domain:'custom',status:'active',currentRevision:1},revision:{goalId:id,revision:1,title:id,status:'active'},
    tasks:[{id:'t_'+id,goalId:id,status:'open',content:'测试任务 '+id,currentRevision:1}]}}});
  installEventBridge({syncItems:[item('goal_one',1),item('goal_two',2)]});
  const receipts=[],focused=[];
  window.AlongAgentBridge.notification=async (name,value)=>{if(name==='eventTaskOpened')receipts.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus:()=>focused.push(id),scrollIntoView(){}}:null;
  await import(`../web/app.mjs?event-click=${Date.now()}`);await settle();
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_other',goalId:'goal_two',taskId:'t_goal_two',eventId:'e_one'}});
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_app_b',goalId:'goal_two',taskId:'t_goal_two',eventId:'e_old'}});
  assert.match(dom.app.innerHTML,/<h1>goal_one<\/h1>/);
  assert.equal(receipts.length,0);
  await dom.fireWindow('along-notification-open',{detail:{kind:'reminder_due',userId:'u_app_b',goalId:'goal_two',taskId:'t_goal_two',eventId:'e_two'}});
  await settle();assert.match(dom.app.innerHTML,/<h1>测试任务 goal_two<\/h1>/);
  assert.deepEqual(focused,['event-task-t_goal_two']);assert.equal(receipts.at(-1).taskId,'t_goal_two');
});

function boundSeed() {
  return {'along.agent.v1':JSON.stringify(config),'along.event-connection.v1':JSON.stringify({
    userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176',
  })};
}
function savedEventWorkspace() {
  const goal={id:'g_saved',domain:'custom',status:'active',revision:1,title:'已设定的目标',metric:null,context:[],
    tasks:[{id:'t_saved',goalId:'g_saved',status:'open',content:'已设定的任务',revision:1}]};
  return JSON.stringify({version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}});
}
const healthStateKey='along.health.v1';
const defaultWorkout={id:'along-health-weekly-workout',type:'workout',target:120};
test('bound health storage removes only the exact legacy default and keeps imports, observations and offline data',async()=>{
  const seed=boundSeed(),customWorkout={...defaultWorkout,target:135},annotated={...defaultWorkout,origin:'user'};
  const kept=[customWorkout,annotated,{id:'independent',type:'workout',target:120}];
  seed[healthStateKey]=JSON.stringify({version:1,source:'healthkit',snapshot:{steps:10,selectedTypes:['steps']},goals:[defaultWorkout,...kept]});
  seed['along.event-workspace.v1:u_app_b']=savedEventWorkspace();
  const dom=installDomStub({storage:seed});installEventBridge();document.visibilityState='visible';
  const summary=steps=>({steps,selectedTypes:['steps'],contextReviewAllowed:true});
  window.AlongHealthBridge={connect:async()=>summary(30),healthEvents:async()=>({enabled:true})};
  await import(`../web/app.mjs?bound-health-store=${Date.now()}`);await settle();
  const read=()=>JSON.parse(localStorage.getItem(healthStateKey));
  assert.deepEqual(read().goals,kept);assert.equal(read().snapshot.steps,10);
  await dom.fireWindow('along-health-update',{detail:summary(20)});
  assert.equal(read().snapshot.steps,20);assert.deepEqual(read().goals,kept);
  await dom.click({action:'event-health-connect'});await settle();
  assert.equal(read().snapshot.steps,30);assert.deepEqual(read().goals,kept);
  const again=installDomStub({storage:Object.fromEntries(dom.store)});window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  let writes=0;const set=localStorage.setItem;
  localStorage.setItem=(k,v)=>{if (k===healthStateKey) writes++;set(k,v);};
  await import(`../web/app.mjs?clean-health-restart=${Date.now()}`);await settle();
  assert.equal(writes,0);assert.deepEqual(read().goals,kept);
  assert.match(again.app.innerHTML,/<h1>已设定的目标<\/h1>/);
});
test('bound health storage stays empty on fresh observation and manual import even when pairing is discovered late',async()=>{
  const seed=boundSeed();delete seed['along.event-connection.v1'];
  const dom=installDomStub({storage:seed});document.visibilityState='visible';installEventBridge();
  window.AlongHealthBridge={connect:async()=>({steps:42,selectedTypes:['steps']}),healthEvents:async()=>({enabled:true})};
  await import(`../web/app.mjs?later-bound-health=${Date.now()}`);await settle();
  const read=()=>JSON.parse(localStorage.getItem(healthStateKey));
  assert.deepEqual(read().goals,[]);
  await dom.fireWindow('along-health-update',{detail:{steps:15,selectedTypes:['steps']}});
  assert.deepEqual(read().goals,[]);assert.equal(read().snapshot.steps,15);
  await dom.click({action:'event-health-connect'});await settle();
  assert.deepEqual(read().goals,[]);assert.equal(read().snapshot.steps,42);
});
test('task reminder plans render source, time, frequency or question and survive an offline restart',async()=>{
  const seed=boundSeed(),dom=installDomStub({storage:seed}),when='2099-11-23T02:00:00Z';
  const timed=(source,repeat,fields={})=>({scheduledAt:when,reminderPlan:{state:'scheduled',source,repeat,explanation:'提前安排准备',...fields}});
  const cases={weekly:timed('agent','weekly',{weekday:1}),daily:timed('agent','daily'),once:timed('agent','once'),
    user:timed('user','once'),question:{reminderPlan:{state:'needs_time',question:'何时提醒你 <准备>？'}},
    off:{reminderPlan:{state:'off',reason:'opt_out'}},untimed:{reminderPlan:{state:'off',reason:'untimed'}},old:{scheduledAt:when}};
  const tasks=Object.entries(cases).map(([id,plan])=>({id,goalId:'g_plans',status:'open',content:'任务 '+id,currentRevision:1,...plan}));
  const snapshot={goal:{id:'g_plans',domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:'g_plans',revision:1,title:'测试提醒',status:'active'},tasks};
  installEventBridge({syncItems:[{seq:1,userId:'u_app_b',goalId:'g_plans',kind:'task_updated',payload:{snapshot}}]});
  const projections=[];window.AlongAgentBridge.notification=async(name,value)=>{if (name==='eventTaskSync') projections.push(value);return {};};
  await import(`../web/app.mjs?reminder-plan-rows=${Date.now()}`);await settle();
  const check=async dom=>{
    for (const [id,freq] of [['weekly','每周一'],['daily','每天'],['once','一次']]) {
      await dom.click({action:'event-task-detail',taskId:id});
      for (const expected of ['Agent 安排','下次',freq,'提前安排准备',new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(when))]) assert.ok(dom.app.innerHTML.includes(expected),expected);
      await dom.click({action:'event-task-back'});
    }
    for (const [id,pattern] of [['user',/一次/],['question',/何时提醒你 &lt;准备&gt;？/],['off',/关闭提醒/],['old',/执行时间/]]) {
      await dom.click({action:'event-task-detail',taskId:id});assert.match(dom.app.innerHTML,pattern);
      await dom.click({action:'event-task-back'});
    }
  };
  await check(dom);
  assert.deepEqual(projections.at(-1).reminders.map(r=>r.taskId).sort(),['daily','old','once','user','weekly']);
  assert.ok(projections.at(-1).reminders.every(r=>r.scheduledAt===new Date(when).toISOString()));
  const reopened=installDomStub({storage:Object.fromEntries(dom.store)});window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  await import(`../web/app.mjs?reminder-plan-offline=${Date.now()}`);await settle();await check(reopened);
});
test('task time labels follow the server-calibrated clock when the device clock is behind',async()=>{
  const realNow=Date.now,deviceNow=Date.parse('2026-11-30T01:00:00Z'),serverNow='2026-12-30T01:00:00Z';
  Date.now=()=>deviceNow;
  try {
    const dom=installDomStub({storage:boundSeed()});document.visibilityState='visible';
    const when='2026-12-15T02:00:00Z'; // past on the server clock, future on the device clock
    const task={id:'t_clock',goalId:'g_clock',status:'open',content:'按服务器时钟显示的任务',currentRevision:1,scheduledAt:when,
      reminderPlan:{state:'scheduled',source:'agent',repeat:'daily',timezone:'Asia/Shanghai',explanation:'每天提醒'}};
    const snapshot={goal:{id:'g_clock',domain:'custom',status:'active',currentRevision:1},
      revision:{goalId:'g_clock',revision:1,title:'时钟目标',status:'active'},tasks:[task]};
    window.AlongAgentBridge={request:async input=>{
      if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:'u_app_b'};
      if(input.path==='/sync')return {items:input.body.after_seq===0&&!input.body.tasks_page?[{seq:1,userId:'u_app_b',goalId:'g_clock',kind:'task_updated',payload:{snapshot}}]:[],clock:{serverTime:serverNow,nextBoundary:null}};
      if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
      if(['/requests/status','/results/status'].includes(input.path))throw Object.assign(Error('未找到接口'),{status:404});
      throw Error(`Unexpected endpoint: ${input.path}`);
    }};
    await import(`../web/app.mjs?clock-calibrated=${realNow()}`);await settle();
    assert.match(dom.app.innerHTML,/每天/,'任务行时间应按服务端校准时钟显示每日时刻');
    await dom.click({action:'event-task-detail',taskId:'t_clock'});
    assert.match(dom.app.innerHTML,/每天/);
    assert.doesNotMatch(dom.app.innerHTML,/下次/,'服务端时钟已过首次时刻时不应再显示下次日期');
    await dom.click({action:'event-task-back'});
  } finally {Date.now=realNow;}
});

test('initial network sync opens the saved goal; user can intentionally return to an empty new chat through reconnect',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  const state={syncItems:[]};installEventBridge(state);
  await import(`../web/app.mjs?new-choice=${Date.now()}`);await settle();
  const snapshot={goal:{id:'g_server',domain:'custom',status:'active',currentRevision:1},revision:{goalId:'g_server',revision:1,title:'已有目标',status:'active'},tasks:[]};
  state.syncItems=[{seq:1,userId:'u_app_b',kind:'goal_updated',goalId:'g_server',payload:{snapshot}}];
  await dom.tick(3000);await settle();assert.match(dom.app.innerHTML,/<h1>已有目标<\/h1>/);assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  await dom.click({action:'new-goal'});await dom.tick(3000);await settle();assert.match(dom.app.innerHTML,/agent-composer/);
  const cache=Object.fromEntries(dom.store);const restored=installDomStub({storage:cache});installEventBridge(state);
  await import(`../web/app.mjs?preserve-choice=${Date.now()}`);await settle();
  assert.match(restored.app.innerHTML,/说说你想做什么/);await restored.click({action:'agent-back'});
  assert.match(restored.app.innerHTML,/<h1>已有目标<\/h1>/);
});

test('archiving a goal while chatting still lets the user return to the goal home',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const snapshot={goal:{id:'g_archive',domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:'g_archive',revision:1,title:'一项合成目标',status:'active'},tasks:[]};
  const bridge={syncItems:[{seq:1,userId:'u_app_b',kind:'goal_updated',goalId:'g_archive',payload:{snapshot}}]};
  installEventBridge(bridge);
  await import(`../web/app.mjs?event-archive=${Date.now()}`);await settle();
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:'g_archive'});
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/agent-composer/);
  const archived=structuredClone(snapshot);
  Object.assign(archived.goal,{status:'archived',currentRevision:2});
  Object.assign(archived.revision,{status:'archived',revision:2});
  bridge.syncItems.push({seq:2,userId:'u_app_b',kind:'goal_updated',goalId:'g_archive',payload:{snapshot:archived}});
  await dom.tick(3000);await settle();
  await dom.click({action:'agent-back'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-composer/,'return must leave the archived goal conversation');
  assert.doesNotMatch(dom.app.innerHTML,/一项合成目标/,'archived goals must not remain on the active home');
  assert.match(dom.app.innerHTML,/当前目标/);
});

// Unlike the default lightweight stub, this rebuilds a composing element on every render.
// That makes stale .value restoration observable instead of testing only the HTML string.
function trackComposingTextarea(dom) {
  let html=dom.app.innerHTML,input=null;
  const query=dom.app.querySelector.bind(dom.app);
  Object.defineProperty(dom.app,'innerHTML',{get:()=>html,set:value=>{
    html=value;
    const match=html.match(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/);
    input=match?{value:match[2],dataset:{draftScope:match[1].match(/data-draft-scope="([^"]*)"/)?.[1]},
      style:{},scrollHeight:48,selectionStart:0,selectionEnd:0,matches:selector=>selector==='#agent-form textarea',
      focus(){document.activeElement=this;},setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}}:null;
  }});
  dom.app.querySelector=selector=>selector==='#agent-form textarea'?input:query(selector);
  return ()=>input;
}

test('automatic connection retries preserve the live draft focus and full selection',async()=>{
  const seed=boundSeed();seed['along.event-workspace.v1:u_app_b']=savedEventWorkspace();
  const dom=installDomStub({storage:seed}),composing=trackComposingTextarea(dom);
  document.visibilityState='visible';
  window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  await import(`../web/app.mjs?offline-composing-selection=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  composing().value='保留这段正在编辑的文字';
  await dom.app.dispatch('input',{target:composing()});
  composing().focus();composing().setSelectionRange(3,9);
  await dom.tick(3000);await settle();
  assert.equal(composing().value,'保留这段正在编辑的文字');
  assert.equal(document.activeElement,composing(),'the retry must not strand focus on a detached textarea');
  assert.equal(composing().selectionStart,3);
  assert.equal(composing().selectionEnd,9);
});

test('chat keeps the active IME editor across reconnect and sync, then sends the committed candidate',async()=>{
  const seed=boundSeed();seed['along.event-workspace.v1:u_app_b']=savedEventWorkspace();
  const dom=installDomStub({storage:seed}),editor=trackComposingTextarea(dom);
  document.visibilityState='visible';
  window.AlongAgentBridge={request:async()=>{throw Error('offline');}};
  await import('../web/app.mjs?ime-reconnect-and-sync');await settle();
  await dom.click({action:'event-chat'});
  const original=editor();original.focus();
  await dom.app.dispatch('compositionstart',{target:original});
  original.value='ni';
  await dom.app.dispatch('input',{target:original});

  const snapshot={goal:{id:'g_saved',domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:'g_saved',revision:1,title:'已设定的目标',status:'active'},tasks:[]};
  const goal={seq:1,userId:'u_app_b',kind:'goal_updated',goalId:'g_saved',payload:{snapshot}};
  const reply={seq:2,userId:'u_app_b',kind:'message',goalId:'g_saved',
    payload:{snapshot,message:{id:'m_ime',eventId:'e_ime',role:'assistant',direction:'outbound',text:'一条同步的回复',seq:2}}};
  const requests=installEventBridge({syncItems:[goal,reply]});
  await dom.tick(3000);await settle();
  assert.equal(JSON.parse(dom.storage.get('along.event-workspace.v1:u_app_b')).cursor,2);
  assert.equal(editor(),original,'a browser-owned candidate range cannot move to a replacement textarea');
  assert.equal(document.activeElement,original);
  original.value='你';
  await dom.app.dispatch('compositionend',{target:original});
  await dom.app.dispatch('input',{target:original});
  await settle();
  assert.match(dom.app.innerHTML,/一条同步的回复/);
  assert.equal(editor().value,'你');
  await dom.submitForm('agent-form',{message:editor().value});await settle();
  assert.deepEqual(requests.filter(item=>item.path==='/events').map(item=>item.body.payload.text),['你']);
});

test('a draft in the real composing element never migrates from an archived goal to a fresh conversation',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  const composing=trackComposingTextarea(dom);
  document.visibilityState='visible';
  const snapshot={goal:{id:'g_draft',domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:'g_draft',revision:1,title:'Old synthetic goal',status:'active'},tasks:[]};
  const bridge={syncItems:[{seq:1,userId:'u_app_b',kind:'goal_updated',goalId:'g_draft',payload:{snapshot}}]};
  const requests=installEventBridge(bridge);
  await import(`../web/app.mjs?event-draft-scope=${Date.now()}`);await settle();
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:'g_draft'});
  await dom.click({action:'event-chat'});
  const submit=async()=>{
    await dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message:composing().value},querySelector:()=>composing(),reset(){},setAttribute(){}},preventDefault(){}});
    await settle();
  };
  composing().value='Archive this synthetic goal';await submit();
  composing().value='Supplement intended for old goal';
  await dom.app.dispatch('input',{target:composing()});
  // A same-scope poll must retain the actual input and its focused selection.
  await dom.tick(3000);await settle();
  assert.equal(composing().value,'Supplement intended for old goal');
  const oldEditor=composing();oldEditor.focus();
  await dom.app.dispatch('compositionstart',{target:oldEditor});
  const archived=structuredClone(snapshot);
  Object.assign(archived.goal,{status:'archived',currentRevision:2});
  Object.assign(archived.revision,{status:'archived',revision:2});
  bridge.syncItems.push({seq:2,userId:'u_app_b',kind:'goal_updated',goalId:'g_draft',payload:{snapshot:archived}});
  await dom.tick(3000);await settle();
  assert.notEqual(composing(),oldEditor,'archiving the editing scope must replace its IME session');
  assert.equal(composing().value,'','the new conversation must not inherit another goal’s text');
  const cache=JSON.parse(localStorage.getItem('along.event-workspace.v1:u_app_b'));
  assert.equal(cache.drafts['goal:g_draft'],'Supplement intended for old goal');
  composing().value='A fresh synthetic goal';await submit();
  const sent=requests.filter(item=>item.path==='/events').at(-1).body;
  assert.equal(sent.payload.text,'A fresh synthetic goal');
  assert.equal(sent.goal_id,undefined);assert.equal(sent.causation_id,undefined);
});

test('binding a live conversation to a goal preserves the unsent follow-up through return and reopening',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  const composing=trackComposingTextarea(dom);
  document.visibilityState='visible';
  const bridge={syncItems:[]};
  const requests=installEventBridge(bridge);
  await import(`../web/app.mjs?event-bound-draft=${Date.now()}`);await settle();
  composing().value='Start a synthetic goal';
  await dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message:composing().value},querySelector:()=>composing(),reset(){},setAttribute(){}},preventDefault(){}});
  await settle();
  const root=requests.find(item=>item.path==='/events').body.event_id;
  composing().value='Second sentence intended for the same conversation';
  await dom.app.dispatch('input',{target:composing()});
  const snapshot={goal:{id:'g_bound',domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:'g_bound',revision:1,title:'Bound synthetic goal',status:'active'},tasks:[]};
  bridge.syncItems.push({seq:1,userId:'u_app_b',kind:'message',goalId:'g_bound',payload:{snapshot,conversation_id:root,
    message:{id:'msg_bound',eventId:'evt_bound',role:'assistant',direction:'outbound',text:'已建立合成目标',seq:1,causationId:root}}});
  await dom.tick(3000);await settle();
  if (!composing()) await dom.click({action:'event-chat'});
  assert.equal(composing().value,'Second sentence intended for the same conversation');
  assert.equal(composing().dataset.draftScope,`conversation:${root}`);
  await dom.click({action:'agent-back'});await dom.click({action:'event-chat'});
  assert.equal(composing().value,'Second sentence intended for the same conversation');
});

import {recommendation} from './recommendation-fixture.mjs';

test('a recommendation is visible in its original goal and its notification opens evidence rather than the old task row',async()=>{
  const goal={id:'g_source_ui',domain:'custom',status:'active',revision:1,title:'原运动目标',metric:null,context:[],tasks:[
    {id:'t_source_ui',goalId:'g_source_ui',status:'open',content:'周五安排徒步',revision:1}]};
  const result={eventId:'reply_source_ui',id:'msg_source_ui',role:'assistant',text:'已检索路线',seq:1,goalId:goal.id,taskId:'t_source_ui',
    recommendation:recommendation(),notificationEventId:'reply_source_ui',status:'received'};
  const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{[result.eventId]:result},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  const requests=installEventBridge(),receipts=[],scrolled=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')receipts.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView:()=>scrolled.push(id)}:null;
  await import(`../web/app.mjs?recommendation-ui=${Date.now()}`);await settle();
  assert.match(dom.app.innerHTML,/原运动目标/);assert.doesNotMatch(dom.app.innerHTML,/recommendation-card/);
  await dom.click({action:'event-task-detail',taskId:'t_source_ui'});assert.match(dom.app.innerHTML,/周末徒步方案/);assert.match(dom.app.innerHTML,/依据来源/);
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_app_b',goalId:goal.id,taskId:'t_source_ui',eventId:result.eventId,kind:'recommendation_ready'}});
  assert.ok(scrolled.includes('event-message-'+result.eventId));assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  assert.equal(receipts.at(-1).taskId,'t_source_ui');
  await dom.click({action:'event-recommendation-feedback',eventId:result.eventId});
  assert.match(dom.app.innerHTML,/关于「周末徒步方案」/);
  await dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message:'更想要短一点的路线'},querySelector:()=>null,reset(){},setAttribute(){}},preventDefault(){}});await settle();
  const sent=requests.find(r=>r.path==='/events').body;
  assert.equal(sent.goal_id,goal.id);assert.equal(sent.task_id,'t_source_ui');assert.equal(sent.event_type,'along.user_message');
});

test('visible and resumed recommendation cards re-evaluate expiry even when sync is empty or offline',async()=>{
  const realNow=Date.now;let now=realNow();Date.now=()=>now;
  try {
    const goal={id:'g_expiry',domain:'custom',status:'active',revision:1,title:'原目标',metric:null,context:[],tasks:[{id:'t_g_expiry',goalId:'g_expiry',status:'open',content:'研究方案',revision:1}]};
    const r=recommendation();r.retrievedAt=new Date(now-1000).toISOString();r.validUntil=new Date(now+1000).toISOString();
    r.sources=r.sources.map(s=>({...s,retrievedAt:r.retrievedAt,expiresAt:r.validUntil}));
    const m={eventId:'reply_expiry',taskId:'t_g_expiry',role:'assistant',text:'结果',goalId:goal.id,status:'received',recommendation:r};
    const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{[m.eventId]:m},drafts:{'goal:g_expiry':'保留未发送的补充'}};
    const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
    document.visibilityState='visible';installEventBridge();
    await import(`../web/app.mjs?recommendation-expiry=${realNow()}`);await settle();await dom.click({action:'event-task-detail',taskId:'t_g_expiry'});assert.match(dom.app.innerHTML,/推荐已就绪/);
    now+=2000;await dom.tick(3000);await settle();assert.match(dom.app.innerHTML,/资料已过期/);
    assert.doesNotMatch(dom.app.innerHTML,/>适合考虑</);
    now-=2000;await dom.tick(3000);await settle();assert.match(dom.app.innerHTML,/推荐已就绪/);
    now+=2000;window.AlongAgentBridge.request=async()=>{throw Error('offline');};
    await dom.fireWindow('pageshow');await settle();assert.match(dom.app.innerHTML,/资料已过期/);
    assert.equal(JSON.parse(localStorage.getItem('along.event-workspace.v1:u_app_b')).drafts['goal:g_expiry'],'保留未发送的补充');
  } finally {Date.now=realNow;}
});


test('a recommendation notification waits for its own message through offline and delayed sync before acknowledging',async()=>{
  const goal={id:'g_race',domain:'custom',status:'active',revision:1,title:'原目标',metric:null,context:[],tasks:[
    {id:'t_race',goalId:'g_race',status:'open',content:'原徒步研究任务',revision:1}]};
  const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  document.visibilityState='visible';const state={syncItems:[]},requests=installEventBridge(state),receipts=[],scrolled=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')receipts.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView:()=>scrolled.push(id)}:null;
  await import(`../web/app.mjs?recommendation-race=${Date.now()}`);await settle();
  const online=window.AlongAgentBridge.request;window.AlongAgentBridge.request=async()=>{throw Error('offline');};
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_app_b',goalId:goal.id,taskId:'t_race',eventId:'reply_race',kind:'recommendation_ready'}});await settle();
  assert.equal(receipts.length,0);assert.equal(scrolled.includes('event-task-t_race'),false);
  window.AlongAgentBridge.request=online;await dom.tick(3000);await settle();assert.equal(receipts.length,0);
  state.syncItems=[{seq:2,userId:'u_app_b',kind:'message',goalId:goal.id,taskId:'t_race',payload:{recommendation:recommendation(),
    snapshot:{goal:{...goal,currentRevision:1},revision:{goalId:goal.id,revision:1,title:goal.title,status:'active'},tasks:goal.tasks.map(t=>({...t,currentRevision:t.revision}))},
    notification:{event_id:'reply_race',kind:'recommendation_ready',revision:1},
    message:{id:'msg_race',eventId:'reply_race',role:'assistant',direction:'outbound',text:'结果已就绪',seq:2}}}];
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/周末徒步方案/);assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  assert.ok(scrolled.includes('event-message-reply_race'));assert.equal(receipts.length,1);assert.equal(receipts[0].eventId,'reply_race');
  assert.ok(requests.some(r=>r.path==='/sync'));
});


test('a completed research task result opens the matching sourced recommendation without completing an outing',async()=>{
  const goal={id:'g_research_done',domain:'custom',status:'active',revision:1,title:'原运动目标',metric:null,context:[],tasks:[
    {id:'t_research_done',goalId:'g_research_done',status:'done',content:'联网比较徒步方案',revision:2},
    {id:'t_outing',goalId:'g_research_done',status:'open',content:'周末完成徒步',revision:1}]};
  const result={eventId:'reply_research_done',role:'assistant',text:'研究结果',goalId:goal.id,taskId:'t_research_done',status:'received',recommendation:recommendation(),notificationEventId:'reply_research_done'};
  const saved={version:1,recommendationsVersion:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{[result.eventId]:result},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  installEventBridge();const receipts=[],scrolled=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')receipts.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView:()=>scrolled.push(id)}:null;
  await import(`../web/app.mjs?completed-research-result=${Date.now()}`);await settle();
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_app_b',goalId:goal.id,taskId:'t_research_done',eventId:result.eventId,kind:'task_result',revision:2}});
  assert.match(dom.app.innerHTML,/周末徒步方案/);assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);assert.ok(scrolled.includes('event-message-'+result.eventId));
  assert.equal(receipts.length,1);assert.equal(receipts[0].taskId,'t_research_done');
  assert.equal(JSON.parse(localStorage.getItem('along.event-workspace.v1:u_app_b')).goals[goal.id].tasks.find(t=>t.id==='t_outing').status,'open');
});

for (const location of ['cached','second page','interrupted','repeated cursor','fourth page','other goal']) {
  test(`a result notification resolves its task outside the snapshot (${location})`,async()=>{
    const cached=location==='cached';
    const userId='u_app_b',goalId='g_history',taskId='t_old';
    const goal={id:goalId,domain:'custom',status:'active',revision:1,title:'历史活动',metric:null,context:[],tasks:[]};
    const old={id:taskId,goalId,revision:1,status:'done',content:'早期调研'};
    const message={eventId:'old_notice',role:'assistant',text:'调研回执',goalId,taskId,status:'received',
      recommendation:recommendation(),audience:'background',notificationRevision:1,resultEvidence:{kind:'research',id:'old_notice'},notificationEventId:'old_notice'};
    const saved={version:1,recommendationsVersion:1,conversationVersion:1,userId,cursor:1,activeGoalId:goalId,conversationId:null,
      goals:{[goalId]:goal},messages:{old_notice:message},drafts:{},...(cached?{history:{goalId,tasks:[old],exhausted:true,includesAgent:true,lifecycleVersion:1}}:{})};
    const dom=installDomStub({storage:{...boundSeed(),['along.event-workspace.v1:'+userId]:JSON.stringify(saved)}});
    document.visibilityState='visible';installEventBridge();
    const bridge=window.AlongAgentBridge.request,lookups=[],opened=[];
    window.AlongAgentBridge.request=async input=>{
      const page=input.body?.tasks_page;
      if (!page) return bridge(input);
      lookups.push(page.cursor??'first');
      if (page.cursor&&location==='interrupted'&&lookups.length===2) throw Error('暂时离线');
      if (location==='repeated cursor') return {items:[],tasks_page:{items:[],nextCursor:'again'}};
      if (location==='fourth page'&&lookups.length<4) return {items:[],tasks_page:{items:[],nextCursor:'page'+(lookups.length+1)}};
      if (location==='other goal') return {items:[],tasks_page:{items:[{...old,goalId:'another_goal',currentRevision:1}]}};
      return {items:[],tasks_page:page.cursor?{items:[{...old,currentRevision:1}]}:{items:[],nextCursor:'page2'}};
    };
    let route;
    window.AlongAgentBridge.notification=async(name,value)=>{
      if(name==='eventTaskOpened') opened.push(value.taskId);
      return name==='eventTaskSync'?{route}:{};
    };
    document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView(){}}:null;
    await import('../web/app.mjs?outside-notice='+location);await settle();
    route={userId,goalId,taskId,eventId:'old_notice',kind:'task_result'};
    await dom.fireWindow('along-notification-open',{detail:route});await settle();
    if (['interrupted','repeated cursor','fourth page','other goal'].includes(location)) {
      assert.deepEqual(opened,[]);
      assert.match(dom.app.innerHTML,/<h1>历史活动<\/h1>/);
    }
    if (location==='fourth page') assert.deepEqual(lookups,['first','page2','page3']);
    await dom.tick(3000);await settle(); // The native center returns the still-pending tap.
    if (location==='other goal') {assert.deepEqual(opened,[]);assert.doesNotMatch(dom.app.innerHTML,/<h1>早期调研<\/h1>/);return;}
    if (location==='repeated cursor') {
      assert.deepEqual(lookups,['first','again']);assert.deepEqual(opened,[]);return;
    }
    assert.deepEqual(opened,[taskId]);
    assert.match(dom.app.innerHTML,/<h1>早期调研<\/h1>/);
    assert.match(dom.app.innerHTML,/周末徒步方案/);
    assert.deepEqual(lookups,cached?[]:location==='interrupted'?['first','page2','page2']:location==='fourth page'?['first','page2','page3','page4']:['first','page2']);
    assert.equal(JSON.parse(localStorage.getItem('along.event-workspace.v1:'+userId)).history?.tasks.length,cached?1:undefined);
  });
}

test('a weekly reminder focuses its exact occurrence before recording that the detail opened',async()=>{
  const userId='u_app_b',goalId='g_recurrence',taskId='t_recurring';
  const occurrence=id=>({id,taskId,weekly:true,revision:1,result:'pending',timezone:'Asia/Shanghai',
    arrangement:{title:id,detail:'拉伸',prepare_at:'2026-12-01T00:00:00Z',action_at:'2026-12-01T01:00:00Z',scheduled_at:'2026-12-01T01:00:00Z'}});
  const task={id:taskId,goalId,status:'open',content:'每周重复拉伸',currentRevision:1,
    occurrence:occurrence('occ_first'),additionalOccurrences:[occurrence('occ_second')]};
  const snapshot={occurrenceContract:1,goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'练习'},tasks:[task]};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  installEventBridge({syncItems:[{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot}}]});
  const events=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')events.push(['opened',value.eventId]);return {};};
  document.getElementById=id=>{
    const tag=dom.app.innerHTML.match(new RegExp('<[^>]+id="'+id+'"[^>]*>'))?.[0];
    return tag?{focus(){if (tag.includes('tabindex="-1"'))events.push(['focus',id]);},scrollIntoView(){events.push(['scroll',id]);}}:null;
  };
  await import('../web/app.mjs?weekly-notice-focus');await settle();
  await dom.fireWindow('along-notification-open',{detail:{userId,goalId,taskId,occurrenceId:'occ_second',eventId:'second_week',kind:'reminder'}});
  await settle();
  assert.match(dom.app.innerHTML,/id="event-task-occ_second"/);
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_first"/);
  assert.deepEqual(events,[['focus','event-task-occ_second'],['scroll','event-task-occ_second'],['opened','second_week']]);
});

test('leaving while a tapped occurrence is loading dismisses only that route and ignores its late response',async()=>{
  const userId='u_app_b',goalId='g_pending',taskId='t_repeat';
  const task={id:taskId,goalId,status:'open',currentRevision:1,content:'晨间拉伸'};
  const snapshot={occurrenceContract:1,goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'晨间活动'},tasks:[task]};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  installEventBridge({syncItems:[{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot}}]});
  const bridge=window.AlongAgentBridge.request,receipts=[];
  let respond;
  window.AlongAgentBridge.request=input=>input.body?.tasks_page?.occurrence_id?
    new Promise(resolve=>{respond=resolve;}):bridge(input);
  window.AlongAgentBridge.notification=async(name,value)=>{if(name!=='eventTaskSync')receipts.push([name,value.eventId]);return {};};
  await import('../web/app.mjs?leave-pending-notification');await settle();
  await dom.fireWindow('along-notification-open',{detail:{userId,goalId,taskId,occurrenceId:'old_week',eventId:'old_reminder',kind:'reminder'}});
  await settle();assert.equal(typeof respond,'function');
  await dom.click({action:'event-chat'});
  const occurrence={id:'old_week',taskId,weekly:true,revision:1,result:'completed',timezone:'Asia/Shanghai',
    arrangement:{title:'一次旧提醒',detail:'拉伸',prepare_at:'2026-11-01T00:00:00Z',action_at:'2026-11-01T01:00:00Z',scheduled_at:'2026-11-01T01:00:00Z'}};
  respond({tasks_page:{items:[{...task,occurrence}]}});
  await settle();
  assert.match(dom.app.innerHTML,/id="agent-form"/);
  assert.deepEqual(receipts,[['eventTaskDismissed','old_reminder']]);
});

test('a late result from an earlier notification keeps the most recently opened task on screen',async()=>{
  const userId='u_app_b',goalId='g_two_notices';
  const tasks=['t_research','t_reminder'].map(id=>({id,goalId,status:'open',content:id,revision:1}));
  const goal={id:goalId,domain:'custom',status:'active',revision:1,title:'两条通知',metric:null,context:[],tasks};
  const snapshot={goal:{...goal,currentRevision:1},revision:{goalId,revision:1,title:goal.title,status:'active'},tasks:tasks.map(t=>({...t,currentRevision:1}))};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const state={syncItems:[{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot}}]},opened=[];
  installEventBridge(state);
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView(){}}:null;
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')opened.push(value.eventId);return {};};
  await import('../web/app.mjs?two-notice-taps');await settle();
  await dom.fireWindow('along-notification-open',{detail:{userId,goalId,taskId:'t_research',eventId:'first_result',kind:'recommendation_ready'}});
  await settle();assert.deepEqual(opened,[]);
  await dom.fireWindow('along-notification-open',{detail:{userId,goalId,taskId:'t_reminder',eventId:'second_reminder',kind:'reminder'}});
  await settle();assert.deepEqual(opened,['second_reminder']);assert.match(dom.app.innerHTML,/<h1>t_reminder<\/h1>/);
  state.syncItems.push({seq:2,userId,goalId,taskId:'t_research',kind:'message',payload:{recommendation:recommendation(),snapshot,
    notification:{event_id:'first_result',kind:'recommendation_ready',revision:1},
    message:{id:'msg_first_result',eventId:'first_result',role:'assistant',direction:'outbound',text:'结果到了',seq:2}}});
  await dom.tick(3000);await settle();
  assert.ok(JSON.parse(localStorage.getItem('along.event-workspace.v1:'+userId)).messages.first_result);
  assert.deepEqual(opened,['second_reminder']);
  assert.match(dom.app.innerHTML,/<h1>t_reminder<\/h1>/);
  await dom.click({action:'event-task-back'});await dom.click({action:'event-task-detail',taskId:'t_research'});
  assert.match(dom.app.innerHTML,/周末徒步方案/);
});


test('goal chat contains direct dialogue while background recommendations stay in the goal and notification target',async()=>{
  const goal={id:'g_private_chat',domain:'custom',status:'active',revision:1,title:'真实目标',metric:null,context:[],tasks:[
    {id:'t_private_chat',goalId:'g_private_chat',status:'open',content:'周五安排徒步',revision:1}]};
  const direct={eventId:'direct_user',role:'user',text:'请补齐提醒计划，这是我本人发的消息',goalId:goal.id,audience:'conversation',status:'received'};
  const answer={eventId:'direct_answer',role:'assistant',text:'这是给你的直接答复',goalId:goal.id,audience:'conversation',status:'received'};
  const internal={eventId:'internal_run',role:'assistant',text:'内部验收补排完成流水',goalId:goal.id,audience:'background',status:'received'};
  const result={eventId:'background_recommendation',role:'assistant',text:'后台推荐任务完成',goalId:goal.id,taskId:'t_private_chat',
    audience:'background',recommendation:recommendation(),notificationEventId:'background_recommendation',status:'received'};
  const saved={version:1,conversationVersion:1,recommendationsVersion:1,userId:'u_app_b',cursor:4,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:Object.fromEntries([direct,answer,internal,result].map(m=>[m.eventId,m])),drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  installEventBridge();const receipts=[],scrolled=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')receipts.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView:()=>scrolled.push(id)}:null;
  await import(`../web/app.mjs?direct-chat-boundary=${Date.now()}`);await settle();
  assert.doesNotMatch(dom.app.innerHTML,/recommendation-card/);
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/这是我本人发的消息/);assert.match(dom.app.innerHTML,/这是给你的直接答复/);
  assert.doesNotMatch(dom.app.innerHTML,/内部验收补排完成流水|后台推荐任务完成|周末徒步方案/);
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_app_b',goalId:goal.id,taskId:'t_private_chat',eventId:result.eventId,kind:'recommendation_ready'}});
  assert.match(dom.app.innerHTML,/周末徒步方案/);assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  assert.ok(scrolled.includes('event-message-'+result.eventId));assert.equal(receipts.length,1);
  await dom.click({action:'event-recommendation-feedback',eventId:result.eventId});
  assert.match(dom.app.innerHTML,/关于「周末徒步方案」/);assert.doesNotMatch(dom.app.innerHTML,/内部验收补排完成流水/);
});


test('leaving an opened notification lets the goal show a newer background recommendation',async()=>{
  const goal={id:'g_focus',domain:'custom',status:'active',revision:1,title:'原目标',metric:null,context:[],tasks:[{id:'t_g_focus',goalId:'g_focus',status:'open',content:'研究方案',revision:1}]};
  const r=recommendation();r.title='旧方案';
  const m={eventId:'reply_old',taskId:'t_g_focus',role:'assistant',text:'旧结果',goalId:goal.id,audience:'background',status:'received',recommendation:r,notificationEventId:'reply_old'};
  const saved={version:1,conversationVersion:1,recommendationsVersion:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{reply_old:m},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  document.visibilityState='visible';const state={syncItems:[]};installEventBridge(state);
  window.AlongAgentBridge.notification=async()=>({});
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView(){}}:null;
  await import(`../web/app.mjs?focus-review=${Date.now()}`);await settle();
  await dom.fireWindow('along-notification-open',{detail:{userId:'u_app_b',goalId:goal.id,eventId:'reply_old',kind:'recommendation_ready'}});
  assert.match(dom.app.innerHTML,/旧方案/);
  const newer=recommendation();newer.title='新方案';
  state.syncItems=[{seq:2,userId:'u_app_b',kind:'message',goalId:goal.id,taskId:'t_g_focus',payload:{audience:'background',recommendation:newer,snapshot:{goal:{...goal,currentRevision:1},revision:{goalId:goal.id,revision:1,title:goal.title,status:'active'},tasks:goal.tasks.map(t=>({...t,currentRevision:t.revision}))},message:{id:'msg_new',eventId:'reply_new',role:'assistant',direction:'outbound',text:'新结果',seq:2,audience:'background'}}}];
  await dom.tick(3000);await settle();
  await dom.click({action:'event-chat'});await dom.click({action:'agent-back'});
  assert.doesNotMatch(dom.app.innerHTML,/recommendation-card/);
  await dom.click({action:'event-task-detail',taskId:'t_g_focus'});
  assert.match(dom.app.innerHTML,/新方案/);assert.doesNotMatch(dom.app.innerHTML,/旧方案/);
});


test('weather then access expiry updates offline cards independently and retains the draft',async()=>{
  const realNow=Date.now;let now=realNow();Date.now=()=>now;
  try {
    const goal={id:'g_weather',domain:'custom',status:'active',revision:1,title:'原目标',metric:null,context:[],tasks:[{id:'t_g_weather',goalId:'g_weather',status:'open',content:'研究方案',revision:1}]};
    const r=recommendation();r.retrievedAt=new Date(now-1000).toISOString();
    r.validUntil=new Date(now+1000).toISOString();
    r.sources=r.sources.map(s=>({...s,retrievedAt:r.retrievedAt,expiresAt:new Date(now+(s.id==='source_weather'?1000:5000)).toISOString()}));
    const m={eventId:'reply_weather',taskId:'t_g_weather',role:'assistant',text:'结果',goalId:goal.id,status:'received',recommendation:r};
    const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{[m.eventId]:m},drafts:{'goal:g_weather':'保留我的路线偏好'}};
    const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
    document.visibilityState='visible';installEventBridge();
    await import(`../web/app.mjs?weather-expiry=${realNow()}`);await settle();await dom.click({action:'event-task-detail',taskId:'t_g_weather'});
    assert.match(dom.app.innerHTML,/推荐已就绪/);
    window.AlongAgentBridge.request=async()=>{throw Error('offline');};
    now+=2000;await dom.tick(3000);await settle();
    assert.match(dom.app.innerHTML,/天气待更新/);assert.match(dom.app.innerHTML,/路线候选保留/);
    assert.doesNotMatch(dom.app.innerHTML,/资料已过期|>适合考虑</);
    now+=4000;await dom.tick(3000);await settle();
    assert.match(dom.app.innerHTML,/资料已过期/);assert.match(dom.app.innerHTML,/需重新核实/);
    now-=4000;await dom.fireWindow('pageshow');await settle();
    assert.match(dom.app.innerHTML,/天气待更新/);assert.doesNotMatch(dom.app.innerHTML,/资料已过期/);
    assert.equal(JSON.parse(localStorage.getItem('along.event-workspace.v1:u_app_b')).drafts['goal:g_weather'],'保留我的路线偏好');
  } finally {Date.now=realNow;}
});

test('a quiet Agent time task shows execution arrangement rather than claiming an advance reminder',async()=>{
  const goal={id:'g_execute_ui',domain:'custom',status:'active',revision:1,title:'定时研究目标',metric:null,context:[],tasks:[
    {id:'t_execute_ui',goalId:'g_execute_ui',status:'open',content:'研究周末路线',revision:1,scheduledAt:'2099-01-01T11:00:00Z',
      trigger:{version:1,kind:'time',actor:'agent',capability:'research',state:'scheduled',label:'按指定时间执行',conditions:[],notifyBefore:false},
      reminderPlan:{state:'scheduled',source:'user',repeat:'once',timezone:'Asia/Shanghai',explanation:'按照指定时刻执行研究'}},
    {id:'t_execute_waiting',goalId:'g_execute_ui',status:'open',content:'等待研究窗口',revision:1,
      trigger:{version:1,kind:'waiting',actor:'agent',capability:'research',state:'waiting',label:'等待执行窗口',conditions:[],notifyBefore:false},
      reminderPlan:{state:'needs_time',question:'哪一段时间适合执行？'}},
  ]};
  const saved={version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  installEventBridge();await import(`../web/app.mjs?execution-arrangement=${Date.now()}`);await settle();
  await dom.click({action:'event-task-detail',taskId:'t_execute_ui'});
  assert.match(dom.app.innerHTML,/执行安排 · 下次/);
  assert.match(dom.app.innerHTML,/结果保存在任务详情/);
  assert.doesNotMatch(dom.app.innerHTML,/你指定的提醒/);
  await dom.click({action:'event-task-back'});await dom.click({action:'event-task-detail',taskId:'t_execute_waiting'});
  assert.match(dom.app.innerHTML,/执行时间待补/);assert.doesNotMatch(dom.app.innerHTML,/提醒时间待补/);
});

const waitingGoal={id:'g_wait_ui',domain:'custom',status:'active',revision:1,title:'等待目标',metric:null,context:[],tasks:[]};
const waitingSnapshot={goal:{id:waitingGoal.id,domain:'custom',status:'active',currentRevision:1},
  revision:{goalId:waitingGoal.id,revision:1,title:waitingGoal.title,status:'active'},tasks:[]};
function waitingApp(storage={}) {
  const saved={version:1,userId:'u_app_b',cursor:0,activeGoalId:waitingGoal.id,conversationId:null,returnGoalId:waitingGoal.id,
    goals:{[waitingGoal.id]:waitingGoal},messages:{},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),
    [`along.event-workspace.v1:u_app_b`]:JSON.stringify(saved),...storage}});
  document.visibilityState='visible';
  const bridge={syncItems:[]};
  const requests=installEventBridge(bridge);
  return {dom,bridge,requests};
}
const submitChat=(dom,message)=>dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message},
  querySelector:()=>null,reset(){},setAttribute(){}},preventDefault(){}});

test('a submitted chat keeps an accessible waiting row until its own visible reply arrives',async()=>{
  const {dom,bridge,requests}=waitingApp();
  await import(`../web/app.mjs?chat-waiting=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await submitChat(dom,'帮我安排今晚的睡前提醒');await settle();
  const sent=requests.find(item=>item.path==='/events').body.event_id;
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'提交后立即显示等待');
  assert.match(dom.app.innerHTML,/agent-thinking[\s\S]*role="status"|role="status"[\s\S]*agent-thinking/,'等待提示可被辅助技术读出');
  // 等待行只保留三个动态点：状态文字还在 DOM 里，但挂上只对读屏可见的隐藏类。
  const waitingRow=/<div class="agent-message assistant pending" role="status"><div class="agent-thinking">([\s\S]*?)<\/div><\/div>/.exec(dom.app.innerHTML);
  assert.ok(waitingRow,'等待行应当存在');
  assert.match(waitingRow[1],/<span aria-hidden="true"><i><\/i><i><\/i><i><\/i><\/span>/,'等待行里是三个动态点');
  assert.match(waitingRow[1],/<p class="agent-thinking-status">Agent 正在回复…<\/p>/,'状态文字保留在 DOM 里并挂上隐藏类');
  bridge.syncItems=[
    {seq:1,userId:'u_app_b',kind:'message',goalId:waitingGoal.id,payload:{snapshot:waitingSnapshot,presentation:'execution',
      message:{id:'msg_exec_ui',eventId:'out:wait:worker',role:'assistant',direction:'outbound',text:'后台执行完成',seq:1}}},
    {seq:2,userId:'u_app_b',kind:'message',goalId:waitingGoal.id,payload:{snapshot:waitingSnapshot,conversation_id:'another_chat',
      message:{id:'msg_other_ui',eventId:'reply_other_ui',role:'assistant',direction:'outbound',text:'其他会话的回复',seq:2}}},
  ];
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'同步和重渲染后仍在，后台与其他会话的消息不会提前清除');
  assert.match(dom.app.innerHTML,/<p class="agent-thinking-status">Agent 正在回复…<\/p>/,'重渲染后状态文字仍挂上隐藏类');
  bridge.syncItems.push({seq:3,userId:'u_app_b',kind:'message',goalId:waitingGoal.id,payload:{snapshot:waitingSnapshot,
    message:{id:'msg_user_ui',eventId:sent,role:'user',direction:'inbound',text:'帮我安排今晚的睡前提醒',seq:3}}});
  bridge.syncItems.push({seq:4,userId:'u_app_b',kind:'message',goalId:waitingGoal.id,payload:{snapshot:waitingSnapshot,conversation_id:sent,
    message:{id:'msg_reply_ui',eventId:'reply_wait_ui',role:'assistant',direction:'outbound',text:'十一点前放下手机',seq:4,causationId:sent}}});
  await dom.tick(3000);await settle();
  assert.doesNotMatch(dom.app.innerHTML,/Agent 正在回复…/,'当前请求的可见回复结束等待');
  assert.doesNotMatch(dom.app.innerHTML,/agent-thinking/,'回复到达后整条等待气泡移除');
  assert.match(dom.app.innerHTML,/十一点前放下手机/);
});

// 等待文案不出现在屏幕上：它退出视觉布局，但留在无障碍树里，读屏照旧播报。
test('the waiting status text is hidden from the screen but kept for screen readers',()=>{
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
  const declarations=css.match(/\.agent-thinking-status\s*\{([^}]*)\}/)?.[1]??'';
  assert.ok(declarations,'必须有 .agent-thinking-status 规则');
  assert.match(declarations,/position:\s*absolute;/,'状态文字要退出视觉流，不占位');
  assert.match(declarations,/width:\s*1px;/);
  assert.match(declarations,/height:\s*1px;/);
  assert.match(declarations,/overflow:\s*hidden;/);
  assert.match(declarations,/clip-path:\s*inset\(50%\);/);
  assert.match(declarations,/white-space:\s*nowrap;/);
  assert.doesNotMatch(declarations,/display:\s*none/,'display:none 会把状态文字从无障碍树里摘掉，读屏就不再播报');
  assert.doesNotMatch(declarations,/visibility:\s*hidden/,'visibility:hidden 同样会让读屏读不到');
  // 隐藏的文字不能撑开布局：等待气泡里只剩三个点。
  assert.match(css,/\.agent-thinking\s*\{[^}]*position:\s*relative;/,'隐藏文字要有定位基准');
});

test('a failed chat ends the waiting row and keeps the failure feedback',async()=>{
  const {dom,bridge,requests}=waitingApp();
  await import(`../web/app.mjs?chat-waiting-failed=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await submitChat(dom,'这条发送会失败');await settle();
  const sent=requests.find(item=>item.path==='/events').body.event_id;
  assert.match(dom.app.innerHTML,/Agent 正在回复…/);
  bridge.syncItems=[{seq:1,userId:'u_app_b',kind:'delivery_failed',payload:{event_id:sent}}];
  await dom.tick(3000);await settle();
  assert.doesNotMatch(dom.app.innerHTML,/Agent 正在回复…/,'失败后结束等待');
  assert.match(dom.app.innerHTML,/发送未完成/,'保留原有的失败反馈');
});

// 页面这一侧用同一套范围规则：会话被绑定到目标后，原话仍在会话里、「Agent 正在回复…」仍在。
test('binding the conversation to a goal keeps the waiting row on screen',async()=>{
  const {dom,bridge,requests}=waitingApp();
  await import(`../web/app.mjs?chat-waiting-bound=${Date.now()}`);await settle();
  await dom.click({action:'new-goal'});
  await submitChat(dom,'我在新对话里说的第一句');await settle();
  const sent=requests.find(item=>item.path==='/events').body.event_id;
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'提交后立即显示等待');
  bridge.syncItems=[
    {seq:1,userId:'u_app_b',kind:'message',payload:{message:{id:'msg_user_bound',eventId:sent,role:'user',direction:'inbound',text:'我在新对话里说的第一句',seq:1}}},
    {seq:2,userId:'u_app_b',kind:'message',goalId:waitingGoal.id,payload:{snapshot:waitingSnapshot,presentation:'execution',conversation_id:sent,
      message:{id:'msg_worker_bound',eventId:'out:bound:worker',role:'assistant',direction:'outbound',text:'后台执行完成',seq:2}}},
  ];
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'会话被绑定到目标不结束等待');
  assert.match(dom.app.innerHTML,/我在新对话里说的第一句/,'原话仍在会话里');
});

// 切换目标后，请求、原话和等待行必须一起归到新目标：目标内的消息各自起一段会话，
// 旧目标的会话根不能被沿用。否则新目标的原话挂到旧会话上——当前目标看不到自己的原话和
// 等待行，切回旧目标反而看到别人的原话（独立复核第 1 条回归）。
test('switching goals keeps the request, the original message and the waiting row on the new goal',async()=>{
  const goalA={id:'g_switch_a',domain:'custom',status:'active',revision:1,title:'目标 A',metric:null,context:[],tasks:[]};
  const goalB={id:'g_switch_b',domain:'custom',status:'active',revision:1,title:'目标 B',metric:null,context:[],tasks:[]};
  const saved={version:1,userId:'u_app_b',cursor:0,activeGoalId:goalA.id,conversationId:null,returnGoalId:goalA.id,
    goals:{[goalA.id]:goalA,[goalB.id]:goalB},messages:{},drafts:{}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),
      'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),
      'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  document.visibilityState='visible';
  const bridge={syncItems:[]};
  const requests=installEventBridge(bridge);
  await import(`../web/app.mjs?chat-goal-switch=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await submitChat(dom,'目标 A 的原话');await settle();
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'提交后立即显示等待');
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:goalB.id});
  await dom.click({action:'event-chat'});
  assert.doesNotMatch(dom.app.innerHTML,/目标 A 的原话|Agent 正在回复…/,'旧目标的原话和等待不留在新目标里');
  await submitChat(dom,'目标 B 的原话');await settle();
  const events=requests.filter(item=>item.path==='/events');
  assert.deepEqual(events.map(item=>item.body.goal_id),[goalA.id,goalB.id],'两个请求分别属于各自的目标');
  const stored=JSON.parse(dom.storage.get('along.event-workspace.v1:u_app_b')).messages;
  assert.equal(stored[events[1].body.event_id].goalId,goalB.id,'本地记录属于新目标');
  assert.notEqual(stored[events[1].body.event_id].conversationId,stored[events[0].body.event_id].conversationId,
    '新目标的原话不并入旧目标的会话');
  assert.match(dom.app.innerHTML,/目标 B 的原话/,'新目标显示自己的原话');
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'新目标显示自己的等待行');
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:goalA.id});
  await dom.click({action:'event-chat'});
  assert.doesNotMatch(dom.app.innerHTML,/目标 B 的原话/,'旧目标不显示别人的原话');
  assert.match(dom.app.innerHTML,/Agent 正在回复…/,'旧目标仍显示自己的等待行');
});

test('walk completion shows the verified minutes, opens the same day and never asks for manual completion',async()=>{
  const userId='u_app_b',goalId='g_walk',taskId='t_walk';
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const now=Date.now(),at=offset=>new Date(now+offset*60000).toISOString();
  const day=(id,offset)=>({id,taskId,weekly:true,reminderRepeat:'daily',timezone:'Asia/Shanghai',revision:1,
    walking:{target:40,outdoor:true},result:'pending',arrangement:{title:'户外快走40分钟',detail:'户外快走40分钟',
      action_at:at(offset-60),prepare_at:at(offset-60),action_until:at(offset+60),scheduled_at:at(offset),remind_at:at(offset)}});
  const today=day('occ_today',10),tomorrow=day('occ_tomorrow',1450);
  const snapshot=(occurrence,other)=>({occurrenceContract:1,goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'锻炼'},tasks:[{id:taskId,goalId,status:'open',content:'户外快走40分钟',
      currentRevision:3,occurrence,additionalOccurrences:[other],trigger:{version:1,actor:'user',kind:'time',
        capability:'reminder',state:'scheduled',label:'每天提醒',conditions:[],notifyBefore:true}}]});
  const syncItems=[{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot:snapshot(today,tomorrow)}}];
  const calls=installEventBridge({syncItems});
  await import('../web/app.mjs?walk-completed');await settle();
  assert.match(dom.app.innerHTML,/待自动更新/);
  assert.doesNotMatch(dom.app.innerHTML,/event-occurrence-action/);
  const completed={...today,revision:2,result:'completed',completionSource:'health',walking:{...today.walking,minutes:48}};
  syncItems.push({seq:2,userId,goalId,taskId,kind:'task_updated',createdAt:at(0),
    payload:{snapshot:snapshot(tomorrow,completed),occurrence_id:today.id,
      notification:{event_id:'walk_done',kind:'task_completed',revision:2,occurrence_id:today.id}}});
  await dom.tick(3000);await settle();
  assert.match(document.querySelector('#toast').textContent,/已完成 · 户外快走/);
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_today"/);
  const opened=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')opened.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView(){}}:null;
  const route={userId,goalId,taskId,kind:'task_completed',eventId:'walk_done',occurrenceId:today.id};
  await dom.fireWindow('along-notification-open',{detail:route});await settle();
  assert.match(dom.app.innerHTML,/户外步行 48 分钟，目标 40 分钟/);
  assert.match(dom.app.innerHTML,/已完成 · 健康数据已确认/);
  assert.doesNotMatch(dom.app.innerHTML,/event-occurrence-action|occ_tomorrow/);
  assert.equal(opened[0].eventId,'walk_done');
  assert.ok(!calls.some(c=>c.path==='/events'));
});
