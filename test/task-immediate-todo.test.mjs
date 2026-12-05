// 一次性人工待办的首页可见性（ATS-156）。
// Agent 把提醒存在次日 14:00、把准备时间存在次日 18:00，首页曾按准备时间过滤，
// 用户在提醒到点时找不到任务。这组用例固定「同步到客户端就出现，准备时间只约束操作窗口」，
// 同时钉住周期安排和由数据判定的任务仍按原准备时间展示，
// 以及提前展示的卡片上绑定的建议保持只读。
import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';
import {historicalTask,occurrenceActions} from '../web/event-workspace.mjs';

const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-local-test',token:'b'.repeat(64)};
const USER='u_app_b';
const GOAL='g_todo_immediate';
const ZONE='Asia/Shanghai';
const settle=()=>new Promise(resolve=>setTimeout(resolve,30));

// 事发形态：提醒在北京时间 14:00，准备时间在同一天的 18:00。
// 原故障里的 14:00 来自任务外层的 scheduled_at，这次安排的 remind_at 是空的；
// 原生提醒排程按外层 scheduled_at 下发（见 event-workspace.mjs 的提醒清单）。
// 时间按真实时钟推算，提醒至少还有 3 小时才到，任何时候跑都成立。
const HOUR=3600_000,DAY=24*HOUR;
const beijingMidnight=Math.floor((Date.now()+8*HOUR)/DAY)*DAY;
let remind=beijingMidnight+14*HOUR-8*HOUR;
if (remind<Date.now()+3*HOUR) remind+=DAY;
const prepare=remind+4*HOUR;
const REMIND=new Date(remind).toISOString();
const PREPARE=new Date(prepare).toISOString();
const NOW=new Date().toISOString();
const AFTER_PREPARE=new Date(prepare+30*60_000).toISOString();

// 卡片上的时间走 Intl 的 zh-CN 格式，这里用同一套参数算出预期文案。
function stamp(value) {
  const date=new Date(value);
  const year=new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:ZONE}).format(date);
  const sameYear=year===new Intl.DateTimeFormat('en-US',{year:'numeric',timeZone:ZONE}).format(new Date());
  return new Intl.DateTimeFormat('zh-CN',{...(sameYear?{}:{year:'numeric'}),month:'long',day:'numeric',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:ZONE}).format(date);
}

const arrangement=(over={})=>({title:'准备周一的体检材料',detail:'带上上次的体检单',
  prepare_at:PREPARE,action_at:PREPARE,scheduled_at:PREPARE,
  action_until:new Date(prepare+HOUR).toISOString(),confirm_until:new Date(prepare+2*HOUR).toISOString(),...over});

// 一次性人工待办：提醒在 14:00，准备时间在 18:00。
const oneOffTodo=()=>({id:'t_todo_once',goalId:GOAL,status:'open',content:'准备周一的体检材料',currentRevision:1,scheduledAt:REMIND,
  trigger:{version:1,actor:'user',capability:'reminder',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true},
  reminderPlan:{state:'scheduled',source:'user',explanation:'按你要求的时间提醒',repeat:'once',timezone:ZONE},
  occurrence:{id:'occ_once',taskId:'t_todo_once',revision:1,timezone:ZONE,result:'pending',arrangement:arrangement()}});

// 人工周期安排：准备时间未到仍然不展示，这一期沿用原有规则。
const recurringTodo=()=>({id:'t_daily',goalId:GOAL,status:'open',content:'晨间拉伸',currentRevision:1,scheduledAt:REMIND,
  trigger:{version:1,actor:'user',capability:'reminder',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true},
  reminderPlan:{state:'scheduled',source:'user',explanation:'每天提醒我拉伸',repeat:'daily',timezone:ZONE},
  occurrence:{id:'occ_daily',taskId:'t_daily',revision:1,timezone:ZONE,result:'pending',weekly:true,reminderRepeat:'daily',
    rolloverAt:new Date(prepare+DAY).toISOString(),
    arrangement:arrangement({title:'晨间拉伸',detail:'晨间拉伸十分钟',remind_at:REMIND})}});

