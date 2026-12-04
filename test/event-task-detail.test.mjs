import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installDomStub} from './dom-stub.mjs';
import {recommendation} from './recommendation-fixture.mjs';
const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-local-test',token:'b'.repeat(64)};
test('task tabs and other controls inherit a transparent touch highlight',()=>{
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
  const root=css.match(/:root\s*\{([^}]*)\}/)?.[1]??'';
  assert.match(root,/-webkit-tap-highlight-color:\s*transparent\s*;/);
});
let instance=0;
async function fixture({records=true,typed=false,extraTasks=[],pages,history,automaticPage,native=false}={}) {
  const goal={id:'goal_detail',domain:'custom',status:'active',revision:1,title:'周末安排',metric:null,context:[],
    dataSources:[{provider:'apple-health',status:'recommended',reason:'使用活动摘要安排周末运动'}],tasks:[
    {id:'research_task',goalId:'goal_detail',status:'open',content:'查天气后推荐周末路线',revision:1,scheduledAt:'2099-01-02T11:00:00Z',
      reminderPlan:{state:'scheduled',source:'agent',repeat:'weekly',weekday:5,timezone:'Asia/Shanghai',explanation:'周五晚准备'},
      ...(records?{execution:{version:1,count:2,records:[{id:'business_run_one',kind:'research',executedAt:'2098-12-26T11:02:00Z',outcome:'researched',summary:'已整理路线方案'}]}}:{})},
    {id:'outing_task',goalId:'goal_detail',status:'open',content:'实际去徒步',revision:1},
    {id:'dated_task',goalId:'goal_detail',status:'open',content:'有日期的实际行动',revision:1,scheduledAt:'2099-01-03T01:00:00Z'},
  ]};
  goal.tasks.push(...extraTasks);
  if(typed)goal.tasks.push(
    {id:'calc_task',goalId:goal.id,status:'done',content:'核算预算余额',revision:3,trigger:{version:1,kind:'immediate',actor:'agent',capability:'calculation',state:'settled',label:'立即执行',conditions:[],notifyBefore:false},execution:{version:1,count:1,records:[{id:'calc_exec',kind:'calculation',outcome:'calculated',executedAt:'2026-11-18T00:00:00Z',summary:'计算结果：1990 CNY',calculationReceiptId:'calc_'+'a'.repeat(40)}]}},
    {id:'event_task',goalId:goal.id,status:'open',content:'账户连接后核算差额',revision:1,trigger:{version:1,kind:'event',actor:'agent',capability:'calculation',state:'waiting',label:'数据源连接并可读取后执行',conditions:[{kind:'source_ready',provider:'okx',capability:'trading_account_summary'}],notifyBefore:false}},
    {id:'waiting_task',goalId:goal.id,status:'open',content:'等待预算金额',revision:1,trigger:{version:1,kind:'waiting',actor:'agent',capability:'calculation',state:'waiting',label:'请补充每月可存金额',conditions:[],notifyBefore:false}},
    {id:'immediate_task',goalId:goal.id,status:'open',content:'立即核算另一项',revision:1,trigger:{version:1,kind:'immediate',actor:'agent',capability:'calculation',state:'pending',label:'立即执行',conditions:[],notifyBefore:false}}
  );
  const r=recommendation(),other=recommendation();other.title='不属于这项任务的方案';
  const messages={bound:{eventId:'bound',role:'assistant',goalId:goal.id,taskId:'research_task',text:'后台结果',audience:'background',status:'received',recommendation:r,notificationEventId:'bound'},
    other:{eventId:'other',role:'assistant',goalId:goal.id,taskId:'outing_task',text:'另一项结果',audience:'background',status:'received',recommendation:other}};
  const saved={version:1,recommendationsVersion:1,conversationVersion:1,userId:'detail_user',cursor:2,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages,drafts:{'goal:goal_detail':'我的草稿'},
    ...(pages?{occurrenceContract:1}:{}),...(history?{history}:{}),...(automaticPage?{automaticPage}:{})};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'detail_user',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:detail_user':JSON.stringify(saved)}});
  const calls=[];
  if(native)location.protocol='along:';
  window.AlongAgentBridge={request:async r=>{calls.push(r);if(r.path==='/connection/status')return {along:true,ready:true,eventProtocol:1,userId:'detail_user'};if(r.path==='/sync')return {items:[],...(r.body?.tasks_page?{tasks_page:pages?.(r.body.tasks_page)??{items:[]}}:{})};if(r.path==='/sync/ack')return {acked:0};throw Error(r.path);},notification:async()=>({})};
  await import('../web/app.mjs?task-details='+ ++instance);await new Promise(r=>setTimeout(r,30));
  return {dom,calls,goal};
}
test('the three home modules keep sources last and put plans only inside the bound task detail',async()=>{
  const {dom,calls}=await fixture();
  const html=dom.app.innerHTML;
  assert.ok(html.indexOf('周末安排')<html.indexOf('任务分类'));
  assert.ok(html.indexOf('任务分类')<html.indexOf('连接数据源'));
  assert.match(html,/<nav class="task-tabs" aria-label="任务分类">/);
  assert.match(html,/data-action="event-task-pending" aria-current="page">待完成<\/button>/);
  assert.match(html,/data-action="event-task-history" >已结束<\/button>/);
  assert.match(html,/data-action="event-automatic-tasks" >跟进中<\/button>/);
  assert.doesNotMatch(html,/recommendation-card|依据来源|已完成 2 次执行/);
  assert.doesNotMatch(html,/执行时间 · /);
  assert.doesNotMatch(html,/task-schedule-tag/);
  assert.match(html,/class="task-detail-link" data-action="event-task-detail" data-task-id="research_task"/);
  await dom.click({action:'event-task-detail',taskId:'research_task'});
  assert.match(dom.app.innerHTML,/class="content event-task-detail"/);
  assert.match(dom.app.innerHTML,/已完成 2 次执行/);assert.match(dom.app.innerHTML,/已整理路线方案/);
  assert.match(dom.app.innerHTML,/周末徒步方案/);assert.match(dom.app.innerHTML,/依据来源/);
  assert.match(dom.app.innerHTML,/Agent 安排[^<]*每周五/);
  assert.doesNotMatch(dom.app.innerHTML,/task-schedule-tag/);
  assert.doesNotMatch(dom.app.innerHTML,/不属于这项任务的方案|连接数据源|agent-composer/);
  await dom.click({action:'event-task-back'});
  assert.match(dom.app.innerHTML,/任务分类/);assert.doesNotMatch(dom.app.innerHTML,/recommendation-card/);
  assert.equal(calls.some(r=>r.path==='/events'),false,'read-only details never send a user event');
});

