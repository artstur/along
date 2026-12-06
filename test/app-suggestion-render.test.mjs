import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

// 渲染层对不完整的主机数据必须只降级显示，不能让 render() 抛错（web/app.mjs 里 formatStamp 的
// 注释写明了这条口径：Intl 格式化无效日期会抛 RangeError，整个 render() 挂掉，界面停在旧页面上）。
// 目标内的建议在 occurrenceId 存在时不要求 scheduledAt（web/event-workspace.mjs 的 cleanSuggestions），
// 所以「有标题、没有时间」是主机可以给出的合法形状，渲染必须能承受。
const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-suggestion-render',token:'c'.repeat(64)};
const settle=()=>new Promise(resolve=>setTimeout(resolve,40));

function installEventBridge(syncItems) {
  window.AlongAgentBridge={request:async input=>{
    if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:'u_suggestion'};
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync')return {items:syncItems.filter(item=>item.seq>input.body.after_seq)};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    if(['/requests/status','/results/status'].includes(input.path))
      throw Object.assign(Error('未找到接口'),{status:404});
    throw Error(`Unexpected old endpoint: ${input.path}`);
  }};
}

// 一个操作窗口仍然打开的期次，外加一条「有标题、没有 scheduledAt」的期次内建议。
function syncItems() {
  const userId='u_suggestion',goalId='g_suggestion',taskId='t_suggestion',occurrenceId='occ_suggestion';
  const task={id:taskId,goalId,status:'open',content:'傍晚散步二十分钟',currentRevision:1,
    scheduledAt:'2026-12-06T10:00:00.000Z',
    trigger:{version:1,actor:'user',capability:'reminder',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true},
    occurrence:{id:occurrenceId,taskId,revision:1,timezone:'Asia/Shanghai',result:'pending',
      arrangement:{title:'傍晚散步二十分钟',detail:'散步二十分钟',
        prepare_at:'2026-12-05T00:00:00.000Z',action_at:'2026-12-05T01:00:00.000Z',scheduled_at:'2026-12-06T10:00:00.000Z',
        action_until:'2026-12-31T00:00:00.000Z',confirm_until:'2026-12-31T01:00:00.000Z'}}};
  const suggestion={id:'s_suggestion',version:1,sourceTaskId:taskId,occurrenceId,
    expiresAt:'2026-12-31T00:00:00.000Z',title:'改到明早',detail:'明早时间更合适',
    options:[{id:'opt_morning',title:'接受'}]};
  return [{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot:{occurrenceContract:1,
    goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'改善活动习惯'},
    tasks:[task],suggestions:[suggestion]}}}];
}

// 主机给的时区只被校验了长度（web/event-workspace.mjs 的 cleanSuggestions）：拼错的时区会原样进缓存，
// 渲染层把它交给 Intl 就抛 RangeError，整页停在旧内容上，而且冷启动照样崩。
function syncItemsWithBadTimezone() {
  const userId='u_suggestion',goalId='g_suggestion',taskId='t_suggestion';
  const task={id:taskId,goalId,status:'open',content:'傍晚散步二十分钟',currentRevision:1,
    scheduledAt:'2026-12-06T10:00:00.000Z',
    trigger:{version:1,actor:'user',capability:'reminder',kind:'time',state:'scheduled',label:'按计划时间执行',conditions:[],notifyBefore:true}};
  const suggestion={id:'s_timezone',version:1,sourceTaskId:taskId,expiresAt:'2026-12-31T00:00:00.000Z',
    title:'改到明早',detail:'明早时间更合适',scheduledAt:'2026-12-06T10:00:00.000Z',timezone:'Asia/Shangha',
    options:[{id:'opt_morning',title:'接受'}]};
  return [{seq:1,userId,goalId,kind:'goal_updated',payload:{snapshot:{
    goal:{id:goalId,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId,revision:1,status:'active',title:'改善活动习惯'},
    tasks:[task],suggestions:[suggestion]}}}];
}

test('a suggestion with an invalid timezone degrades to local time instead of freezing the page',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  installEventBridge(syncItemsWithBadTimezone());
  await import('../web/app.mjs?suggestion-invalid-timezone');
  await settle();
  const html=dom.app.innerHTML;
  assert.match(html,/改善活动习惯/,'整页要画出来：render() 抛错时目标卡片不会出现');
  assert.match(html,/改到明早/,'建议标题要画出来');
  assert.doesNotMatch(html,/Asia\/Shangha/,'非法时区不得出现在界面上');
});

test('a suggestion without a scheduled time still renders instead of freezing the page',async()=>{
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config)}});
  document.visibilityState='visible';
  installEventBridge(syncItems());
  await import('../web/app.mjs?suggestion-without-scheduled-at');
  await settle();
  const html=dom.app.innerHTML;
  // 整页必须画出来：render() 抛错时 app.innerHTML 会停在旧内容上，期次卡片与建议都不出现。
  assert.match(html,/id="event-task-occ_suggestion"/,'期次卡片要画出来');
  assert.match(html,/改到明早/,'建议标题要画出来');
  assert.match(html,/event-suggestion/,'建议区块要画出来');
});