// 由数据判定的任务：统计窗口里的卡仍从准备时间起展示。
const stepsTodo=()=>({id:'t_steps',goalId:GOAL,status:'open',content:'走满 8000 步',currentRevision:1,
  trigger:{version:1,actor:'user',capability:'reminder',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true},
  occurrence:{id:'occ_steps',taskId:'t_steps',revision:1,timezone:ZONE,result:'pending',
    steps:{target:8000,value:1200,endAt:new Date(prepare+5*HOUR).toISOString()},
    arrangement:arrangement({title:'走满 8000 步',detail:'按当天累计步数核对'})}});

// Agent 自己执行的单次任务进入「跟进中」。
const agentTodo=()=>({id:'t_agent',goalId:GOAL,status:'open',content:'整理本周选课方案',currentRevision:1,scheduledAt:REMIND,
  trigger:{version:1,actor:'agent',capability:'research',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true},
  reminderPlan:{state:'scheduled',source:'agent',explanation:'按计划时间整理',repeat:'once',timezone:ZONE}});

// 这次安排上仍有效的路线建议：卡片提前展示时，它必须保持只读。
const routeSuggestion=()=>({id:'s_route',version:1,sourceTaskId:'t_todo_once',occurrenceId:'occ_once',
  expiresAt:new Date(prepare+2*HOUR).toISOString(),
  title:'路线建议',detail:'湖边 B 线风景更好',scheduledAt:new Date(prepare+HOUR).toISOString(),timezone:ZONE,
  options:[{id:'opt_b',title:'湖边 B 线',reason:'风景更好'}]});

const snapshot=(tasks,suggestions)=>({occurrenceContract:1,goal:{id:GOAL,domain:'custom',status:'active',currentRevision:1},
  revision:{goalId:GOAL,revision:1,status:'active',title:'安排好日常'},tasks,...(suggestions?{suggestions}:{})});