for(const native of [false,true]) {
  test(`task detail returns to the same reading position in the ${native?'App':'web'} list after rows move`,async()=>{
    const {dom,calls}=await fixture({native});
    let y=1750;
    const scroller=native?dom.app:window;
    Object.defineProperty(scroller,native?'scrollTop':'scrollY',{get:()=>y});
    scroller.scrollTo=({top})=>{y=top;};
    const link=dom.app.querySelector('[data-action="event-task-detail"][data-task-id="research_task"]');
    link.dataset={action:'event-task-detail',taskId:'research_task'};
    let documentTop=2000,focused=false;
    link.getBoundingClientRect=()=>({top:documentTop-y});
    link.focus=options=>{focused=options?.preventScroll===true;};
    await dom.click(link.dataset,{target:{closest:()=>link}});
    assert.match(dom.app.innerHTML,/class="content event-task-detail"/);
    assert.equal(y,0,'the detail starts at the top even if it has enough content to stay scrolled');
    documentTop+=150; // Another card was added above the original while reading detail.
    await dom.click({action:'event-task-back'});
    assert.equal(focused,true,'keyboard navigation resumes from the detail link');
    assert.equal(documentTop-y,250,'the same card stays at its original viewport offset');
    assert.equal(calls.some(r=>r.path==='/events'),false);
  });
}

test('returning from one period of a repeated task focuses that period in history',async()=>{
  const taskId='walk';
  const occurrence=id=>({id,taskId,revision:1,result:'completed',timezone:'Asia/Shanghai',weekly:true,
    arrangement:{title:'周末散步',detail:'沿河走一圈',prepare_at:'2026-01-01T08:00:00Z',
      action_at:'2026-01-01T09:00:00Z',scheduled_at:'2026-01-01T09:00:00Z'}});
  const {dom}=await fixture({extraTasks:[{id:taskId,goalId:'goal_detail',revision:1,status:'open',content:'散步',
    occurrence:occurrence('week_one'),additionalOccurrences:[occurrence('week_two')]}]});
  await dom.click({action:'event-task-history'});
  for(const period of ['week_one','week_two'])assert.ok(dom.app.innerHTML.includes(`id="event-task-${period}"`));
  const link=dom.app.querySelector('[data-action="event-task-detail"][data-task-id="walk"][data-occurrence-id="week_two"]');
  let focused=false;
  link.focus=()=>{focused=true;};
  await dom.click({action:'event-task-detail',taskId,occurrenceId:'week_two'});
  assert.ok(dom.app.innerHTML.includes('id="event-task-week_two"'));
  await dom.click({action:'event-task-back'});
  assert.equal(focused,true);
});

const userTask=(id,content,scheduledAt)=>({id,goalId:'goal_detail',status:'open',content,revision:1,scheduledAt});
const waitingTask=(task,prerequisiteId)=>({...task,trigger:{version:1,kind:'event',actor:'user',capability:'reminder',
  state:'waiting',label:'等待前置任务完成',conditions:[{kind:'task_completed',task_id:prerequisiteId}],notifyBefore:true}});

test('pending tasks show actionable tasks first and order later tasks by prerequisites, then by time',async()=>{
  const {dom}=await fixture({extraTasks:[
    waitingTask(userTask('exam_two','考科目二','2099-01-01T01:00:00Z'),'exam_one'),
    waitingTask(userTask('exam_one','考科目一','2099-01-03T09:00:00Z'),'enroll'),
    userTask('appointment','准备学车材料','2099-01-02T09:00:00Z'),
    waitingTask(userTask('check_status','核对报名状态','2099-01-03T08:00:00Z'),'enroll'),
    userTask('enroll','报名驾校','2099-01-01T09:00:00Z')
  ]});
  const cards=[...dom.app.innerHTML.matchAll(/id="event-task-([a-z_]+)"/g)].map(match=>match[1]);
  assert.deepEqual(cards,['enroll','appointment','research_task','dated_task','outing_task','check_status','exam_one','exam_two']);
});

test('a task waiting for its prerequisite opens details without a completion action',async()=>{
  const task=waitingTask(userTask('exam_one','考科目一'),'enroll');
  const {dom}=await fixture({extraTasks:[task,userTask('enroll','报名驾校')]});
  const row=dom.app.innerHTML.split('id="event-task-exam_one"')[1].split('</article>')[0];
  assert.match(row,/前置任务 · 报名驾校/);
  assert.doesNotMatch(row,/data-action="event-task-complete"/);
  await dom.click({action:'event-task-detail',taskId:task.id});
  assert.match(dom.app.innerHTML,/<h1>考科目一<\/h1>/);
});

test('stale completion controls cannot open confirmation or send a fact for a waiting task',async()=>{
  const task=waitingTask(userTask('exam_one','考科目一'),'enroll');
  const {dom,calls}=await fixture({extraTasks:[task,userTask('enroll','报名驾校')]});
  const sheet=document.querySelector('#sheet');
  await dom.click({action:'event-task-complete',taskId:task.id});
  const confirmation=sheet.innerHTML;
  await sheet.dispatch('click',{target:{closest:()=>({dataset:{action:'event-task-complete-confirm',taskId:task.id}})}});
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.doesNotMatch(confirmation,/确认完成/);
  assert.equal(calls.some(call=>call.path==='/events'),false);
});

test('a prerequisite-triggered task can be completed when the server marks it running',async()=>{
  const task=waitingTask(userTask('exam_one','考科目一'),'enroll');
  const {dom}=await fixture({extraTasks:[{...task,trigger:{...task.trigger,state:'running',label:'前置任务完成后执行'}},
    {...userTask('enroll','报名驾校'),status:'done'}]});
  const row=dom.app.innerHTML.split('id="event-task-exam_one"')[1].split('</article>')[0];
  assert.match(row,/data-action="event-task-complete"/);
  await dom.click({action:'event-task-complete',taskId:task.id});
  assert.match(document.querySelector('#sheet').innerHTML,/确认完成/);
});