async function pageFixture({now=NOW,tasks=[oneOffTodo()],suggestions,storage,offline=false}={}) {
  const dom=installDomStub({storage:storage??{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  const notifications=[];
  const events=[];
  const syncItems=[{seq:1,userId:USER,goalId:GOAL,kind:'goal_updated',payload:{snapshot:snapshot(tasks,suggestions)}}];
  window.AlongAgentBridge={
    request:async input=>{
      if(offline) throw Error('offline');
      if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:USER};
      if(input.path==='/events'){events.push(input.body);return {status:'accepted',event_id:input.body.event_id};}
      if(input.path==='/sync')return {items:syncItems.filter(item=>item.seq>(input.body.after_seq??0)),clock:{serverTime:now,nextBoundary:null},
        notificationPlan:{complete:true,userId:USER,tasks:tasks.filter(t=>t.status==='open')}};
      if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
      throw Error(`Unexpected endpoint: ${input.path}`);
    },
    notification:(_kind,value)=>{notifications.push(value);},
  };
  await import('../web/app.mjs?immediate-todo='+pageFixture.instance++);await settle();
  return {dom,notifications,events};
}
pageFixture.instance=0;

const card=(html,id)=>html.split(`id="event-task-${id}"`)[1]?.split('</article>')[0]??'';
const suggestionEvents=events=>events.filter(event=>String(event.kind).startsWith('suggestion.'));

test('a one-off manual todo appears as soon as it syncs, before its prepare time',async()=>{
  const {dom,notifications}=await pageFixture();
  const html=dom.app.innerHTML;
  // 卡片已经出现在「待完成」里，不再等准备时间。
  assert.match(html,/id="event-task-occ_once"/);
  assert.match(html,/准备周一的体检材料/);
  // 准备时间仍是 18:00，展示的时间没有提前；提醒时间没有被搬到卡片上。
  assert.match(card(html,'occ_once'),new RegExp(stamp(PREPARE).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
  assert.doesNotMatch(card(html,'occ_once'),new RegExp(stamp(REMIND).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
  // 准备时间前不开放完成／忽略，卡片仍可打开详情。
  assert.doesNotMatch(card(html,'occ_once'),/event-occurrence-action/);
  assert.match(card(html,'occ_once'),/event-task-detail/);
  // 提醒时间保持原值：14:00 的排程原样下发给原生侧。
  const reminder=notifications.flatMap(value=>value.reminders??[]).find(item=>item.taskId==='t_todo_once');
  assert.ok(reminder,'这一次安排仍然排了提醒');
  assert.equal(reminder.scheduledAt,REMIND);
  assert.equal(reminder.occurrenceId,'occ_once');
});

test('a recurring task stays hidden until its prepare time arrives',async()=>{
  const {dom}=await pageFixture({tasks:[recurringTodo()]});
  const html=dom.app.innerHTML;
  assert.doesNotMatch(html,/id="event-task-occ_daily"/);
  assert.doesNotMatch(html,/晨间拉伸/);
});

test('a data-evaluated task stays hidden until its prepare time arrives',async()=>{
  const {dom}=await pageFixture({tasks:[stepsTodo()]});
  const html=dom.app.innerHTML;
  assert.doesNotMatch(html,/id="event-task-occ_steps"/);
  assert.doesNotMatch(html,/走满 8000 步/);
});

test('the recurring and data-evaluated tasks show up once their prepare time arrives',async()=>{
  const {dom}=await pageFixture({tasks:[recurringTodo(),stepsTodo(),oneOffTodo()],now:AFTER_PREPARE});
  const html=dom.app.innerHTML;
  assert.match(html,/id="event-task-occ_once"/);
  assert.match(html,/id="event-task-occ_daily"/);
  assert.match(html,/id="event-task-occ_steps"/);
});

test('the completion actions open at the prepare time, not before',async()=>{
  const before=await pageFixture({tasks:[oneOffTodo()],now:NOW});
  assert.doesNotMatch(card(before.dom.app.innerHTML,'occ_once'),/data-choice="completed"/);
  assert.doesNotMatch(card(before.dom.app.innerHTML,'occ_once'),/data-choice="ignored"/);
  const after=await pageFixture({tasks:[oneOffTodo()],now:AFTER_PREPARE});
  const html=after.dom.app.innerHTML;
  assert.match(card(html,'occ_once'),/data-choice="completed"/);
  assert.match(card(html,'occ_once'),/data-choice="ignored"/);
});

test('an active one-off Agent task is visible in follow-up only',async()=>{
  const {dom}=await pageFixture({tasks:[agentTodo()]});
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-t_agent"/);
  await dom.click({action:'event-automatic-tasks'});
  assert.match(dom.app.innerHTML,/id="event-task-t_agent"/);
});

test('a repeated sync keeps exactly one card for the same occurrence',async()=>{
  const {dom}=await pageFixture({tasks:[oneOffTodo()]});
  await dom.tick(3000);await settle();
  const html=dom.app.innerHTML;
  assert.equal(html.split('id="event-task-occ_once"').length-1,1);
});

test('a route suggestion on an early-shown card stays read-only until the prepare time',async()=>{
  const {dom,events}=await pageFixture({suggestions:[routeSuggestion()]});
  const html=dom.app.innerHTML;
  // 建议本身仍然可见（只读入口），但没有接受／忽略的操作。
  assert.match(html,/路线建议/);
  assert.match(html,/湖边 B 线/);
  assert.doesNotMatch(html,/data-action="event-suggestion"/);
  // 直接提交也会被客户端挡下：准备时间前不产生 suggestion.accepted。
  await dom.click({action:'event-suggestion',id:'s_route',version:'1',choice:'accepted',option:'opt_b'});
  await settle();
  assert.deepEqual(suggestionEvents(events),[],'准备时间前不能提交这次建议');
  assert.match(document.querySelector('#toast').textContent,/操作时间/);
});

test('the same suggestion cannot be submitted from the task detail opened from that card',async()=>{
  const {dom,events}=await pageFixture({suggestions:[routeSuggestion()]});
  await dom.click({action:'event-task-detail',taskId:'t_todo_once',occurrenceId:'occ_once'});
  await settle();
  const html=dom.app.innerHTML;
  assert.match(html,/路线建议/);
  assert.doesNotMatch(html,/data-action="event-suggestion"/);
  await dom.click({action:'event-suggestion',id:'s_route',version:'1',choice:'accepted',option:'opt_b'});
  await settle();
  assert.deepEqual(suggestionEvents(events),[],'详情页同样不能提前提交这次建议');
});

test('the suggestion becomes actionable at the prepare time',async()=>{
  const {dom,events}=await pageFixture({suggestions:[routeSuggestion()],now:AFTER_PREPARE});
  const html=dom.app.innerHTML;
  assert.match(html,/data-action="event-suggestion"/);
  await dom.click({action:'event-suggestion',id:'s_route',version:'1',choice:'accepted',option:'opt_b'});
  await settle();
  const submitted=suggestionEvents(events);
  assert.equal(submitted.length,1,'准备时间后这条建议仍可接受');
  assert.equal(submitted[0].kind,'suggestion.accepted');
  assert.equal(submitted[0].payload.suggestion_id,'s_route');
});

test('deadline-only expiry moves an unconfirmed local projection to read-only history and retires its reminder',async()=>{
  const task=oneOffTodo();
  const a=task.occurrence.arrangement;
  a.action_until=new Date(prepare+HOUR).toISOString();
  delete a.confirm_until;
  const {dom,notifications,events}=await pageFixture({tasks:[task],now:a.action_until});
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_once"/);
  assert.ok(notifications.some(row=>Array.isArray(row.activeTasks)));
  assert.deepEqual(notifications.at(-1).activeTasks,[]);
  assert.deepEqual(notifications.at(-1).reminders,[]);
  await dom.click({action:'event-task-history'});
  assert.match(card(dom.app.innerHTML,'occ_once'),/未确认/);
  assert.doesNotMatch(card(dom.app.innerHTML,'occ_once'),/event-occurrence-action/);
  await dom.click({action:'event-occurrence-action',taskId:task.id,occurrenceId:'occ_once',revision:'1',choice:'completed'});
  await settle();
  assert.equal(events.length,0);
});

test('an explicit later confirmation window allows recording completion after the action deadline',async()=>{
  const task=oneOffTodo();
  const a=task.occurrence.arrangement;
  a.action_until=new Date(prepare+HOUR).toISOString();
  a.confirm_until=new Date(prepare+2*HOUR).toISOString();
  const {dom,events}=await pageFixture({tasks:[task],now:a.action_until});
  assert.match(card(dom.app.innerHTML,'occ_once'),/data-choice="completed"/);
  await dom.click({action:'event-occurrence-action',taskId:task.id,occurrenceId:'occ_once',revision:'1',choice:'completed'});
  await document.querySelector('#sheet').dispatch('click',{target:{closest:()=>({dataset:{action:'event-task-complete-confirm'}})}});
  await settle();
  assert.deepEqual(events.map(e=>[e.kind,e.payload.occurrence_id,e.payload.expected_revision]),[['task.completed','occ_once',1]]);
});

test('an elapsed reminder without an expiry leaves the manual todo available',async()=>{
  const task=oneOffTodo(),a=task.occurrence.arrangement;
  delete a.confirm_until;delete a.action_until;
  const {dom}=await pageFixture({tasks:[task],now:new Date(prepare+3*DAY).toISOString()});
  assert.match(card(dom.app.innerHTML,'occ_once'),/data-choice="completed"/);
});

test('a walk confirmed by health evidence immediately leaves pending and stays scoped to its occurrence after reopening',async()=>{
  const task=oneOffTodo();
  task.occurrence.result='completed';
  task.occurrence.completionSource='health';
  const {dom,notifications}=await pageFixture({tasks:[task],now:AFTER_PREPARE});
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_once"/);
  assert.deepEqual(notifications.at(-1).activeTasks,[]);
  await dom.click({action:'event-task-history'});
  assert.match(card(dom.app.innerHTML,'occ_once'),/健康数据已确认/);
  assert.doesNotMatch(card(dom.app.innerHTML,'occ_once'),/event-occurrence-action/);
  await dom.click({action:'event-task-detail',taskId:task.id,occurrenceId:task.occurrence.id});
  assert.match(dom.app.innerHTML,/健康数据已确认/);
  const reopened=await pageFixture({storage:Object.fromEntries(dom.store),offline:true});
  await reopened.dom.click({action:'event-task-history'});
  assert.match(card(reopened.dom.app.innerHTML,'occ_once'),/健康数据已确认/);
});

test('cancelling a recurring task preserves its real past outcome without creating future history',async()=>{
  const task=recurringTodo();
  task.status='cancelled';
  task.additionalOccurrences=[{...task.occurrence,id:'occ_past',result:'completed'}];
  const {dom}=await pageFixture({tasks:[task]});
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_daily"/);
  await dom.click({action:'event-task-history'});
  assert.match(card(dom.app.innerHTML,'occ_past'),/已完成/);
  assert.doesNotMatch(dom.app.innerHTML,/id="event-task-occ_daily"/);
});

test('condition readiness gates scheduled and historical manual occurrences at the actual card, detail, queue and reminder',async()=>{
  for (const result of ['pending','unconfirmed']) {
    for (const ready of [false,true]) {
      const task=recurringTodo();
      task.occurrence.result=result;
      Object.assign(task.trigger,{conditions:[{kind:'health_available',type:'workout'}],
        conditionsReady:ready,state:ready?'waiting':'scheduled'});
      const {dom,notifications,events}=await pageFixture({now:AFTER_PREPARE,tasks:[task]});
      if (result==='unconfirmed') await dom.click({action:'event-task-history'});
      const html=card(dom.app.innerHTML,task.occurrence.id);
      assert.ok(html,'current occurrence stays accessible');
      assert.equal(html.includes('data-choice="completed"'),ready);
      const reminders=notifications.flatMap(batch=>batch.reminders??[]);
      assert.equal(reminders.some(row=>row.taskId===task.id),ready&&result==='pending');
      await dom.click({action:'event-task-detail',taskId:task.id,occurrenceId:task.occurrence.id});
      assert.equal(dom.app.innerHTML.includes('data-choice="completed"'),ready);
      await dom.click({action:'event-occurrence-action',taskId:task.id,occurrenceId:task.occurrence.id,revision:'1',choice:'completed'});
      await document.querySelector('#sheet').dispatch('click',{target:{closest:()=>({dataset:{action:'event-task-complete-confirm'}})}});
      await settle();
      assert.equal(events.filter(event=>event.kind==='task.completed').length,ready?1:0);
    }
  }
});

test('scheduled plain tasks align condition readiness in the confirmation sheet, detail and native reminders',async()=>{
  for (const ready of [false,true]) {
    const task=oneOffTodo();delete task.occurrence;
    Object.assign(task.trigger,{conditions:[{kind:'task_completed',task_id:'parent'},{kind:'health_available',type:'workout'}],
      unmetTaskIds:[],conditionsReady:ready,state:ready?'waiting':'scheduled'});
    const {dom,notifications}=await pageFixture({tasks:[task]});
    assert.equal(card(dom.app.innerHTML,task.id).includes('data-action="event-task-complete"'),ready);
    assert.equal(notifications.flatMap(batch=>batch.reminders??[]).some(row=>row.taskId===task.id),ready);
    await dom.click({action:'event-task-detail',taskId:task.id});
    assert.equal(dom.app.innerHTML.includes('等待条件'),!ready);
    await dom.click({action:'event-task-back'});
    await dom.click({action:'event-task-complete',taskId:task.id});
    assert.equal(document.querySelector('#sheet').innerHTML.includes('event-task-complete-confirm'),ready);
  }
});

test('a reschedule proposal can be accepted or ignored before preparation, without completing the task',async()=>{
  for (const choice of ['accepted','ignored']) {
    const task=oneOffTodo();
    const proposal={id:'sug_move',kind:'reschedule',version:3,sourceTaskId:task.id,occurrenceId:task.occurrence.id,
      expiresAt:PREPARE,options:[{id:'move',title:'建议改到 周一 18:30',reason:'当前活动与另一个已安排的活动时间重叠。',conditions:[]}]};
    const {dom,events}=await pageFixture({tasks:[task],suggestions:[proposal]});
    const html=card(dom.app.innerHTML,task.occurrence.id);
    assert.match(html,/建议改到 周一 18:30/);
    assert.match(html,/data-action="event-suggestion"/);
    assert.doesNotMatch(html,/data-action="event-occurrence-action"/);
    await dom.click({action:'event-task-detail',taskId:task.id,occurrenceId:task.occurrence.id});
    assert.match(dom.app.innerHTML,/当前活动与另一个已安排的活动时间重叠/);
    await dom.click({action:'event-suggestion',id:proposal.id,version:'3',choice,...(choice==='accepted'?{option:'move'}:{})});
    await settle();
    assert.deepEqual(suggestionEvents(events).map(e=>[e.kind,e.goal_id,e.task_id,e.payload.suggestion_id,e.payload.suggestion_version,e.payload.option_id]),
      [['suggestion.'+choice,GOAL,task.id,proposal.id,3,choice==='accepted'?'move':undefined]]);
  }
});

test('an expired, closed or mismatched reschedule proposal cannot enqueue a decision',async()=>{
  for (const reason of ['expired','completed','foreign_task']) {
    const task=oneOffTodo(),s={...routeSuggestion(),kind:'reschedule'};
    if (reason==='expired') s.expiresAt=NOW;
    if (reason==='completed') task.occurrence.result='completed';
    if (reason==='foreign_task') s.sourceTaskId='unrelated';
    const {dom,events}=await pageFixture({tasks:[task],suggestions:[s]});
    await dom.click({action:'event-suggestion',id:s.id,version:'1',choice:'accepted',option:'opt_b'});
    await settle();
    assert.deepEqual(suggestionEvents(events),[]);
  }
});

function oldWeeklyReminder(taskId,day,time,zone=ZONE) {
  const at=day+'T'+time+':00+08:00',start=day+'T00:00:00+08:00';
  const next=new Date(Date.parse(start)+7*DAY).toISOString();
  return {...recurringTodo(),id:taskId,scheduledAt:at,
    reminderPlan:{state:'scheduled',source:'user',explanation:'按每周计划提醒',repeat:'weekly',weekday:new Date(day+'T00:00:00Z').getUTCDay()||7,timezone:zone},
    occurrence:{id:'occ_'+taskId,taskId,revision:1,result:'pending',timezone:zone,weekly:true,reminderRepeat:'weekly',rolloverAt:next,
      arrangement:{title:taskId,detail:'测试日期明确的活动',prepare_at:start,action_at:start,scheduled_at:at,remind_at:at,confirm_until:next}}};
}

test('expired generated weekly and legacy timed slots move to history without touching upcoming slots or reminders',async()=>{
  const now='2026-12-04T17:52:00+08:00';
  const original=Date.now;
  Date.now=()=>Date.parse(now);
  try {
    const legacy={...oneOffTodo(),id:'old_once',scheduledAt:'2026-12-02T01:00:00+08:00'};
    delete legacy.occurrence;delete legacy.reminderPlan.timezone;
    const booking=oldWeeklyReminder('booking','2026-12-03','10:00');
    const next=oldWeeklyReminder('next','2026-12-10','10:00').occurrence;
    next.taskId=booking.id;
    booking.additionalOccurrences=[next];
    const yoga=oldWeeklyReminder('class','2026-12-04','18:00');
    const evening={...oneOffTodo(),id:'today_once',scheduledAt:'2026-12-04T23:30:00+08:00'};
    delete evening.occurrence;
    const {dom,notifications,events}=await pageFixture({tasks:[legacy,booking,yoga,evening],now});
    const checkHome=page=>{
      for (const id of ['old_once','occ_booking','occ_next']) assert.equal(card(page.app.innerHTML,id),'',id);
      for (const id of ['occ_class','today_once']) assert.ok(card(page.app.innerHTML,id),id);
    };
    checkHome(dom);
    const plan=notifications.at(-1);
    assert.ok(plan.reminders.some(r=>r.taskId===booking.id&&r.occurrenceId===next.id));
    assert.ok(plan.activeTasks.some(r=>r.occurrenceId===next.id));
    assert.ok(!plan.activeTasks.some(r=>r.taskId===legacy.id||r.occurrenceId===booking.occurrence.id));
    await dom.click({action:'event-task-history'});
    for(const id of ['old_once','occ_booking']) {
      assert.match(card(dom.app.innerHTML,id),/过期|未确认/);
      assert.doesNotMatch(card(dom.app.innerHTML,id),/已完成|data-choice="completed"|data-action="event-task-complete"/);
    }
    assert.deepEqual(events,[]);
    const cold=await pageFixture({storage:Object.fromEntries(dom.store),offline:true});
    checkHome(cold.dom);
    await cold.dom.click({action:'event-task-history'});
    assert.match(card(cold.dom.app.innerHTML,'occ_booking'),/过期|未确认/);
    assert.match(card(cold.dom.app.innerHTML,'old_once'),/过期|未确认/);
  } finally { Date.now=original; }
});

test('legacy one-time activity expires at the scheduling timezone midnight on foreground refresh and offline relaunch',async()=>{
  const now='2026-11-02T04:59:59.900Z';
  const original=Date.now;
  let clock=Date.parse(now);
  Date.now=()=>clock;
  try {
    const legacy={...oneOffTodo(),id:'dst_once',scheduledAt:'2026-11-01T05:30:00Z'};
    delete legacy.occurrence;legacy.reminderPlan.timezone='America/New_York';
    const {dom}=await pageFixture({tasks:[legacy],now});
    assert.ok(card(dom.app.innerHTML,legacy.id),'still November 1 locally');
    const offline=await pageFixture({storage:Object.fromEntries(dom.store),offline:true});
    assert.ok(card(offline.dom.app.innerHTML,legacy.id));
    clock+=100;
    window.dispatchEvent(new Event('along-foreground'));
    assert.equal(card(offline.dom.app.innerHTML,legacy.id),'','first midnight after DST fall-back');
    await offline.dom.click({action:'event-task-history'});
    assert.match(card(offline.dom.app.innerHTML,legacy.id),/过期|未确认/);
    const cold=await pageFixture({storage:Object.fromEntries(offline.dom.store),offline:true});
    assert.equal(card(cold.dom.app.innerHTML,legacy.id),'');
  } finally { Date.now=original; }
});


test('generated weekly compatibility respects explicit later confirmation, ordinary open-ended reminders and unmoved next slots',()=>{
  const now=Date.parse('2026-12-04T17:52:00+08:00');
  const task=oldWeeklyReminder('genuine','2026-12-03','10:00');
  const a=task.occurrence.arrangement;
  a.confirm_until='2026-12-04T21:00:00+08:00';
  task.occurrence.rolloverAt=a.confirm_until;
  assert.equal(historicalTask(task,now),false,'explicit multi-day confirmation remains actionable');
  assert.ok(occurrenceActions(task.occurrence,now).includes('completed'));
  a.action_until='2026-12-03T15:00:00+08:00';
  assert.equal(historicalTask(task,now),false);
  assert.deepEqual(occurrenceActions(task.occurrence,now),['completed']);
  assert.equal(historicalTask(task,Date.parse(a.confirm_until)),true);

  delete a.action_until;delete a.confirm_until;delete task.occurrence.rolloverAt;
  assert.equal(historicalTask(task,now),true,'older generated reminder missing its window still has a dated slot');
  delete task.occurrence.reminderRepeat;delete task.occurrence.weekly;
  assert.equal(historicalTask(task,now),false,'an ordinary reminder with no activity deadline remains open');
  assert.equal(historicalTask({status:'open'},now),false,'an unscheduled todo remains open');
  const legacy={...oneOffTodo(),scheduledAt:'2026-12-03T10:00:00+08:00'};
  delete legacy.occurrence;legacy.trigger.actor='agent';
  assert.equal(historicalTask(legacy,now),false,'automatic work stays with the executor');
  legacy.trigger.actor='user';legacy.trigger.kind='event';
  assert.equal(historicalTask(legacy,now),false,'a condition-triggered task does not imply a one-time activity');
  legacy.trigger.kind='time';legacy.trigger.conditions=[{kind:'task_completed',task_id:'prerequisite'}];
  assert.equal(historicalTask(legacy,now),false,'legacy clock alone cannot end a conditional task');
  legacy.trigger.conditions=[];delete legacy.reminderPlan.timezone;
  const grace=Date.parse(legacy.scheduledAt)+48*HOUR;
  assert.equal(historicalTask(legacy,grace-1),false);
  assert.equal(historicalTask(legacy,grace),true,'missing timezone has the same conservative cutoff as the service');
});

test('old unzoned cache replays once to recover the scheduling zone and cold history without sending user events',async()=>{
  const now='2026-11-02T05:00:00.000Z',original=Date.now;
  Date.now=()=>Date.parse(now);
  try {
    const legacy={...oneOffTodo(),id:'zone_replay',scheduledAt:'2026-11-01T05:30:00.000Z'};
    delete legacy.occurrence;delete legacy.reminderPlan.timezone;
    const old=await pageFixture({tasks:[legacy],now});
    assert.ok(card(old.dom.app.innerHTML,legacy.id),'unknown zone is still in grace');
    const storage=Object.fromEntries(old.dom.store);
    const key=Object.keys(storage).find(k=>k.startsWith('along.event-workspace.v1'));
    const cache=JSON.parse(storage[key]);
    delete cache.occurrenceReceiptReplayVersion;
    storage[key]=JSON.stringify(cache);
    const offline=await pageFixture({storage,offline:true});
    assert.ok(card(offline.dom.app.innerHTML,legacy.id));
    legacy.reminderPlan.timezone='America/New_York';
    const recovered=await pageFixture({storage:Object.fromEntries(offline.dom.store),tasks:[legacy],now});
    assert.equal(card(recovered.dom.app.innerHTML,legacy.id),'');
    await recovered.dom.click({action:'event-task-history'});
    assert.match(card(recovered.dom.app.innerHTML,legacy.id),/过期|未确认/);
    assert.deepEqual(recovered.events,[]);
    const cold=await pageFixture({storage:Object.fromEntries(recovered.dom.store),offline:true});
    assert.equal(card(cold.dom.app.innerHTML,legacy.id),'');
    await cold.dom.click({action:'event-task-history'});
    assert.match(card(cold.dom.app.innerHTML,legacy.id),/过期|未确认/);
  } finally {Date.now=original;}
});