test('follow-up lists active one-off and recurring Agent schedules and user reminders keep their completion action',async()=>{
  const schedule={goalId:'goal_detail',status:'open',revision:1,scheduledAt:'2099-01-02T11:00:00Z',
    reminderPlan:{state:'scheduled',source:'user',repeat:'weekly',weekday:5,timezone:'Asia/Shanghai',explanation:'周五晚提醒'}};
  const trigger={version:1,kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[]};
  const research={...trigger,actor:'agent',capability:'research',notifyBefore:false};
  const {dom}=await fixture({extraTasks:[
    {...schedule,id:'user_reminder',content:'预约周末活动',reminderPlan:{...schedule.reminderPlan,source:'agent'},trigger:{...trigger,actor:'user',capability:'reminder',notifyBefore:true}},
    {...schedule,id:'agent_scheduled',content:'核查周末活动地点',trigger:research},
    {...schedule,id:'agent_once',content:'一次性核查活动地点',trigger:research,
      reminderPlan:{...schedule.reminderPlan,repeat:'once',weekday:undefined}},
    {...schedule,id:'agent_inactive',content:'停止核查活动地点',trigger:{...research,state:'settled'}}
  ]});
  const row=dom.app.innerHTML.split('id="event-task-user_reminder"')[1].split('</article>')[0];
  assert.match(row,/<p>(?:\d{4}年)?\d{1,2}月\d{1,2}日[^<]*19:00/);
  assert.match(row,/data-action="event-task-complete"[^>]*>完成<\/button>/);
  await dom.click({action:'event-task-detail',taskId:'user_reminder'});
  assert.match(dom.app.innerHTML,/Agent 安排[^<]*每周五/);
  assert.doesNotMatch(dom.app.innerHTML,/task-schedule-tag/);
  assert.doesNotMatch(row,/task-schedule-tag/);
  await dom.click({action:'event-task-back'});
  await dom.click({action:'event-automatic-tasks'});
  assert.match(dom.app.innerHTML,/下次执行 · [^<]*19:00/);
  assert.deepEqual([...dom.app.innerHTML.matchAll(/id="event-task-([^"]+)"/g)].map(match=>match[1]),['agent_scheduled','agent_once']);
  assert.doesNotMatch(dom.app.innerHTML,/event-task-complete/);
  await dom.click({action:'event-task-detail',taskId:'agent_scheduled'});
  assert.match(dom.app.innerHTML,/class="task-schedule-tag">定时任务<\/span>/);
  assert.match(dom.app.innerHTML,/执行安排[^<]*每周五/);
});
test('untimed life tasks are not scheduled tasks and no execution evidence is not completion',async()=>{
  const {dom}=await fixture({records:false});
  const row=dom.app.innerHTML.split('id="event-task-outing_task"')[1].split('</article>')[0];
  assert.match(row,/<p>待安排<\/p>/);assert.doesNotMatch(row,/定时任务/);
  const dated=dom.app.innerHTML.split('id="event-task-dated_task"')[1].split('</article>')[0];
  assert.doesNotMatch(dated,/定时任务/);
  await dom.click({action:'event-task-detail',taskId:'outing_task'});
  assert.match(dom.app.innerHTML,/<h2>执行记录<\/h2>/);assert.match(dom.app.innerHTML,/暂无可核实的执行记录/);
  assert.doesNotMatch(dom.app.innerHTML,/已完成徒步|周末徒步方案/);
});
test('recommendation notifications open the exact task detail and retain its source and feedback',async()=>{
  const {dom,goal}=await fixture();const opened=[];
  window.AlongAgentBridge.notification=async(name,value)=>{if(name==='eventTaskOpened')opened.push(value);return {};};
  document.getElementById=id=>dom.app.innerHTML.includes('id="'+id+'"')?{focus(){},scrollIntoView(){}}:null;
  await dom.fireWindow('along-notification-open',{detail:{userId:'detail_user',goalId:goal.id,taskId:'research_task',eventId:'bound',kind:'recommendation_ready'}});
  assert.match(dom.app.innerHTML,/已完成 2 次执行/);assert.match(dom.app.innerHTML,/周末徒步方案/);
  assert.match(dom.app.innerHTML,/event-task-back/);assert.doesNotMatch(dom.app.innerHTML,/agent-composer/);
  assert.equal(opened[0].taskId,'research_task');
  await dom.click({action:'event-recommendation-feedback',eventId:'bound'});
  assert.match(dom.app.innerHTML,/agent-composer/);assert.match(dom.app.innerHTML,/我的草稿/);
  assert.doesNotMatch(dom.app.innerHTML,/后台结果/);
});

test('independent: mismatched recommendation route cannot navigate to another goal before being rejected',async()=>{
 const goal=id=>({id,domain:'custom',status:'active',revision:1,title:'目标'+id,metric:null,context:[],tasks:[{id:'a_'+id,goalId:id,status:'open',content:'研究甲',revision:1},{id:'b_'+id,goalId:id,status:'open',content:'研究乙',revision:1}]});
 const one=goal('one'),two=goal('two');const m={eventId:'rec_result',role:'assistant',text:'后台方案',goalId:'two',taskId:'a_two',audience:'background',recommendation:recommendation(),notificationEventId:'rec_result'};
 const cache={version:1,recommendationsVersion:1,conversationVersion:1,executionVersion:1,userId:'ui_independent',cursor:1,activeGoalId:'one',conversationId:null,goals:{one,two},messages:{rec_result:m},drafts:{}};
 const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-local-test',token:'b'.repeat(64)};
 const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),  'along.event-connection.v1':JSON.stringify({userId:'ui_independent',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),  'along.event-workspace.v1:ui_independent':JSON.stringify(cache)}});
 const receipts=[];window.AlongAgentBridge={request:async r=>r.path==='/connection/status'?{along:true,ready:true,eventProtocol:1,userId:'ui_independent'}:r.path==='/sync'?{items:[]}:{acked:0},notification:async(n,v)=>{if(n==='eventTaskOpened')receipts.push(v);return {};}};
 await import('../web/app.mjs?independent-route');await new Promise(r=>setTimeout(r,30));
 assert.match(dom.app.innerHTML,/<h1>目标one<\/h1>/);
 await dom.fireWindow('along-notification-open',{detail:{userId:'ui_independent',goalId:'two',taskId:'b_two',eventId:'rec_result',kind:'recommendation_ready'}});
 assert.equal(receipts.length,0);assert.match(dom.app.innerHTML,/<h1>目标one<\/h1>/);
});


test('unfinished Agent one-offs show activation in follow-up, completed calculations open from history',async()=>{
 const {dom}=await fixture({typed:true});
 assert.doesNotMatch(dom.app.innerHTML,/计算结果：1990 CNY/);
 assert.doesNotMatch(dom.app.innerHTML,/event-task-(event_task|waiting_task|immediate_task)/);
 await dom.click({action:'event-automatic-tasks'});
 for(const [id,label] of [['event_task','数据源连接并可读取后执行'],['waiting_task','请补充每月可存金额'],['immediate_task','立即执行']]){
  const row=dom.app.innerHTML.split('id="event-task-'+id+'"')[1]?.split('</article>')[0];assert.ok(row?.includes(label),id);assert.equal(row.split(label).length-1,1,'等待条件不与执行时间摘要重复');assert.doesNotMatch(row,/待安排|定时任务|event-task-complete/);
 }

 await dom.click({action:'event-task-history'});
 assert.match(dom.app.innerHTML,/<p>计算结果：1990 CNY<\/p>/);
 await dom.click({action:'event-task-detail',taskId:'calc_task'});
 assert.match(dom.app.innerHTML,/已完成 1 次执行/);assert.match(dom.app.innerHTML,/计算结果：1990 CNY/);assert.doesNotMatch(dom.app.innerHTML,/周末徒步方案|连接数据源|agent-composer/);
 await dom.click({action:'event-task-back'});
 assert.match(dom.app.innerHTML,/data-action="event-task-history" aria-current="page">已结束<\/button>/);
 assert.doesNotMatch(dom.app.innerHTML,/event-task-history-back/);
});

test('completed Agent research opens from history and stays out of pending and follow-up',async()=>{
  const taskId='driving_research';
  const {dom}=await fixture({extraTasks:[{
    id:taskId,goalId:'goal_detail',status:'done',content:'调研学车流程与费用',revision:2,
    trigger:{version:1,kind:'immediate',actor:'agent',capability:'research',state:'settled',label:'立即执行',conditions:[],notifyBefore:false},
    execution:{version:1,count:1,records:[{id:'driving_research_exec',kind:'research',outcome:'researched',
      executedAt:'2026-11-29T17:00:00Z',summary:'已生成研究方案'}]},
  }]});
  assert.match(dom.app.innerHTML,/data-action="event-task-complete" data-task-id="outing_task"/);
  assert.doesNotMatch(dom.app.innerHTML,/data-task-id="driving_research"|已生成研究方案/);
  await dom.click({action:'event-automatic-tasks'});
  assert.doesNotMatch(dom.app.innerHTML,/data-task-id="driving_research"|已生成研究方案/);
  await dom.click({action:'event-task-history'});
  assert.match(dom.app.innerHTML,/<p>已生成研究方案<\/p>/);
  assert.match(dom.app.innerHTML,/data-action="event-task-detail" data-task-id="driving_research"/);
  await dom.click({action:'event-task-detail',taskId});
  assert.match(dom.app.innerHTML,/<h1>调研学车流程与费用<\/h1>/);
  assert.match(dom.app.innerHTML,/<strong>已生成研究方案<\/strong>/);
});

test('task pages recover completed Agent history after upgrade and apply follow-up filters to paged tasks',async()=>{
  const trigger={version:1,kind:'time',actor:'agent',capability:'research',state:'scheduled',label:'按计划查资料',conditions:[],notifyBefore:false};
  const task={goalId:'goal_detail',status:'open',content:'定期查资料',currentRevision:1,scheduledAt:'2099-01-02T11:00:00Z',
    reminderPlan:{state:'scheduled',source:'agent',repeat:'daily',timezone:'Asia/Shanghai',explanation:'按时更新'},trigger};
  const oldUserTask={id:'old_user',goalId:task.goalId,status:'done',content:'旧版已查看的事项',revision:1};
  const oldAgentTask={id:'old_agent',goalId:task.goalId,status:'done',content:'较早的一次性研究',currentRevision:2,
    trigger:{...trigger,kind:'immediate',state:'settled'}};
  const previouslyDone={...oldAgentTask,id:'reopened_agent',content:'已完成的旧研究'};
  const reopened={...task,id:previouslyDone.id,currentRevision:3};
  const staleAgentTask={...task,id:oldAgentTask.id,content:'研究的旧排程',revision:1};
  const {dom,calls}=await fixture({history:{goalId:task.goalId,tasks:[oldUserTask],cursor:'old-cursor',exhausted:true},
    automaticPage:{goalId:task.goalId,cursor:'legacy-filtered',exhausted:true,tasks:[staleAgentTask,{...previouslyDone,revision:2}]},
    pages:page=>page.actor?{items:[{...task,id:'paged_recurring'},
      {...task,id:'paged_once',reminderPlan:{...task.reminderPlan,repeat:'once'}},oldAgentTask,reopened]}
      :{items:[oldAgentTask,previouslyDone,{...oldUserTask,currentRevision:1}]}});
  await dom.click({action:'event-task-history'});
  await new Promise(resolve=>setTimeout(resolve,30));
  const historyRequest=calls.find(call=>call.body?.tasks_page?.history)?.body.tasks_page;
  assert.ok(historyRequest);
  assert.equal(historyRequest.cursor,undefined);
  assert.match(dom.app.innerHTML,/event-task-old_user/);
  assert.match(dom.app.innerHTML,/event-task-old_agent/);
  assert.match(dom.app.innerHTML,/event-task-reopened_agent/);
  await dom.click({action:'event-task-detail',taskId:'old_agent'});
  assert.match(dom.app.innerHTML,/<h1>较早的一次性研究<\/h1>/);
  await dom.click({action:'event-task-back'});
  await dom.click({action:'event-automatic-tasks'});
  await new Promise(resolve=>setTimeout(resolve,30));
  const followUp=calls.find(call=>call.body?.tasks_page?.actor)?.body.tasks_page;
  assert.equal(followUp.status,'open');assert.equal(followUp.cursor,undefined);
  assert.deepEqual([...dom.app.innerHTML.matchAll(/id="event-task-([^"]+)"/g)].map(match=>match[1]),['reopened_agent','paged_recurring','paged_once']);
  await dom.click({action:'event-task-history'});
  assert.doesNotMatch(dom.app.innerHTML,/event-task-reopened_agent/);
});


test('a bedtime card waits for data and has no manual completion in list or detail',async()=>{
  const taskId='bedtime';
  const {dom}=await fixture({extraTasks:[{
    id:taskId,goalId:'goal_detail',status:'open',content:'23:00 前入睡',revision:1,
    occurrence:{id:'current_night',taskId,revision:1,timezone:'Asia/Shanghai',result:'pending',
      sleep:{before:'23:00',endAt:'2099-01-02T10:00:00Z'},
      arrangement:{title:'23:00 前入睡',detail:'根据当夜睡眠摘要判定。',prepare_at:'2020-01-01T10:00:00Z',
        action_at:'2020-01-01T10:00:00Z',scheduled_at:'2020-01-01T15:00:00Z'}},
  }]});
  const row=dom.app.innerHTML.split('id="event-task-current_night"')[1].split('</article>')[0];
  assert.match(row,/待自动更新/);
  assert.doesNotMatch(row,/event-task-complete|event-occurrence-action/);
  await dom.click({action:'event-task-detail',taskId,occurrenceId:'current_night'});
  assert.match(dom.app.innerHTML,/根据当夜睡眠摘要判定/);
  assert.doesNotMatch(dom.app.innerHTML,/event-task-complete|event-occurrence-action/);
});

test('a health measurement task shows its recorded observation without manual actions',async()=>{
  const taskId='weight_task';
  const {dom}=await fixture({extraTasks:[{
    id:taskId,goalId:'goal_detail',status:'open',content:'记录体重',revision:1,
    occurrence:{id:'weight_day',taskId,revision:2,timezone:'Asia/Shanghai',result:'completed',
      health:{observation:'69.5 公斤',endAt:'2099-01-02T10:00:00Z'},
      arrangement:{title:'记录体重',detail:'按本期内的 Apple 健康记录判定。',prepare_at:'2020-01-01T10:00:00Z',
        action_at:'2020-01-01T10:00:00Z',scheduled_at:'2020-01-01T10:00:00Z'}},
  }]});
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-weight_day"/);
  await dom.click({action:'event-task-history'});
  const row=dom.app.innerHTML.split('id="event-task-weight_day"')[1].split('</article>')[0];
  assert.match(row,/69.5 公斤/);
  assert.match(row,/已完成/);
  assert.doesNotMatch(row,/event-task-complete|event-occurrence-action/);
  await dom.click({action:'event-task-detail',taskId,occurrenceId:'weight_day'});
  assert.match(dom.app.innerHTML,/Apple 健康记录判定/);
  assert.doesNotMatch(dom.app.innerHTML,/event-task-complete|event-occurrence-action/);
});

test('dynamic task headings summarize the action and keep the complete requirements in detail',async()=>{
  const booking='预约周二瑜伽，开放预约时选晚间场次，若已约满则加入候补。';
  const steps='根据当天 Apple 健康同步的累计步数判断今天是否达标，并在数据齐全后更新结果';
  const arrangement={title:steps,detail:'按当天累计步数核对。',prepare_at:'2020-01-01T00:00:00Z',
    action_at:'2020-01-01T01:00:00Z',scheduled_at:'2020-01-01T01:00:00Z',action_until:'2099-01-01T00:00:00Z'};
  const task=(id,content)=>({id,content,goalId:'goal_detail',status:'open',revision:1});
  const {dom}=await fixture({extraTasks:[task('booking',booking),{...task('walking',steps),
    occurrence:{id:'walk_today',taskId:'walking',revision:1,timezone:'Asia/Shanghai',result:'pending',
      steps:{value:6240,target:8000,endAt:'2099-01-01T00:00:00Z'},arrangement}}]});
  assert.ok(dom.app.innerHTML.includes('<strong>预约周二瑜伽</strong>'));
  assert.ok(dom.app.innerHTML.includes('<strong>走满 8,000 步</strong>'));
  assert.ok(dom.app.innerHTML.includes('已有 6,240 步，目标 8,000 步'));
  assert.match(dom.app.innerHTML,/<p>2020年1月1日[^<]*09:00/);
  assert.match(dom.app.innerHTML,/动作截止 · /);
  assert.ok(!dom.app.innerHTML.includes(booking));
  await dom.click({action:'event-task-detail',taskId:'booking'});
  assert.ok(dom.app.innerHTML.includes('<h1>预约周二瑜伽</h1>'));
  assert.ok(dom.app.innerHTML.includes(booking));
  await dom.click({action:'event-task-back'});
  await dom.click({action:'event-task-detail',taskId:'walking',occurrenceId:'walk_today'});
  assert.ok(dom.app.innerHTML.includes(steps));
  assert.ok(dom.app.innerHTML.includes(arrangement.detail));
  assert.match(dom.app.innerHTML,/<p>安排时间 · 2020年1月1日[^<]*09:00/);
});


test('authored action titles survive history and automatic lists, and ambiguous legacy requirements stay intact',async()=>{
  const task=(id,content,status='open')=>({id,content,goalId:'goal_detail',status,revision:1});
  const conditional='如果下雨，不去徒步；等天气好转再改期';
  const {dom}=await fixture({extraTasks:[task('conditional',conditional),
    task('booked','预约周二瑜伽\n晚间满员时加入候补。','done'),
    {...task('budget','核对本月餐费\n按本月流水逐笔核对，排除退款。'),scheduledAt:'2099-01-02T11:00:00Z',
      reminderPlan:{state:'scheduled',source:'agent',repeat:'daily',timezone:'Asia/Shanghai',explanation:'定时核对'},trigger:{
      version:1,kind:'time',actor:'agent',capability:'calculation',state:'scheduled',label:'按时执行',conditions:[],notifyBefore:false}}]});
  assert.ok(dom.app.innerHTML.includes('<strong>'+conditional+'</strong>'));
  await dom.click({action:'event-task-history'});
  assert.ok(dom.app.innerHTML.includes('<strong>预约周二瑜伽</strong>'));
  assert.match(dom.app.innerHTML,/<p>执行时间 · 待安排<\/p>/);
  assert.ok(!dom.app.innerHTML.includes('晚间满员时'));
  await dom.click({action:'event-task-detail',taskId:'booked'});
  assert.ok(dom.app.innerHTML.includes('<p>晚间满员时加入候补。</p>'));
  await dom.click({action:'event-task-back'});
  await dom.click({action:'event-task-pending'});
  await dom.click({action:'event-automatic-tasks'});
  assert.ok(dom.app.innerHTML.includes('<strong>核对本月餐费</strong>'));
  assert.ok(!dom.app.innerHTML.includes('排除退款'));
  await dom.click({action:'event-task-detail',taskId:'budget'});
  assert.ok(dom.app.innerHTML.includes('<p>按本月流水逐笔核对，排除退款。</p>'));
});

test('legacy headings separate a materials list or annotated route from the action',async()=>{
  const trip='周末去湖边骑行（候选：东岸和北岸；备选：室内场馆）；出发前查询天气与场馆开放时间。';
  const course='准备摄影入门课（约 45 分钟）：带上相机并检查电池，练习后整理照片。';
  const constraint='提交培训报名（仅限：已经完成入门课程的成员）；请带上培训资料。';
  const tasks=[trip,course,constraint].map((content,i)=>({id:'legacy_'+i,goalId:'goal_detail',content,status:'open',revision:1}));
  const {dom}=await fixture({extraTasks:tasks});
  for(const [i,title] of ['周末去湖边骑行','准备摄影入门课',constraint].entries()){
    assert.ok(dom.app.innerHTML.includes('<strong>'+title+'</strong>'));
    await dom.click({action:'event-task-detail',taskId:'legacy_'+i});
    assert.ok(dom.app.innerHTML.includes(tasks[i].content));
    await dom.click({action:'event-task-back'});
  }
});


test('a prerequisite or second required action remains visible on a legacy card',async()=>{
  const examples=['发出客户账单（前提：对方已签收）；未收到确认时保留草稿。',
    '整理活动报名材料；并在今日下班前将报名表交给人事负责人。'];
  const {dom}=await fixture({extraTasks:examples.map((content,i)=>({id:'condition_'+i,goalId:'goal_detail',content,status:'open',revision:1}))});
  for(const text of examples) assert.ok(dom.app.innerHTML.includes('<strong>'+text+'</strong>'));
});
