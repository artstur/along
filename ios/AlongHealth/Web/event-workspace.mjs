import {cleanContinuity,requestState,resultState,resultKey} from './execution-continuity.mjs?v=176';
import {EVENT_WORKSPACE_KEY,eventStorageKey,agentCall, stageChatImage, queueEvent, flushEventQueue, dropQueuedEvent, dropQueuedCompletions, pendingEvents, readEventFailures,readStored,discardPreviousWorkspaceEvents,bindEventAuthority,retireEventAuthority} from './agent-client.mjs?v=176';
import {assembleEnvelope,newEventId} from './event-envelope.mjs?v=176';
import {validateGoalReply} from './goal-agent-core.mjs?v=176';
import {safeAdaptiveLayout} from './adaptive-ui.mjs?v=176';
import {safeRecommendation} from './recommendations.mjs?v=176';
import {safeDataSources} from './data-sources.mjs?v=176';
import {taskResultRelevant,resultEvidence,validResultEvidence} from './task-results.mjs?v=176';
import {safeResultPresentation,RESULT_TEXT_LIMIT,wellFormedResultText} from './task-result-view.mjs?v=176';

const id = value => typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
const record = value => value!==null && typeof value==='object' && !Array.isArray(value);
const text = (value,max) => typeof value==='string' && value.trim().length>0 && value.length<=max;
const version = value => Number.isSafeInteger(value) && value>=0;
const time = value => typeof value==='string' && Number.isFinite(Date.parse(value));

export const CHAT_TIME_GAP = 60*60*1000;

// 时间只用于显示：缺失、空串、非字符串或非法日期（如 2 月 30 日）都按「这条没有时间」处理。
function chatTimeValue(value) {
  if (!absoluteTime(value)) return null;
  const at=Date.parse(value);
  return Number.isFinite(at)?at:null;
}
// 时间文案按设备本地日期判断「当天」。
function chatDayKey(value) {
  const date=new Date(value);
  return `${date.getFullYear()}-${date.getMonth()+1}-${date.getDate()}`;
}
function chatTimeLabel(value, now) {
  const date=new Date(value);
  const clock=`${String(date.getHours()).padStart(2,'0')}:${String(date.getMinutes()).padStart(2,'0')}`;
  if (chatDayKey(value)===chatDayKey(now)) return clock;
  return `${date.getFullYear()}年${String(date.getMonth()+1).padStart(2,'0')}月${String(date.getDate()).padStart(2,'0')}日 ${clock}`;
}

/**
 * 按可见消息的顺序，算出每条消息前要不要显示时间分割线。
 * 首条有时间的消息只作为比较起点。缺失或无效时间的消息保留气泡，下一条仍和上一条有效时间比较。
 */
export function chatTimeline(messages, now = Date.now()) {
  const dividers=new Array(messages.length).fill(null);
  let previous=null;
  messages.forEach((message,index)=>{
    const at=chatTimeValue(message?.sentAt);
    if (at===null) return;
    if (previous!==null&&at-previous>=CHAT_TIME_GAP) {
      dividers[index]={at,label:chatTimeLabel(at,now)};
    }
    previous=at;
  });
  return dividers;
}

/**
 * 阅读锚点：记下读者正在看的那条气泡在视口里的位置。
 * 只按 scrollTop 复位不够——历史回放补时间会在阅读位置上方插入分割线，
 * 同样的 scrollTop 会让整段内容下移，读者正在读的那条气泡被推走。
 *
 * 选哪一条：
 * - 完全在视口外的气泡不能当锚点（读者根本没在看它）。
 * - 优先取第一条**完整可见**的气泡：只露出一条边的已经在被读过去。
 * - 没有完整可见的气泡时，取**露出最多**的那条：一条长回复盖住整屏时，
 *   或者视口两端各露一点时，露出的那条才是读者正在读的；下沿只露 6px 的
 *   那条不是。
 * 锚点用消息自己的 eventId 认人，不用下标：消息列表可能增删，下标会指错人。
 */
export function captureChatAnchor(scroller) {
  if (!scroller||typeof scroller.getBoundingClientRect!=='function') return null;
  const box=scroller.getBoundingClientRect();
  if (!box) return null;
  let largest=null;
  for (const bubble of scroller.querySelectorAll?.('.agent-message')||[]) {
    const id=bubble.dataset?.eventId;
    if (!id) continue;
    const rect=bubble.getBoundingClientRect?.();
    if (!rect) continue;
    const visible=Math.min(rect.bottom,box.bottom)-Math.max(rect.top,box.top);
    if (visible<=0) continue;
    if (rect.top>=box.top&&rect.bottom<=box.bottom) return {id,offset:rect.top-box.top};
    if (!largest||visible>largest.visible) largest={id,offset:rect.top-box.top,visible};
  }
  return largest?{id:largest.id,offset:largest.offset}:null;
}

/** 按锚点复位：让同一条气泡回到同一个视口位置，锚点找不到就交回调用方按原逻辑处理。 */
export function anchoredScrollTop(scroller,anchor) {
  if (!scroller||!anchor?.id) return null;
  const bubble=[...(scroller.querySelectorAll?.('.agent-message')||[])].find(item=>item.dataset?.eventId===anchor.id);
  if (!bubble) return null;
  const rect=bubble.getBoundingClientRect?.(),box=scroller.getBoundingClientRect?.();
  if (!rect||!box) return null;
  // 气泡在新内容里的位置，减去锚点原本的视口位置，得到需要补偿的滚动量。
  const top=(rect.top-box.top+(scroller.scrollTop||0))-anchor.offset;
  const max=Math.max(0,(scroller.scrollHeight||0)-(scroller.clientHeight||0));
  return Math.min(Math.max(0,top),max);
}
const empty = userId => ({version:1,occurrenceReceiptReplayVersion:1,dynamicTasksVersion:1,recommendationsVersion:1,conversationVersion:1,dataSourcesVersion:1,executionVersion:2,taskCapabilityVersion:1,resultPresentationVersion:1,resultPublicationVersion:1,goalProgressVersion:1,userId,cursor:0,goals:{},messages:{},drafts:{},activeGoalId:null,conversationId:null,returnGoalId:null});

// 带时区的绝对时间。日历上不存在的日期（2 月 30 日）会被 Date.parse 进位成下个月，这里挡掉。
function absoluteTime(value) {
  if (!time(value)||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return false;
  const day=value.slice(0,10),utc=Date.parse(day+'T00:00:00Z');
  return Number.isFinite(utc)&&new Date(utc).toISOString().slice(0,10)===day;
}
function validTimezone(value) {
  if (!text(value,100)) return false;
  try { new Intl.DateTimeFormat('en',{timeZone:value}); return true; } catch { return false; }
}
function matchesReminderClock(scheduledAt,wallTime,timezone) {
  const day=86400_000;
  const civil=instant=>{
    const fields=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:timezone,hourCycle:'h23',
      year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'})
      .formatToParts(new Date(instant)).map(part=>[part.type,part.value]));
    return Date.UTC(+fields.year,+fields.month-1,+fields.day,+fields.hour,+fields.minute,+fields.second);
  };
  const scheduled=Date.parse(scheduledAt),local=civil(scheduled),clock=civil(Date.parse(wallTime))%day;
  if (local%day===clock) return true;
  // A shifted clock is valid only for the exact civil-time gap on this occurrence's date.
  const target=Math.floor(local/day)*day+clock;
  const offsets=[-day,day].map(delta=>civil(target+delta)-(target+delta));
  const next=[...new Set(offsets)].map(offset=>target-offset).filter(at=>civil(at)>=target)
    .sort((a,b)=>civil(a)-civil(b)||a-b)[0];
  return next===Math.floor(scheduled/1000)*1000;
}
function cleanTaskReminder(task) {
  const {reminderPlan:plan,scheduledAt}=task;
  if (plan===undefined) {
    if (scheduledAt!==undefined&&!time(scheduledAt)) throw Error('任务同步格式不正确');
    return {scheduledAt};
  }
  if (!record(plan)) return {};
  if (plan.state==='scheduled'&&absoluteTime(scheduledAt)&&['user','agent'].includes(plan.source)&&
      ['once','daily','weekly'].includes(plan.repeat)) {
    const explanation=typeof plan.explanation==='string'?plan.explanation.trim():'';
    const weekly=plan.repeat==='weekly';
    if (explanation.length<2||explanation.length>240||
        (weekly?!(Number.isInteger(plan.weekday)&&plan.weekday>=1&&plan.weekday<=7):plan.weekday!==undefined)) return {};
    if (plan.timezone!==undefined) {
      if (!text(plan.timezone,100)||!/^\w+(?:\/[\w+.-]+)*$/.test(plan.timezone)) return {};
      try {
        const day=new Intl.DateTimeFormat('en-US',{timeZone:plan.timezone,weekday:'short'}).format(new Date(scheduledAt));
        if (weekly&&['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(day)+1!==plan.weekday) return {};
      } catch { return {}; }
    }
    if (plan.wallTime!==undefined&&(!absoluteTime(plan.wallTime)||!plan.timezone||
        !matchesReminderClock(scheduledAt,plan.wallTime,plan.timezone))) return {};
    return {scheduledAt,reminderPlan:{state:'scheduled',source:plan.source,explanation,repeat:plan.repeat,
      ...(weekly?{weekday:plan.weekday}:{}),...(plan.timezone===undefined?{}:{timezone:plan.timezone}),
      ...(plan.wallTime===undefined?{}:{wallTime:plan.wallTime})}};
  }
  if (scheduledAt!==undefined) return {};
  if (plan.state==='off'&&['opt_out','untimed'].includes(plan.reason)) return {reminderPlan:{state:'off',reason:plan.reason}};
  if (plan.state==='needs_time'&&typeof plan.question==='string') {
    const question=plan.question.trim();
    if (question.length>=2&&question.length<=240) return {reminderPlan:{state:'needs_time',question}};
  }
  return {};
}

export const recurringPlan = task => task.reminderPlan?.state==='scheduled'&&task.reminderPlan.timezone&&['daily','weekly'].includes(task.reminderPlan.repeat);

export function activeAgentTask(task) {
  return task.status==='open'&&task.trigger?.actor==='agent'&&!['settled','cancelled'].includes(task.trigger.state);
}

function isActiveGoal(value, goalId) {
  return goalId != null && value.goals[goalId]?.status === 'active';
}

function conversationGoal(value, conversationId = value.conversationId) {
  if (!conversationId) return null;
  return Object.values(value.messages).find(message =>
    message.conversationId === conversationId && message.goalId)?.goalId ?? null;
}

// Optional host-computed history cannot make a valid old goal unreadable.
function cleanTaskExecution(value) {
  if (!record(value)||value.version!==1||!Number.isSafeInteger(value.count)||value.count<0||
      !Array.isArray(value.records)||value.records.length>20||value.count<value.records.length) return {};
  const seen=new Set(),records=[];
  for (const item of value.records) {
    if (!record(item)||typeof item.id!=='string'||!item.id||item.id.length>300||seen.has(item.id)||
        !['research','calculation','completed'].includes(item.kind)||!time(item.executedAt)||
        item.outcome!==({research:'researched',calculation:'calculated',completed:'completed'}[item.kind])||
        (item.summary!==undefined&&!text(item.summary,item.kind==='calculation'?240:120))||
        (item.recommendationEventId!==undefined&&!eventId(item.recommendationEventId))||
        (item.calculationReceiptId!==undefined&&!(typeof item.calculationReceiptId==='string'&&/^calc_[a-f0-9]{40}$/.test(item.calculationReceiptId)))) return {};
    seen.add(item.id);records.push({id:item.id,kind:item.kind,executedAt:item.executedAt,outcome:item.outcome,
      ...(item.calculationReceiptId?{calculationReceiptId:item.calculationReceiptId}:{}),...(item.summary?{summary:item.summary}:{}),...(item.recommendationEventId?{recommendationEventId:item.recommendationEventId}:{})});
  }
  const failures=value.failures??[];
  if (!Array.isArray(failures)||failures.length>20||failures.some(f=>!text(f?.reason,240)||!absoluteTime(f.at))) return {};
  const inProgress=[];
  if (Array.isArray(value.inProgress)&&value.inProgress.length<=20) {
    for (const item of value.inProgress) {
      if (!record(item)||!eventId(item.id)||seen.has(item.id)||!absoluteTime(item.at)||
          !['waiting_data','retrying'].includes(item.state)) continue;
      seen.add(item.id);
      inProgress.push({id:item.id,at:item.at,state:item.state});
    }
  }
  return {execution:{version:1,count:value.count,records,...(failures.length?{failures:failures.map(({reason,at})=>({reason,at}))}:{}),
    ...(inProgress.length?{inProgress}:{})}};
}

// Optional trusted trigger metadata is display context, never permission to execute on the client.
function cleanTaskTrigger(t) {
  if(!record(t)||t.version!==1||!['immediate','time','event','waiting'].includes(t.kind)||
    !['user','agent'].includes(t.actor)||!['reminder','research','calculation'].includes(t.capability)||
    t.actor==='user'&&t.capability!=='reminder'||!['pending','scheduled','waiting','running','settled','cancelled'].includes(t.state)||
    !text(t.label,240)||typeof t.notifyBefore!=='boolean'||!Array.isArray(t.conditions)||t.conditions.length>4)return {};
  const conditions=[];
  for(const c of t.conditions) {
    if(!record(c))return {};
    if(['source_ready','source_updated'].includes(c.kind)&&c.provider==='okx'&&['trading_account_summary','trading_history'].includes(c.capability))conditions.push({kind:c.kind,provider:c.provider,capability:c.capability});
    else if(c.kind==='task_completed'&&id(c.task_id))conditions.push({kind:c.kind,task_id:c.task_id});
    else if(c.kind==='health_available'&&['steps','workout','active_energy','weight','resting_heart_rate','wrist_temperature','sleep'].includes(c.type))conditions.push({kind:c.kind,type:c.type});
    else return {};
  }
  const prerequisites=conditions.filter(c=>c.kind==='task_completed').map(c=>c.task_id);
  const unmet=t.unmetTaskIds;
  const valid=prerequisites.length>0&&Array.isArray(unmet)&&unmet.length<=prerequisites.length&&
    new Set(unmet).size===unmet.length&&unmet.every(taskId=>prerequisites.includes(taskId));
  return {trigger:{version:1,kind:t.kind,actor:t.actor,capability:t.capability,state:t.state,label:t.label,conditions,notifyBefore:t.notifyBefore,
    ...(valid?{unmetTaskIds:unmet}:{}),...(conditions.length&&typeof t.conditionsReady==='boolean'?{conditionsReady:t.conditionsReady}:{})}};
}

// 完成事实台账（本地）：已提交但服务端快照尚未确认的任务。损坏的条目直接丢弃，不让整份缓存作废。
// outcome 是这条完成事实自己的终态回执：queued=已入队还没有终态回执，accepted=服务端已受理，
// failed=服务端终态拒收。台账按任务记账，不受别的任务的失败记录影响。
function completionsOf(value) {
  if (!record(value)) return {};
  const out={};
  for (const [taskId,entry] of Object.entries(value)) {
    if (!id(taskId)||!record(entry)||!eventId(entry.eventId)||!id(entry.goalId)||!version(entry.revision)) continue;
    if (entry.outcome!==undefined&&!['queued','unconfirmed','accepted','failed','unknown'].includes(entry.outcome)) continue;
    out[taskId]={eventId:entry.eventId,goalId:entry.goalId,revision:entry.revision,
      ...(absoluteTime(entry.scheduledAt)?{scheduledAt:entry.scheduledAt}:{}),
      ...(entry.outcome===undefined?{}:{outcome:entry.outcome})};
  }
  return out;
}
// 历史任务分页缓存：目标快照之外、按需取回的那些任务（当前目标一份，切换目标即从头再来）。
function historyOf(value) {
  if (!record(value)||!id(value.goalId)||!Array.isArray(value.tasks)) return undefined;
  const tasks=[];
  for (const task of value.tasks) {
    if (!record(task)||!id(task.id)||!text(task.content,120)||!version(task.revision)) continue;
    tasks.push(task);
  }
  return {goalId:value.goalId,tasks,cursor:typeof value.cursor==='string'&&value.cursor.length>0?value.cursor:undefined,
    exhausted:value.exhausted===true,...(value.includesAgent===true?{includesAgent:true}:{}),...(value.lifecycleVersion===1?{lifecycleVersion:1}:{})};
}

function cleanOccurrence(task) {
  const o=task.occurrence;
  if (o===undefined) return {};
  const a=o?.arrangement,steps=o?.steps,sleep=o?.sleep,health=o?.health;
  const walk=o?.walking;
  if(walk!==undefined&&(!record(walk)||steps||sleep||health||!o.reminderRepeat||
      !Number.isSafeInteger(walk.target)||walk.target<1||walk.target>1440||typeof walk.outdoor!=='boolean'||
      (o.result==='completed'?(o.completionSource!=='health'||!Number.isFinite(walk.minutes)||
       walk.minutes<walk.target||walk.minutes>1440):walk.minutes!==undefined)))
    throw Error('步行期次格式不正确');
  if (health!==undefined&&(!record(health)||steps||sleep||o.weekly||o.rolloverAt||
      !absoluteTime(health.endAt)||Date.parse(health.endAt)<=Date.parse(a?.scheduled_at)||
      (health.observation!==undefined&&!text(health.observation,100))||
      !['pending','completed','unconfirmed'].includes(o.result)||(o.result!=='pending'&&!health.observation)))
    throw Error('健康任务期次格式不正确');
  if (sleep!==undefined&&(!record(sleep)||steps||o.weekly||o.rolloverAt||
      typeof sleep.before!=='string'||!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(sleep.before)||!absoluteTime(sleep.endAt)||
      Date.parse(sleep.endAt)<=Date.parse(a?.scheduled_at)||
      (sleep.observedAt!==undefined&&(!absoluteTime(sleep.observedAt)||Date.parse(sleep.observedAt)<Date.parse(a?.prepare_at)||
        Date.parse(sleep.observedAt)>=Date.parse(sleep.endAt)))||
      !['pending','completed','unconfirmed'].includes(o.result)||(o.result!=='pending'&&!sleep.observedAt)))
    throw Error('睡眠期次格式不正确');
  if (steps!==undefined && (!record(steps)||o.weekly||o.rolloverAt||!Number.isSafeInteger(steps.target)||steps.target<=0||
      (steps.value!==undefined&&(!Number.isSafeInteger(steps.value)||steps.value<0))||
      !absoluteTime(steps.endAt)||Date.parse(steps.endAt)<=Date.parse(a?.prepare_at))) throw Error('步数期次格式不正确');
  if (!record(o)||!id(o.id)||o.taskId!==task.id||!version(o.revision)||o.revision<1||
      (o.reminderRepeat!==undefined&&(!o.weekly||!['daily','weekly'].includes(o.reminderRepeat)||!absoluteTime(a?.remind_at)))||
      (o.weekly!==undefined&&o.weekly!==true)||(o.rolloverAt!==undefined&&(!o.weekly||!absoluteTime(o.rolloverAt)))||!(steps?['pending','completed','missed']:o.weekly?['pending','completed','skipped','unconfirmed']:['pending','completed','ignored','unconfirmed']).includes(o.result)||!record(a)||
      (a.route!==undefined&&!text(a.route,120))||!text(a.title,60)||!text(a.detail,1200)||!text(o.timezone,100)||
      ![a.prepare_at,a.action_at,a.scheduled_at].every(absoluteTime)||
      [a.action_until,a.confirm_until,a.remind_at].some(at=>at!==undefined&&!absoluteTime(at))||
      Date.parse(a.prepare_at)>Math.min(Date.parse(a.action_at),Date.parse(a.scheduled_at))||
      Date.parse(a.action_until)<=Date.parse(a.action_at)||Date.parse(a.confirm_until)<=Date.parse(a.action_at)||
      Date.parse(a.action_until)>Date.parse(a.confirm_until)) throw Error('本次安排格式不正确');
  new Intl.DateTimeFormat('zh-CN',{timeZone:o.timezone});
  return {occurrence:{...(walk?{walking:{target:walk.target,outdoor:walk.outdoor,minutes:walk.minutes}}:{}),...(health?{health:{endAt:health.endAt,observation:health.observation}}:{}),...(sleep?{sleep:{before:sleep.before,endAt:sleep.endAt,observedAt:sleep.observedAt}}:{}),...(steps?{steps:{target:steps.target,value:steps.value,endAt:steps.endAt}}:{}),...(o.weekly?{weekly:true}:{}),...(o.reminderRepeat?{reminderRepeat:o.reminderRepeat}:{}),...(o.rolloverAt?{rolloverAt:o.rolloverAt}:{}),id:o.id,taskId:o.taskId,revision:o.revision,timezone:o.timezone,result:o.result,
    ...(o.result==='completed'&&o.completionSource==='health'?{completionSource:'health'}:{}),
    arrangement:{title:a.title,detail:a.detail,...(a.route?{route:a.route}:{}),prepare_at:a.prepare_at,action_at:a.action_at,scheduled_at:a.scheduled_at,
      action_until:a.action_until,confirm_until:a.confirm_until,...(a.remind_at?{remind_at:a.remind_at}:{})}}};
}
const taskDateFormats=new Map();
function taskDate(at,timezone) {
  if (!taskDateFormats.has(timezone)) {
    taskDateFormats.set(timezone,new Intl.DateTimeFormat('sv-SE',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',calendar:'iso8601',numberingSystem:'latn'}));
  }
  return taskDateFormats.get(timezone).format(at);
}

// Old services synthesized a weekly reminder's deadline from the next reminder's
// day. Recognize that exact generated window; explicit activity/confirmation
// windows, including a user's multi-day or rescheduled activity, keep their dates.
function generatedReminderDayClosed(o,now) {
  const a=o.arrangement,scheduled=Date.parse(a.scheduled_at);
  if (!o.reminderRepeat||a.action_until||Date.parse(a.remind_at)!==scheduled||now<=scheduled) return false;
  const date=taskDate(scheduled,o.timezone);
  if (taskDate(now,o.timezone)<=date) return false;
  const endAt=a.confirm_until??o.rolloverAt;
  if (!endAt) return true;
  const start=Date.parse(a.prepare_at),end=Date.parse(endAt);
  if (o.reminderRepeat!=='weekly'||Date.parse(a.action_at)!==start||
      (o.rolloverAt&&Date.parse(o.rolloverAt)!==end)) return false;
  const endDate=taskDate(end,o.timezone);
  return taskDate(start,o.timezone)===date&&taskDate(start-1,o.timezone)!==date&&
    taskDate(end-1,o.timezone)!==endDate&&Date.parse(endDate)-Date.parse(date)===7*86400_000;
}

export function occurrenceWindowClosed(o,now) {
  const data=o.steps??o.sleep??o.health;
  const endAt=data?.endAt??o.arrangement.confirm_until??o.arrangement.action_until??o.rolloverAt;
  return Date.parse(endAt)<=now||!data&&generatedReminderDayClosed(o,now);
}
export function occurrenceActions(o,now=Date.now()) {
  if (o.steps||o.sleep||o.health||o.walking) return [];
  if (o.result==='unconfirmed') return ['completed'];
  const a=o.arrangement;
  if (o.result!=='pending'||occurrenceWindowClosed(o,now)||Date.parse(a.prepare_at)>now) return [];
  if (Date.parse(a.action_until)<=now) return ['completed'];
  if (Date.parse(a.action_at)<=now) return ['completed','ignored'];
  return ['ignored'];
}
// 一次性人工待办：进入当前目标的有效快照后立即在「待完成」可见（ATS-156）。
// 准备时间只约束完成／忽略等操作窗口，不再约束卡片是否出现，否则提醒到点时用户找不到任务。
// 周期安排（每周活动、每日／每周提醒）和由数据判定的健康任务沿用原有准备时间规则；
// Agent 自己执行的任务由 Agent 分支和「跟进中」处理，不走这条路径。
export function immediateTodoVisible(task) {
  if (task.trigger?.actor==='agent') return false;
  const o=task.occurrence;
  if (!o||o.weekly||o.steps||o.sleep||o.health) return false;
  return !recurringPlan(task);
}
// 路线建议按准备时间开放；改时建议需要在相关安排开始前就能决定。
// 时间窗口也在提交时检查，卡片出现与原任务可以完成是两件事。
export function suggestionActionOpen(goal,suggestion,now=Date.now()) {
  if (!suggestion?.occurrenceId) return suggestion?.kind!=='reschedule';
  const task=scheduledTasks(goal?.tasks??[]).find(item=>item.occurrence?.id===suggestion.occurrenceId);
  if (!task||task.status!=='open'||historicalTask(task,now)) return false;
  if (suggestion.kind==='reschedule') {
    const o=task.occurrence;
    return goal.status==='active'&&task.trigger?.actor==='user'&&o.result==='pending'&&!o.steps&&!o.health&&!o.sleep&&
      task.id===suggestion.sourceTaskId&&Date.parse(suggestion.expiresAt)>now;
  }
  const a=task.occurrence.arrangement;
  return Date.parse(a.prepare_at)<=now&&!(Date.parse(a.action_until)<=now);
}
function legacyTimedActivity(task) {
  const plan=task.reminderPlan;
  return !task.occurrence&&task.status==='open'&&task.trigger?.kind==='time'&&task.trigger.actor==='user'&&
    !task.trigger.conditions?.length&&plan?.state==='scheduled'&&plan.repeat==='once'&&absoluteTime(task.scheduledAt);
}
export function historicalTask(task,now=Date.now()) {
  const o=task.occurrence;
  if (o) return o.result!=='pending'||task.status==='open'&&occurrenceWindowClosed(o,now);
  if (task.status!=='open') return true;
  if (task.trigger?.actor==='agent') return !activeAgentTask(task);
  // A legacy dated time task has no per-occurrence window. Retain the whole
  // scheduled civil day. Untimed todos, condition-triggered work and recurring
  // reminder anchors do not establish an expiring one-time activity.
  if (!legacyTimedActivity(task)) return false;
  const at=Date.parse(task.scheduledAt),zone=task.reminderPlan.timezone;
  // Older UTC-normalized rows can lack the scheduling zone. Give that occurrence
  // 48 hours instead of guessing its calendar day from a phone that can travel.
  if (!zone) return now-at>=48*3600_000;
  return now>at&&taskDate(at,zone)<taskDate(now,zone);
}
function taskKey(task) {
  return task.occurrence ? JSON.stringify([task.id,task.occurrence.id]) : task.id;
}
export function scheduledTasks(tasks) {
  return tasks.flatMap(task=>[task,...(task.additionalOccurrences??[]).map(occurrence=>({...task,occurrence}))]);
}
export function waitingTaskPrerequisites(task,goalTasks) {
  const trigger=task.trigger;
  if (task.status!=='open'||!trigger) return [];
  if (Array.isArray(trigger.unmetTaskIds)) return trigger.unmetTaskIds;
  if (trigger.conditionsReady===true) return [];
  if (!['pending','scheduled','waiting'].includes(trigger.state)) return [];
  const prerequisites=trigger.conditions.filter(condition=>condition.kind==='task_completed').map(condition=>condition.task_id);
  // An event reminder can return to waiting after dispatch. The activation time and
  // default condition label distinguish that state from a new wait reported by the server.
  if (trigger.kind==='event'&&task.scheduledAt&&trigger.label.split('，').includes('前置任务完成后执行')) return [];
  // A timed trigger can be scheduled both before evaluation and after the reminder fires.
  if (trigger.state==='scheduled'&&prerequisites.every(id=>{
    const prerequisite=goalTasks.find(item=>item.id===id);
    return prerequisite?.status==='done'&&prerequisite.completedFeedbackEventId;
  })) return [];
  return prerequisites;
}
export function taskConditionsPending(task,goalTasks) {
  const t=task.trigger;
  if (typeof t?.conditionsReady==='boolean') return !t.conditionsReady||Boolean(t.unmetTaskIds?.length);
  if (waitingTaskPrerequisites(task,goalTasks).length) return true;
  if (t?.actor!=='user'||t.state!=='waiting') return false;
  if (t.conditions.some(c=>c.kind!=='task_completed')) return true;
  return Boolean(task.occurrence?.reminderRepeat&&t.conditions.length&&t.unmetTaskIds===undefined);
}
export function sortPendingTasks(tasks,goalTasks) {
  const sortTime=task=>{
    const at=Date.parse(task.occurrence?.arrangement.scheduled_at??task.scheduledAt);
    return Number.isFinite(at)?at:Number.MAX_SAFE_INTEGER;
  };
  const sorted=[];
  let waiting=[];
  for (const task of [...tasks].sort((a,b)=>sortTime(a)-sortTime(b))) {
    const prerequisites=waitingTaskPrerequisites(task,goalTasks);
    if (prerequisites.length) waiting.push({task,prerequisites});
    else sorted.push(task);
  }
  while (waiting.length) {
    const remainingIds=new Set(waiting.map(({task})=>task.id));
    const next=[];
    for (const entry of waiting) {
      if (entry.prerequisites.some(id=>remainingIds.has(id))) next.push(entry);
      else sorted.push(entry.task);
    }
    // An inconsistent snapshot must still show all cards.
    if (next.length===waiting.length) return sorted.concat(next.map(({task})=>task));
    waiting=next;
  }
  return sorted;
}
// One task of a goal, cleaned by the same rules the goal snapshot uses.
function cleanGoalTask(task,goalId,seen) {
  if (!record(task)||!id(task.id)||(seen!==undefined&&seen.has(task.id))||task.goalId!==goalId||!text(task.content,120)||!version(task.currentRevision)||
      !['open','done','cancelled'].includes(task.status)) throw Error('任务同步格式不正确');
  seen?.add(task.id);
  const failure=task.lastFailure;
  if (failure!==undefined && (!record(failure)||!text(failure.reason,240)||!absoluteTime(failure.at))) throw Error('执行记录格式不正确');
  let additionalOccurrences;
  if (task.additionalOccurrences!==undefined) {
    if ((!task.occurrence?.weekly&&!task.occurrence?.steps)||!Array.isArray(task.additionalOccurrences)) throw Error('周期安排格式不正确');
    const ids=new Set([task.occurrence.id]);
    additionalOccurrences=task.additionalOccurrences.map(item=>{
      const {occurrence}=cleanOccurrence({id:task.id,occurrence:item});
      if (!(task.occurrence.weekly?occurrence?.weekly:occurrence?.steps)||ids.has(occurrence.id)) throw Error('周期安排归属不正确');
      ids.add(occurrence.id);
      return occurrence;
    });
  }
  return {id:task.id,goalId:goalId,content:task.content,status:task.status,revision:task.currentRevision,
    ...(id(task.completedFeedbackEventId)?{completedFeedbackEventId:task.completedFeedbackEventId}:{}),
    ...(failure?{lastFailure:{reason:failure.reason,at:failure.at}}:{}),...(additionalOccurrences?{additionalOccurrences}:{}),...cleanOccurrence(task),...cleanTaskReminder(task),...cleanTaskExecution(task.execution),...cleanTaskTrigger(task.trigger)};
}
// One page of a goal's tasks (history): same task rules, same goal identity as the snapshot.
function safeTaskPage(items,goal) {
  if (!Array.isArray(items)||items.length>200) throw Error('历史任务同步格式不正确');
  const seen=new Set();
  return items.map(item=>{
    const task=cleanGoalTask(item,goal.id);
    const key=taskKey(task);
    if (seen.has(key)) throw Error('历史任务重复');
    seen.add(key);
    return task;
  });
}

// Wire snapshots are validated before entering the cache; layouts are deterministic projections, not model HTML.
function cleanSuggestions(items=[]) {
  if (!Array.isArray(items)) throw Error('建议列表格式不正确');
  return items.map(item=>{
    if (!record(item)||!id(item.id)||!id(item.sourceTaskId)||!Number.isSafeInteger(item.version)||item.version<1||
        !absoluteTime(item.expiresAt)||(item.occurrenceId===undefined?!text(item.title,60)||!text(item.detail,1200)||!absoluteTime(item.scheduledAt)||!text(item.timezone,100):!id(item.occurrenceId))||
        !Array.isArray(item.options)||!item.options.length||item.options.length>3||item.options.some(o=>!id(o?.id)||!text(o.title,120)||o.reason!==undefined&&!text(o.reason,600)||o.conditions!==undefined&&(!Array.isArray(o.conditions)||o.conditions.length>12||o.conditions.some(c=>!text(c,300))))) throw Error('建议格式不正确');
    return {id:item.id,version:item.version,sourceTaskId:item.sourceTaskId,expiresAt:item.expiresAt,title:item.title,detail:item.detail,scheduledAt:item.scheduledAt,timezone:item.timezone,occurrenceId:item.occurrenceId,
      ...(item.kind==='reschedule'?{kind:'reschedule'}:{}),
      options:item.options.map(({id,title,reason,conditions})=>({id,title,reason,conditions}))};
  });
}
export function safeWorkspaceGoal(snapshot) {
  if (!record(snapshot)||!record(snapshot.goal)||!record(snapshot.revision)||!Array.isArray(snapshot.tasks)) throw Error('目标同步格式不正确');
  const {goal,revision,tasks}=snapshot;
  if (!id(goal.id)||!['health','finance','custom'].includes(goal.domain)||!['active','archived'].includes(goal.status)||
      !version(goal.currentRevision)||goal.currentRevision<1||revision.revision!==goal.currentRevision||revision.goalId!==goal.id||
      !text(revision.title,80)||revision.status!==goal.status) throw Error('目标同步版本不正确');
  const metric=revision.metric;
  if (goal.domain==='custom' ? metric!=null : !record(metric)||!text(metric.type,64)||!text(metric.unit,16)||!text(metric.period,32)) throw Error('目标指标格式不正确');
  if (revision.context!=null && (!Array.isArray(revision.context)||revision.context.length>20||revision.context.some(item=>
    typeof item==='string'?!text(item,300):!record(item)||!text(item.text,300)||(item.until!==undefined&&!time(item.until))))) throw Error('目标情境格式不正确');
  const context=revision.context??[];
  const summaries=context.filter(item=>record(item)&&item.kind==='goal_summary');
  const summary=summaries.length===1&&summaries[0].until===undefined&&text(summaries[0].text,120)&&!/[\r\n]/.test(summaries[0].text)
    ?summaries[0].text.trim():'';
  const progress=snapshot.latestProgress;
  const latestProgress=record(progress)&&text(progress.text,120)&&!/[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u.test(progress.text)&&absoluteTime(progress.occurredAt)&&
    (progress.validUntil===undefined||absoluteTime(progress.validUntil)&&Date.parse(progress.validUntil)>Date.parse(progress.occurredAt))
    ?{text:progress.text.trim(),occurredAt:progress.occurredAt,...(progress.validUntil?{validUntil:progress.validUntil}:{})}:undefined;
  const seen=new Set();
  const cleanTasks=tasks.map(task=>cleanGoalTask(task,goal.id,seen));
  validateGoalReply({reply:'目标已同步',proposal:{title:revision.title,target:metric?.target??null,
    task:cleanTasks[0]?.content||'通过聊天安排下一步',reason:'已校验的目标状态'}},goal.domain,'');
  const layout=safeAdaptiveLayout({version:1,title:revision.title,summary:'按你的目标持续调整',
    modules:[],tasks:cleanTasks.filter(task=>task.status==='open').slice(0,6).map(task=>({id:task.id,when:task.scheduledAt||'下一步',
      title:'下一步',detail:task.content,state:'planned'})),questions:[],connections:[]},goal.domain);
  if (!layout) throw Error('目标页面校验失败');
  const linkedProgress=snapshot.linkedProgress??[],decisionIssues=snapshot.decisionIssues??[];
  if (!Array.isArray(linkedProgress)||linkedProgress.some(line=>!text(line,300))||!Array.isArray(decisionIssues)||
      decisionIssues.some(issue=>!id(issue?.occurrenceId)||!text(issue.text,100))) throw Error('关联安排格式不正确');
  return {linkedProgress:[...linkedProgress],decisionIssues:decisionIssues.map(({occurrenceId,text})=>({occurrenceId,text})),id:goal.id,domain:goal.domain,status:goal.status,revision:goal.currentRevision,title:revision.title,
    metric:metric??null,context,suggestions:cleanSuggestions(snapshot.suggestions),...(summary?{summary}:{}),...(latestProgress?{latestProgress}:{}),
    tasks:cleanTasks,hasAutomaticTasks:snapshot.hasAutomaticTasks===true,layout,dataSources:safeDataSources(snapshot.dataSources)};
}

function safeMessage(message,item,previous) {
  if (!record(message)||!text(message.id,300)||!(id(message.eventId)||item.payload.presentation==='execution'&&eventId(message.eventId))||!['user','assistant','system'].includes(message.role)||
      !['inbound','outbound'].includes(message.direction)||!version(message.seq)||message.seq<1||
      (message.causationId!==undefined&&!id(message.causationId))||
      (message.userId!==undefined&&message.userId!==item.userId)||
      (item.payload.conversation_id!==undefined&&!id(item.payload.conversation_id))||
      (message.audience!==undefined&&!['conversation','background'].includes(message.audience))||
      (item.payload.audience!==undefined&&(!['conversation','background'].includes(item.payload.audience)||message.audience!==undefined&&message.audience!==item.payload.audience))) throw Error('对话同步格式不正确');
  const recommendation=message.role==='assistant'&&item.goalId&&safeRecommendation(item.payload.recommendation);
  const evidence=resultEvidence(item.payload);
  const clean={id:message.id,publicationSeq:item.seq,eventId:message.eventId,role:message.role,text:message.text,seq:message.seq,
    goalId:item.goalId,conversationId:item.payload.conversation_id??message.causationId??(item.payload.presentation==='execution'?undefined:message.eventId),
    replyToMessageId:message.replyToMessageId,presentation:item.payload.presentation,
    audience:message.audience??item.payload.audience??(item.payload.presentation==='execution'?'background':'conversation'),
    ...(item.goalId&&id(item.taskId)?{taskId:item.taskId}:{}),
    ...(recommendation?{recommendation}:{}),
    notificationEventId:eventId(item.payload.notification?.event_id)&&['recommendation_ready','task_result'].includes(item.payload.notification.kind)
      ?item.payload.notification.event_id:undefined,
    ...(version(item.payload.notification?.revision)?{notificationRevision:item.payload.notification.revision}:{}),
    ...(version(item.payload.task_execution_revision)&&item.payload.task_execution_revision>0?{taskExecutionRevision:item.payload.task_execution_revision}:{}),
    // ATS-216：服务端同步只带图片标记，不带引用与字节；历史气泡据此显示「有图」。
    ...(item.payload.has_image===true?{hasImage:true}:{}),
    ...(evidence?{resultEvidence:evidence}:{}),status:'received'};
  // 发送时间只是显示用的可选字段：用户消息用入队信封的 occurred_at，Agent 回复用落库时间。
  // 缺失或非法就当这条没有时间，不影响气泡本身。
  const sentAt=message.role==='user'?message.occurredAt:message.createdAt;
  if (absoluteTime(sentAt)) clean.sentAt=sentAt;
  const goal=item.goalId?safeWorkspaceGoal(item.payload.snapshot):undefined,task=goal?.tasks.find(task=>task.id===clean.taskId);
  const scopedResult=storedResultBody(clean,goal,task);
  if(!text(message.text,scopedResult?RESULT_TEXT_LIMIT:2000))throw Error('对话同步格式不正确');
  // New servers keep message.text short for pre-upgrade clients. The separate complete body
  // never grants result authority, and cannot enter ordinary chat or another task's cache.
  if(scopedResult&&item.payload.result_text!==undefined) {
    if(!text(item.payload.result_text,RESULT_TEXT_LIMIT)||!wellFormedResultText(item.payload.result_text))throw Error('执行结果正文格式不正确');
    clean.text=item.payload.result_text;
  }
  const presentation=scopedResult?safeResultPresentation(item.payload.result_presentation):null;
  if(presentation)clean.resultPresentation=presentation;
  // A compatibility replay uses today's bounded task snapshot. Retain only the already
  // cached product fields when the original execution can still be identified exactly.
  if(!task&&previous&&item.payload.notification?.kind==='task_result'&&sameCachedExecution(clean,previous,goal)&&
      (item.payload.result_text===undefined||item.payload.result_text===previous.text)) {
    clean.text=previous.text;
    if(previous.resultPresentation)clean.resultPresentation=previous.resultPresentation;
  }
  return clean;
}

// A replay attaches the current task snapshot, whose recent 20 receipts may no longer contain this
// historical result. Preserve host-bound occurrence metadata; current display/notification relevance
// remains stricter and is evaluated separately by taskResultBodyRelevant/taskResultRelevant.
function boundResultMessage(message,goal) {
  return message.role==='assistant'&&message.status==='received'&&message.audience==='background'&&
    goal&&goal.id===message.goalId&&id(message.taskId)&&
    eventId(message.notificationEventId)&&message.notificationEventId===message.eventId&&
    Number.isSafeInteger(message.notificationRevision)&&message.notificationRevision>0&&validResultEvidence(message.resultEvidence);
}
function validExecutionRevision(message) {
  return Number.isSafeInteger(message.taskExecutionRevision)&&message.taskExecutionRevision>0&&
    message.taskExecutionRevision<=message.notificationRevision;
}
function sameCachedExecution(message,previous,goal) {
  if(!boundResultMessage(message,goal)||!validExecutionRevision(message)||!validResultEvidence(previous.resultEvidence)||
      !text(previous.text,RESULT_TEXT_LIMIT)||!wellFormedResultText(previous.text))return false;
  const identity=['id','eventId','seq','goalId','taskId','conversationId','replyToMessageId','role','status','audience','presentation',
    'notificationEventId','notificationRevision','taskExecutionRevision'];
  return identity.every(key=>message[key]===previous[key])&&message.resultEvidence.kind===previous.resultEvidence.kind&&
    message.resultEvidence.id===previous.resultEvidence.id;
}
function storedResultBody(message,goal,task) {
  const e=message.resultEvidence;
  if(!boundResultMessage(message,goal)||!validExecutionRevision(message)||!task||
      task.goalId!==goal.id||task.id!==message.taskId||message.notificationRevision>task.revision)return false;
  if(message.notificationRevision<task.revision)return true;
  return !!task.execution?.records.some(item=>e.kind==='calculation'
      ?item.kind==='calculation'&&item.outcome==='calculated'&&item.calculationReceiptId===e.id
      :item.kind==='research'&&item.outcome==='researched'&&item.recommendationEventId===e.id);
}
const freshResult = value => {
  const age=Date.now()-Date.parse(value);
  return age>=-60_000 && age<=600_000;
};
const eventId = value => typeof value==='string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(value);

function validResult(r) {
  return record(r)&&eventId(r.eventId)&&id(r.goalId)&&(r.taskId==null||id(r.taskId))&&version(r.revision)&&
    (r.kind==='task_completed'?id(r.taskId)&&id(r.occurrenceId)&&r.revision>0:
      ['recommendation_ready','task_result'].includes(r.kind))&&time(r.createdAt)&&(r.evidence===undefined||validResultEvidence(r.evidence));
}

function applicableResult(r,goals) {
  if (!freshResult(r.createdAt)) return false;
  const goal=goals[r.goalId];
  if (goal?.status!=='active') return false;
  return taskResultRelevant(r,goal,goal.tasks.find(t=>t.id===r.taskId));
}

function localResult(item,remote) {
  const n=item.payload.notification;
  if (item.payload.classification_only===true||remote!==false||!record(n)||!id(item.goalId)||!eventId(n.event_id)||
      !['recommendation_ready','task_result','task_completed'].includes(n.kind)||!version(n.revision)||
      (n.kind==='task_completed'&&(item.kind!=='task_updated'||!id(item.taskId)||!id(n.occurrence_id)||
        n.revision<1||n.occurrence_id!==item.payload.occurrence_id))||
      !freshResult(item.createdAt)||(item.taskId!=null&&!id(item.taskId))) return null;
  const evidence=resultEvidence(item.payload);
  return {eventId:n.event_id,kind:n.kind,...(n.kind==='task_completed'?{occurrenceId:n.occurrence_id}:{}),goalId:item.goalId,taskId:item.taskId??undefined,revision:n.revision,createdAt:item.createdAt,...(evidence?{evidence}:{})};
}

// 一套范围规则，页面渲染与等待判定共用（docs/bugfix-goal-prompt.md §7：同一件事的两条读取路径要给同样的结论）。
// 会话归属只认消息自己的 conversationId；目标只决定「这条消息算不算当前可见的目标」——
// 消息自己的 goalId 最直接：服务端在 goal.create 回链时会把会话里的消息改挂到新目标，
// 沿用旧的目标关联会把刚回链的原话判到旧目标上。消息没有 goalId 时才回退到它所属会话的目标关联。
// 不用 message.goalId===activeGoalId 直接筛：本机刚提交、服务端还没回填 goalId 的原话会被误判成不在范围内，
// 于是会话刚被绑定到目标，等待行就提前消失。
function visibleScope(state) {
  const goalsByConversation=new Map();
  for (const message of Object.values(state.messages)) {
    if (message.goalId&&message.conversationId&&!goalsByConversation.has(message.conversationId)) {
      goalsByConversation.set(message.conversationId,message.goalId);
    }
  }
  const activeGoalId=state.activeGoalId??null;
  const conversationId=state.conversationId??null;
  const goalOf=message=>message.goalId??goalsByConversation.get(message.conversationId)??null;
  const inScope=message=>activeGoalId===null
    ?message.conversationId===conversationId
    :goalOf(message)===activeGoalId;
  const visible=message=>message.audience!=='background'&&message.presentation!=='execution';
  return {activeGoalId,conversationId,goalOf,inScope,visible};
}

// 等待态从持久缓存派生，不放在页面的瞬时变量里：同步和重渲染后仍然成立，重启后也能接着显示。
// 入参已经是范围内且可见的消息（见 visibleScope）。只有最新的一条原话还等着答复——
// 更新的原话会取代它（服务端把旧工作判为 conflicted_input），而答复总是落在同一会话里、排在原话之后。
// 本机刚提交、还没有服务端 seq 的原话视为最新。
function latestUserInput(messages) {
  let request;
  for (const message of messages) {
    if (message.role!=='user') continue;
    if (!request) {request=message;continue;}
    const prior=version(request.seq)?request.seq:null,seq=version(message.seq)?message.seq:null;
    // 本机待回显的原话比任何已存记录都新；两条都还没 seq 时按缓存插入顺序取后一条。
    if (prior===null) {if (seq===null) request=message;continue;}
    if (seq===null||seq>=prior) request=message;
  }
  return request;
}

function awaitingReply(request,messages,waitingForDelivery) {
  if (!request||request.status==='failed'||request.status==='rejected') return null;
  // 队列里还在、同步也已报错，是明确的离线待同步，不再声称 Agent 正在回复。
  if (waitingForDelivery(request.eventId)) return null;
  // 没有 seq 说明刚在本机提交，任何已存答复都早于它。
  if (!version(request.seq)) return request;
  const answered=messages.some(message=>message.role==='assistant'&&
    message.conversationId===request.conversationId&&version(message.seq)&&message.seq>request.seq);
  return answered?null:request;
}

export function createEventWorkspace({config,onChange=()=>{},onNotifications,onCompletion,onWorkspaceReset,onResetConfirmed,onGoalDeleted,
  canSync=()=>true,canReset=()=>false,canDelete=()=>false,continuity=false}) {
  if (!id(config?.userId)) throw Error('缺少服务端绑定用户');
  bindEventAuthority(config);
  const key=eventStorageKey(EVENT_WORKSPACE_KEY,config);
  const resetKey=eventStorageKey('along.workspace-reset.pending.v1',config);
  const deleteKey=eventStorageKey('along.goal-delete.pending.v1',config);
  let state=empty(config.userId),flight=null,lastError='',disposed=false;
  let resetFlight=null,deleteFlight=null,boundaryTimer,openedTask,serverOffset=0;
  const taskNow=()=>Date.now()+serverOffset;
  const canRequest=()=>!disposed&&canSync();
  const workspaceVersion=()=>state.workspaceVersion??0;
  const protocol=()=>({workspace_protocol:1,workspace_version:workspaceVersion()});
  // 历史翻页的批次序号与会话号：已落地的批次号用来识别迟到的旧批次响应，
  // 会话号在切换目标时立即作废，用来识别换目标前发出的旧请求。普通历史与自动跟进
  // 是两份独立缓存和独立翻页流，序号分开记，避免一份先落地把另一份的合法响应丢掉。
  let historySession=0;
  const historySeqs={history:0,automaticPage:0},appliedHistorySeq={history:0,automaticPage:0};
  try {
    const saved=JSON.parse(localStorage.getItem(key));
    if (saved?.version===1&&saved.userId===config.userId&&version(saved.cursor)&&record(saved.goals)&&record(saved.messages)) {
      if (saved.workspaceVersion!==undefined&&(!version(saved.workspaceVersion)||!version(saved.workspaceAfterSeq)||
          saved.cursor<saved.workspaceAfterSeq)) throw Error('bad workspace');
      for (const [key,goal] of Object.entries(saved.goals)) {
        if (!record(goal)||key!==goal.id) throw Error('bad cache');
        saved.goals[key]=safeWorkspaceGoal({goal:{...goal,currentRevision:goal.revision},
          revision:{goalId:goal.id,revision:goal.revision,title:goal.title,status:goal.status,metric:goal.metric,context:goal.context},
          latestProgress:goal.latestProgress,linkedProgress:goal.linkedProgress,decisionIssues:goal.decisionIssues,suggestions:goal.suggestions,
          hasAutomaticTasks:goal.hasAutomaticTasks,tasks:goal.tasks.map(task=>({...task,currentRevision:task.revision})),dataSources:goal.dataSources});
      }
      let migratedReceipt=false;
      for (const [key,message] of Object.entries(saved.messages)) {
        if (!record(message)||message.eventId!==key||!['user','assistant','system'].includes(message.role)||
          (message.goalId!==undefined&&!id(message.goalId))) throw Error('bad cache');
        const goal=Object.hasOwn(saved.goals,message.goalId)?saved.goals[message.goalId]:undefined;
        const task=goal?.tasks.find(item=>item.id===message.taskId);
        // A bounded snapshot may omit an acknowledged result's task. Keep its identity for
        // history paging; showing the private body still requires a matching execution record.
        const offPageResult=!task&&boundResultMessage(message,goal)&&
          (message.resultEvidence.kind!=='research'||message.resultEvidence.id===message.eventId)&&
          (message.taskExecutionRevision===undefined||validExecutionRevision(message));
        const completeBody=offPageResult?validExecutionRevision(message):storedResultBody(message,goal,task);
        if (!text(message.text,completeBody?RESULT_TEXT_LIMIT:2000)) {
          if (!task&&(message.taskId!==undefined||message.presentation==='execution')) {
            delete saved.messages[key];
            continue;
          }
          throw Error('bad cache');
        }
        if (message.audience!==undefined&&!['conversation','background'].includes(message.audience)) throw Error('bad cache');
        if (message.recommendation!==undefined) {
          const r=message.role==='assistant'&&message.goalId&&safeRecommendation(message.recommendation);
          if (r) message.recommendation=r; else delete message.recommendation;
        }
        if(message.resultPresentation!==undefined) {
          const presentation=completeBody&&safeResultPresentation(message.resultPresentation);
          if(presentation)message.resultPresentation=presentation;else delete message.resultPresentation;
        }
        if(message.resultEvidence!==undefined&&!validResultEvidence(message.resultEvidence))delete message.resultEvidence;
        if(message.notificationRevision!==undefined&&!version(message.notificationRevision))delete message.notificationRevision;
        if (message.taskId!==undefined&&!task&&!offPageResult) delete message.taskId;
        if (message.conversationId!==undefined&&!id(message.conversationId)) {
          // Older versions used the receipt's own event ID when the sender supplied no conversation.
          if (message.presentation!=='execution'||message.role!=='assistant'||message.status!=='received'||
            !id(message.goalId)||!Object.hasOwn(saved.goals,message.goalId)||message.conversationId!==key||!eventId(key)) throw Error('bad cache');
          delete message.conversationId;
          migratedReceipt=true;
        }
      }
      if (saved.drafts!==undefined&&(!record(saved.drafts)||Object.entries(saved.drafts).some(([scope,value])=>
          !/^(?:goal|conversation):[A-Za-z0-9_-]{1,96}$/.test(scope)||typeof value!=='string'||value.length>800))||
          saved.activeGoalId!==null&&!id(saved.activeGoalId)||saved.conversationId!==null&&!id(saved.conversationId)||
          saved.returnGoalId!==undefined&&saved.returnGoalId!==null&&!id(saved.returnGoalId)||
          saved.pendingAck!==undefined&&(!Array.isArray(saved.pendingAck)||saved.pendingAck.some(seq=>!version(seq)||seq<1||seq>saved.cursor))) throw Error('bad cache');
      saved.notificationResults=Array.isArray(saved.notificationResults)?saved.notificationResults.filter(validResult):[];
      saved.foregroundCompletions=Array.isArray(saved.foregroundCompletions)
        ?saved.foregroundCompletions.filter(r=>validResult(r)&&r.kind==='task_completed'):[];
      saved.notificationReceipts=Array.isArray(saved.notificationReceipts)?saved.notificationReceipts.filter(eventId):[];
      saved.drafts=saved.drafts??{};
      for (const key of ['deletedGoals','deletedConversations']) {
        saved[key]=Array.isArray(saved[key])?saved[key].filter(id):[];
      }
      saved.returnGoalId=saved.returnGoalId??null;
      // 完成事实台账与历史任务分页缓存：坏条目丢弃，不让整份缓存作废。
      saved.completions=completionsOf(saved.completions);
      // An older release removed the envelope before persisting its receipt. Reconcile
      // these orphaned entries against the server before delivering a newly confirmed ID.
      const queuedIds=new Set(pendingEvents(config).map(row=>row.event_id));
      for (const entry of Object.values(saved.completions)) {
        if (entry.outcome==='queued'&&!queuedIds.has(entry.eventId)) delete entry.outcome;
      }
      saved.completedPeriods=Object.fromEntries(Object.entries(record(saved.completedPeriods)?saved.completedPeriods:{})
        .filter(([key,p])=>eventId(key)&&record(p)&&id(p.taskId)&&id(p.goalId)&&text(p.content,120)&&absoluteTime(p.scheduledAt)&&validTimezone(p.timezone)));
      for (const key of ['history','automaticPage']) {
        const page=historyOf(saved[key]);
        if (!page) {delete saved[key];continue;}
        try {
          page.tasks=page.tasks.map(task=>cleanGoalTask({...task,currentRevision:task.revision},page.goalId));
          if (saved.occurrenceContract===1&&page.lifecycleVersion!==1) {
            page.cursor=undefined;
            page.exhausted=false;
          }
          saved[key]=page;
        } catch { delete saved[key]; }
      }
      saved.occurrenceReceipts=Object.fromEntries(Object.entries(record(saved.occurrenceReceipts)?saved.occurrenceReceipts:{})
        .filter(([key,r])=>id(key)&&(version(r)&&r>0||record(r)&&version(r.revision)&&r.revision>0&&
        id(r.goalId)&&id(r.taskId)&&eventId(r.eventId)&&['completed','ignored'].includes(r.choice)&&['accepted','failed'].includes(r.outcome))));
      if (saved.occurrenceReceiptReplayVersion!==1) {
        const ambiguous=Object.values(saved.goals).some(goal=>scheduledTasks(goal.tasks).some(({occurrence:o})=>
          o?.result==='pending'&&saved.occurrenceReceipts[o.id]===o.revision));
        const missingZone=Object.values(saved.goals).some(goal=>goal.tasks.some(task=>legacyTimedActivity(task)&&!task.reminderPlan.timezone));
        if (ambiguous||missingZone) {delete saved.dynamicTasksVersion;saved.dynamicReplayAfter=0;}
        saved.occurrenceReceiptReplayVersion=1;
      }
      if (saved.dynamicTasksVersion!==1&&(!version(saved.dynamicReplayAfter)||saved.dynamicReplayAfter>saved.cursor)) saved.dynamicReplayAfter=0;
      saved.suggestionReceipts=Object.fromEntries(Object.entries(record(saved.suggestionReceipts)?saved.suggestionReceipts:{})
        .filter(([key,revision])=>id(key)&&version(revision)&&revision>0));
      if (saved.recommendationsVersion!==1&&(!version(saved.recommendationReplayAfter)||saved.recommendationReplayAfter>saved.cursor)) saved.recommendationReplayAfter=0;
      if (saved.conversationVersion!==1&&(!version(saved.conversationReplayAfter)||saved.conversationReplayAfter>saved.cursor)) saved.conversationReplayAfter=0;
      if (saved.taskCapabilityVersion!==1&&(!version(saved.taskCapabilityReplayAfter)||saved.taskCapabilityReplayAfter>saved.cursor)) saved.taskCapabilityReplayAfter=0;
      // Reload old result bodies once to bind their actual outbox publications to seen receipts.
      if (saved.resultPublicationVersion!==1) {
        if (Object.values(saved.messages).some(message=>(message.recommendation||message.resultEvidence)&&
            (!version(message.publicationSeq)||message.publicationSeq<1))) {
          delete saved.resultPresentationVersion;
          saved.resultPresentationReplayAfter=0;
        }
        saved.resultPublicationVersion=1;
      }
      if (saved.resultPresentationVersion!==1&&(!version(saved.resultPresentationReplayAfter)||saved.resultPresentationReplayAfter>saved.cursor)) saved.resultPresentationReplayAfter=0;
      if (saved.goalProgressVersion!==1&&(!version(saved.goalProgressReplayAfter)||saved.goalProgressReplayAfter>saved.cursor)) saved.goalProgressReplayAfter=0;
      if (saved.executionVersion!==2) {
        if(saved.executionReplayVersion!==2||!version(saved.executionReplayAfter)||saved.executionReplayAfter>saved.cursor)saved.executionReplayAfter=0;
        saved.executionReplayVersion=2;
      }
      if (saved.dataSourcesVersion!==1&&(!version(saved.dataSourcesReplayAfter)||saved.dataSourcesReplayAfter>saved.cursor)) saved.dataSourcesReplayAfter=0;
      state=saved;
      if (migratedReceipt) {
        try { localStorage.setItem(key,JSON.stringify(saved)); } catch { /* Keep the validated goals available offline. */ }
      }
    }
  } catch { /* A damaged cache is rebuilt from the durable server outbox. */ }
  // Old v1 caches did not record an explicit composer selection. Preserve actual unbound messages/drafts.
  function restoreSelection(next) {
    const selected=next.goals[next.activeGoalId];
    if (!isActiveGoal(next,next.returnGoalId)) next.returnGoalId=null;
    if (selected?.status==='active') return;
    // A removed selection may keep a truly unbound conversation, never a root of an old goal.
    if (next.activeGoalId!=null && conversationGoal(next)!==null) next.conversationId=null;
    if (next.composing===undefined) {
      const conversation=next.conversationId;
      next.composing=!selected && (Boolean(next.drafts?.[`conversation:${conversation??'new'}`]) ||
        Boolean(conversation && Object.values(next.messages).some(m=>m.conversationId===conversation&&!m.goalId) &&
          !Object.values(next.messages).some(m=>m.conversationId===conversation&&m.goalId)));
    }
    if (next.composing) {next.activeGoalId=null;return;}
    const last=next.goals[next.returnGoalId];
    const candidate=last?.status==='active'?last:Object.values(next.goals).find(g=>g.status==='active');
    next.activeGoalId=candidate?.id??null;
    next.returnGoalId=candidate?.id??null;
  }
  restoreSelection(state);
  // Old caches left terminal chat receipts only in the bounded diagnostics list.
  const failures=readEventFailures(config);
  if (Array.isArray(failures)) {
    saveChatStatuses(failures.filter(row=>row?.status==='rejected'||row?.status==='conflict')
      .map(row=>[row.event_id,'rejected']));
  }
  function save(next) {
    if (disposed) throw Error('连接已切换');
    restoreSelection(next);
    localStorage.setItem(key,JSON.stringify(next));
    state=next;
  }
  function adoptWorkspace(workspace) {
    if (workspace===undefined&&!workspaceVersion()&&!canReset()) return true;
    if (!record(workspace)||!version(workspace.version)||!version(workspace.afterSeq)||
        (workspace.version===0)!==(workspace.afterSeq===0)) throw Error('工作区同步格式不正确');
    if (workspace.version<workspaceVersion()) return false;
    if (workspace.version===workspaceVersion()) {
      if (workspace.afterSeq!==(state.workspaceAfterSeq??0)) throw Error('工作区起点不一致');
      return true;
    }
    if (workspace.afterSeq<=state.cursor) throw Error('工作区起点无效');
    save({...empty(config.userId),workspaceVersion:workspace.version,workspaceAfterSeq:workspace.afterSeq,cursor:workspace.afterSeq,composing:false});
    historySession++;openedTask=undefined;clearTimeout(boundaryTimer);
    discardPreviousWorkspaceEvents(config,workspace.version);
    if (pendingGoalDelete()?.workspace_version<workspace.version) localStorage.removeItem(deleteKey);
    onWorkspaceReset?.();
    onChange();
    return true;
  }

  function pendingReset() {
    const saved=readStored(resetKey,null);
    return saved&&saved.bindingScopeId===config.bindingScopeId&&id(saved.request_id)&&version(saved.workspace_version)?saved:null;
  }

  async function resetWorkspace(expectedVersion) {
    if (!canRequest()||!canReset()) throw Error('连接 Along 后重试');
    if (resetFlight) return resetFlight;
    let request=pendingReset();
    if (!request) {
      if (expectedVersion!==workspaceVersion()) throw Error('工作区已更新，请重新确认');
      request={request_id:newEventId(),workspace_version:expectedVersion,bindingScopeId:config.bindingScopeId};
      localStorage.setItem(resetKey,JSON.stringify(request));
    }
    const {request_id,workspace_version}=request;
    resetFlight=(async()=>{
      try {
        const result=await agentCall(config,'/workspace/reset',{request_id,workspace_version});
        if (!canRequest()) return false;
        if (result?.request_id!==request_id||result.workspace?.version!==workspace_version+1) throw Error('重置回执不匹配');
        adoptWorkspace(result.workspace);
        localStorage.removeItem(resetKey);
        onResetConfirmed?.();
        onChange();
        return true;
      } catch(error) {
        if (canRequest()&&[400,401,403,409,426].includes(error?.status)) {
          localStorage.removeItem(resetKey);
          onChange();
        }
        throw error;
      } finally {resetFlight=null;}
    })();
    return resetFlight;
  }

  const goalDeleted=goalId=>state.deletedGoals?.includes(goalId)===true;
  const conversationDeleted=conversationId=>state.deletedConversations?.includes(conversationId)===true;

  function pruneDeletedQueue() {
    for (const {envelope,event_id} of pendingEvents(config)) {
      if (goalDeleted(envelope.goal_id)||conversationDeleted(envelope.causation_id)) dropQueuedEvent(config,event_id);
    }
  }

  function removeGoal(next,goalId,conversationId) {
    next.deletedGoals=[...new Set([...(next.deletedGoals??[]),goalId])];
    const roots=new Set([...(next.deletedConversations??[]),...(conversationId?[conversationId]:[])]);
    for (const message of Object.values(next.messages)) {
      if (message.goalId===goalId&&message.conversationId) roots.add(message.conversationId);
    }
    next.deletedConversations=[...roots];
    for (const [key,message] of Object.entries(next.messages)) {
      if (message.goalId===goalId||(!message.goalId&&roots.has(message.conversationId))) delete next.messages[key];
    }
    for (const root of roots) delete next.drafts[`conversation:${root}`];
    delete next.drafts[`goal:${goalId}`];
    delete next.goals[goalId];
    if (roots.has(next.conversationId)) next.conversationId=null;
    if (next.feedbackContext?.goalId===goalId) delete next.feedbackContext;
    for (const key of ['history','automaticPage']) if (next[key]?.goalId===goalId) delete next[key];
    if (next.completions) {
      for (const [key,entry] of Object.entries(next.completions)) if (entry.goalId===goalId) delete next.completions[key];
    }
    for (const [key,p] of Object.entries(next.completedPeriods??{})) if (p.goalId===goalId) delete next.completedPeriods[key];
    for (const [occId,r] of Object.entries(next.occurrenceReceipts??{})) if (r.goalId===goalId) delete next.occurrenceReceipts[occId];
    for (const key of ['notificationResults','foregroundCompletions']) {
      if (next[key]) next[key]=next[key].filter(row=>row.goalId!==goalId);
    }
  }

  function commitGoalDeletions(next) {
    const previousSelection=state.activeGoalId;
    const removed=(next.deletedGoals??[]).filter(goalId=>!goalDeleted(goalId));
    const addedRoots=(next.deletedConversations?.length??0)>(state.deletedConversations?.length??0);
    save(next);
    if (removed.length||addedRoots) pruneDeletedQueue();
    if (removed.length) {
      if (removed.includes(previousSelection)) historySession++;
      if (removed.includes(openedTask?.goalId)) openedTask=undefined;
      for (const goalId of removed) onGoalDeleted?.(goalId,goalId===previousSelection);
    }
  }

  function pendingGoalDelete() {
    const saved=readStored(deleteKey,null);
    return saved&&saved.bindingScopeId===config.bindingScopeId&&id(saved.request_id)&&id(saved.goal_id)&&version(saved.workspace_version)?saved:null;
  }

  async function deleteGoal(goalId,expectedVersion) {
    if (!canRequest()||!canDelete()) throw Error('连接 Along 后重试');
    let request=pendingGoalDelete();
    if (request && request.goal_id!==goalId) throw Error('请先确认上一次删除的结果');
    if (deleteFlight) return deleteFlight;
    if (!request) {
      if (expectedVersion!==workspaceVersion()||!isActiveGoal(state,goalId)) throw Error('目标已更新，请重新确认');
      request={goal_id:goalId,request_id:newEventId(),workspace_version:expectedVersion,bindingScopeId:config.bindingScopeId};
      localStorage.setItem(deleteKey,JSON.stringify(request));
    }
    const {goal_id,request_id,workspace_version}=request;
    deleteFlight=(async()=>{
      try {
        const result=await agentCall(config,'/goals/delete',{goal_id,request_id,workspace_version});
        if (!canRequest()) return false;
        if (result?.goal_id!==goal_id||result.request_id!==request_id||result.workspace_version!==workspace_version||
          (result.conversation_id!==undefined&&!id(result.conversation_id))) throw Error('删除回执不匹配');
        if (workspaceVersion()===workspace_version) {
          const next=structuredClone(state);
          removeGoal(next,goal_id,result.conversation_id);
          commitGoalDeletions(next);
        }
        localStorage.removeItem(deleteKey);
        onChange();
        return true;
      } catch (error) {
        if (canRequest()&&[400,401,403,404,409,426].includes(error?.status)) {
          localStorage.removeItem(deleteKey);
          onChange();
        }
        throw error;
      } finally {deleteFlight=null;}
    })();
    return deleteFlight;
  }

  function recoverPending() {
    const next=structuredClone(state);
    for (const {envelope} of pendingEvents(config)) {
      if (envelope.event_type!=='along.user_message'||(envelope.workspace_version??0)!==workspaceVersion()) continue;
      if (goalDeleted(envelope.goal_id)||conversationDeleted(envelope.causation_id)) continue;
      // 待发的原话按入队时间参与时间分割线；队列里还在，就可以按同一 eventId 补回这个时间。
      const sentAt=absoluteTime(envelope.occurred_at)?envelope.occurred_at:undefined;
      const cached=next.messages[envelope.event_id];
      if (!cached) next.messages[envelope.event_id]={eventId:envelope.event_id,role:'user',text:envelope.payload.text,
        goalId:envelope.goal_id,conversationId:envelope.causation_id??envelope.event_id,status:'pending',
        // 待发恢复沿用入队信封里的引用标记：重启后气泡仍显示这条带图。
        ...(envelope.payload.attachment_id?{hasImage:true}:{}),...(sentAt?{sentAt}:{})};
      else if (sentAt&&!cached.sentAt) next.messages[envelope.event_id]={...cached,sentAt};
    }
    return next;
  }
  let continuityCurrent=false,continuityStatus='unknown';
  function view() {
    const next=recoverPending(),failures=readEventFailures(config),pending=new Set(pendingEvents(config).map(item=>item.event_id));
    const messages=Object.values(next.messages).map(message=>({...message,
      status:message.status==='rejected'||failures.some(item=>item.event_id===message.eventId)?'rejected':pending.has(message.eventId)?'pending':message.status}));
    // 范围只有一份，页面渲染与等待判定共用（visibleScope）。
    const scope=visibleScope(next);
    const scopedMessages=messages.filter(scope.inScope);
    const visibleMessages=scopedMessages.filter(scope.visible);
    const continuity=cleanContinuity(next.continuity);
    continuity.results=continuity.results.filter(r=>{
      if (!isActiveGoal(next,r.goal_id)||taskById(r.goal_id,r.task_id)?.status==='cancelled') return false;
      const message=messages.find(m=>m.eventId===r.event_id||m.notificationEventId===r.event_id);
      return !message?.recommendation?.validUntil||Date.parse(message.recommendation.validUntil)>taskNow();
    });
    const latest=latestUserInput(visibleMessages);
    const waiting=awaitingReply(latest,visibleMessages,eventId=>pending.has(eventId)&&(next.messages[eventId]?.status==='retry'||lastError||!canRequest()));
    const execution=continuityCurrent&&canRequest()&&latest?.status==='received'&&continuity.requests.find(r=>r.event_id===latest.eventId&&
      (!latest.goalId||r.goal_id===latest.goalId)&&r.conversation_id===latest.conversationId);
    const temporarilyUnavailable=latest?.status==='received'&&!execution&&
      (!canRequest()||continuityStatus==='unavailable'||continuity.requests.some(r=>r.event_id===latest.eventId));
    return {...next,continuity,continuityStatus,execution,temporarilyUnavailable,draftScope:draftScope(next),error:lastError,messages,scopedMessages,visibleMessages,
      awaiting:execution&&!['queued','running','waiting'].includes(execution.state)?null:waiting};
  }
  function draftScope(value=state) {
    const conversationScope = `conversation:${value.conversationId??'new'}`;
    if (!value.activeGoalId) return conversationScope;
    // A follow-up typed before binding still belongs to that conversation. Resolve it through
    // persisted messages even after navigating away; keep an older goal draft separate.
    const drafts = value.drafts??{};
    const boundScope = [conversationScope, ...Object.keys(drafts).reverse()].find(scope =>
      scope.startsWith('conversation:') && drafts[scope] &&
      conversationGoal(value, scope.slice('conversation:'.length)) === value.activeGoalId);
    return boundScope??`goal:${value.activeGoalId}`;
  }
  function draft() { return state.drafts?.[draftScope()]??''; }
  function setDraft(value) {
    const clean=typeof value==='string'?value.slice(0,800):'';
    const drafts={...state.drafts};
    if (clean) drafts[draftScope()]=clean;
    else delete drafts[draftScope()];
    save({...state,drafts,composing:state.activeGoalId?state.composing:true});
  }
  function select(goalId) {
    if (goalId!==null&&!isActiveGoal(state,goalId)) return;
    // 换了目标：旧的分页会话立即作废，在途的旧响应回来时不得再写入任何状态。
    if (goalId!==state.activeGoalId) historySession+=1;
    const returnGoalId=goalId===null
      ? (state.goals[state.activeGoalId]?.status==='active'?state.activeGoalId:state.returnGoalId)
      : goalId;
    // Reopening "new goal" resumes an unbound conversation. This preserves both its durable
    // messages and any follow-up draft written after the first send. Once the server binds that
    // conversation to a goal, the next "new goal" starts from a clean conversation instead.
    const conversationId=goalId===null&&conversationGoal(state)?null:state.conversationId;
    save({...state,activeGoalId:goalId,conversationId,returnGoalId,composing:goalId===null});onChange();
  }
  function leaveConversation() {
    const returnGoalId=state.goals[state.returnGoalId]?.status==='active'?state.returnGoalId:null;
    // Keep conversationId and its durable outbox intact. A late Agent result must stay bound to
    // this conversation, while the goal the user returned to remains the visible selection.
    const next={...state,activeGoalId:returnGoalId,returnGoalId,composing:false};
    restoreSelection(next);save(next);onChange();
    return next.activeGoalId;
  }
  /**
   * 尚未了结的完成反馈：同一个任务不重复提交（服务端按事件号幂等，重复提交也不会累加执行次数）。
   *
   * 依据是**这条完成事实自己的回执**（台账里的 outcome），不是本地失败台账：失败台账有 50 条上限，
   * 别的任务失败得多了会把这条挤掉，那时「没在失败台账里」不再等于「被受理过」。
   *
   * - failed（终态拒收）：了结，任务回到可完成状态，用户可以重试。
   * - unknown（服务端快照说这项任务还没完成）：结果不明，保持可重试，也不再反复回放。
   * - accepted（明确受理）：已收下，快照确认前不重复提交。
   * - queued / 旧缓存里没有回执的条目：只有它真的还在待发队列里才算待处理——队列里存着
   *   原始信封与原事件号，重投时沿用它。没有受理证据就不当已受理，宁可让用户重试。
   */
  function pendingTaskCompletions() {
    const ids=new Set();
    const queued=new Set(pendingEvents(config).map(item=>item.event_id));
    for (const {envelope} of pendingEvents(config)) {
      if (envelope?.kind==='task.completed'&&!envelope.payload?.occurrence_id&&typeof envelope.task_id==='string') ids.add(envelope.task_id);
    }
    for (const [taskId,entry] of Object.entries(completionsOf(state.completions))) {
      if (entry.outcome==='failed'||entry.outcome==='unknown') continue;
      if (entry.outcome==='accepted'||entry.outcome==='unconfirmed') {ids.add(taskId);continue;}
      if (queued.has(entry.eventId)) ids.add(taskId);
    }
    return ids;
  }
  /**
   * 服务端已受理的完成事实：台账里这条完成事实的终态回执是 accepted。
   *
   * 服务端受理了完成事实，这条任务就不再是「待完成」——即便这一版服务端不为完成事实
   * 补发带目标快照的同步项（那样客户端永远等不到新快照，任务会一直挂在当前列表里）。
   * 服务端补发了快照时，这条任务在快照里已经是 done，两者口径一致。
   *
   * 判据是**受理这件事本身**（回执），不是「没被拒收」：没有受理证据的条目（被拒收的旧条目、
   * 更早的客户端写的、只有诊断记录没有回执的）一律不算已受理——宁可让用户重试，也不要把
   * 一项没做完的任务凭空藏起来。
   */
  function acceptedTaskCompletions() {
    const ids=new Set();
    for (const [taskId,entry] of Object.entries(completionsOf(state.completions))) {
      if (entry.outcome==='accepted') ids.add(taskId);
    }
    return ids;
  }
  // The queue is the durable local intent. Only an explicit reply creates a terminal receipt.
  function taskFeedback(task,queue=pendingEvents(config)) {
    const o=task.occurrence;
    if (task.status!=='open'||o&&o.result!=='pending'&&o.result!=='unconfirmed') return;
    const entry=o?state.occurrenceReceipts?.[o.id]:state.completions?.[task.id];
    const matches=o
      ?entry?.revision===o.revision&&entry.taskId===task.id&&entry.goalId===task.goalId
      :entry?.goalId===task.goalId&&(!entry.scheduledAt||entry.scheduledAt===task.scheduledAt);
    if (o&&entry===o.revision) return {choice:'recorded',outcome:'accepted'};
    if (matches&&entry.outcome==='accepted') return {choice:entry.choice??'completed',outcome:'accepted'};
    const row=queue.find(({envelope:e})=>e?.goal_id===task.goalId&&e.task_id===task.id&&e.payload&&
      (e.workspace_version??0)===workspaceVersion()&&
      (e.kind==='task.completed'||e.kind==='task.ignored')&&
      (o?e.payload.occurrence_id===o.id&&e.payload.expected_revision===o.revision:!e.payload.occurrence_id&&
        (!entry?.scheduledAt||entry.scheduledAt===task.scheduledAt)));
    if (row) return {choice:row.envelope.kind.slice(5),outcome:'queued'};
    if (matches&&!o&&[undefined,'queued','unknown'].includes(entry.outcome)) return {choice:'completed',outcome:'unknown'};
    if (matches&&entry.outcome==='failed') return {choice:entry.choice??'completed',outcome:'failed'};
  }
  function pendingOccurrence(o) {
    const task=taskById(state.activeGoalId,o.taskId,o.id);
    const feedback=task&&taskFeedback(task);
    return feedback?.outcome==='accepted'||feedback?.outcome==='queued';
  }
  function feedbackHistory(task,queue) {
    const feedback=taskFeedback(task,queue);
    return feedback?.outcome==='accepted'||feedback?.outcome==='queued';
  }
  function occurrenceFailure(eventId) {
    const failure=readEventFailures(config).find(row=>row.event_id===eventId);
    if (!failure) return '';
    return ({suggestion_changed:'建议已更新，请重新选择',suggestion_target_changed:'安排已变化，请重新选择',suggestion_expired_or_replaced:'建议已到期或已被替换',occurrence_scope_changed:'安排归属已更新',occurrence_changed:'本次安排已更新，请重新选择',
      occurrence_action_closed:'本次操作窗口已关闭',workspace_version_changed:'工作区已更新'})[failure.reason]??'本次操作未受理';
  }
  function pendingSuggestion(s) {
    return pendingEvents(config).some(row=>row.envelope?.payload?.suggestion_id===s.id&&row.envelope.payload.suggestion_version===s.version)||
      state.suggestionReceipts?.[s.id]===s.version;
  }
  async function actOnSuggestion(id,version,choice,option) {
    const goal=state.goals[state.activeGoalId],s=goal?.suggestions.find(item=>item.id===id&&item.version===version);
    if (!s||Date.parse(s.expiresAt)<=taskNow()||pendingSuggestion(s)||!['accepted','ignored'].includes(choice)||
        (choice==='accepted'?!s.options.some(o=>o.id===option):option!==undefined)) throw Error('建议已更新，请重新选择');
    // 显示和提交共用一套条件，以免旧卡仍能提交已失效的选择。
    if (!suggestionActionOpen(goal,s,taskNow())) throw Error('当前不在建议的操作时间内');
    const kind='suggestion.'+choice;
    const receipt=await queueEvent(config,{event_type:'along.message',kind,goal_id:goal.id,task_id:s.sourceTaskId,
      occurred_at:new Date().toISOString(),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,workspace_version:workspaceVersion()||undefined,
      payload:{event_type:'along.message',kind,task_id:s.sourceTaskId,suggestion_id:id,suggestion_version:version,...(option?{option_id:option}:{})}},{send:false});
    if(!receipt.ok) throw Error(receipt.reason);
    onChange();
    return receipt.event_id;
  }
  async function actOnOccurrence(taskId,occurrenceId,revision,action) {
    const goalId=state.activeGoalId, task=taskById(goalId,taskId,occurrenceId), o=task?.occurrence;
    if (!o||o.id!==occurrenceId||o.revision!==revision||task.status!=='open'||task.trigger?.actor!=='user'||
        !occurrenceActions(o,taskNow()).includes(action)) throw Error('本次安排已更新，请重新选择');
    if (taskConditionsPending(task,state.goals[goalId].tasks)) throw Error('等待前置任务完成或其他条件满足');
    if (pendingOccurrence(o)) throw Error('本次操作正在提交');
    const kind='task.'+action;
    const receipt=await queueEvent(config,{event_type:'along.message',kind,goal_id:goalId,task_id:taskId,
      occurred_at:new Date().toISOString(),timezone:o.timezone,workspace_version:workspaceVersion()||undefined,
      payload:{event_type:'along.message',kind,task_id:taskId,occurrence_id:o.id,expected_revision:revision}},{send:false});
    if (!receipt.ok) throw Error(receipt.reason);
    onChange();
    return receipt.event_id;
  }
  /**
   * 提交一次完成事实：组装既有 `task.completed` 信封并入队（发送由随后的 sync 完成）。
   * 状态只来自服务端快照——这里不改任何任务状态，任务是否完成由服务端回执后的同步结果决定。
   */
  async function completeTask(taskId) {
    const generation=workspaceVersion();
    const goalId=state.activeGoalId, goal=goalId?state.goals[goalId]:undefined;
    const task=goal?.tasks.find(item=>item.id===taskId);
    if (!goal||!task||task.occurrence||task.status!=='open'||task.trigger?.actor==='agent') throw Error('该任务当前不可完成');
    if (historicalTask(task,taskNow())) throw Error('本次操作窗口已关闭');
    if (taskConditionsPending(task,goal.tasks)) throw Error('等待前置任务完成或其他条件满足');
    if (pendingTaskCompletions().has(taskId)) throw Error('完成反馈已提交');
    const completedAt=new Date().toISOString();
    const assembled=assembleEnvelope({event_type:'along.message',kind:'task.completed',occurred_at:completedAt,
      timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai',
      goal_id:goal.id,task_id:task.id,workspace_version:generation||undefined,
      payload:{event_type:'along.message',kind:'task.completed',task_id:task.id,completed_at:completedAt}});
    if (!assembled.ok) throw Error(assembled.reason);
    const receipt=await queueEvent(config,assembled.envelope,{send:false});
    if (!receipt.ok) throw Error(receipt.reason);
    if (disposed||generation!==workspaceVersion()||goalDeleted(goalId)) return receipt.event_id;
    // 普通任务：提交后等服务端快照确认（完成或版本前进）。同步故障期间不重复提交，
    // 旧周期任务同时记录当前排程的绝对时刻，下一期排程不会借用本期回执。
    const completions={...completionsOf(state.completions)};
    // 原本没核对过的任务：台账继续记着那条旧事实（服务端可能已经收过），用户这次提交的
    // 换了事件号，在核对完成前不送达——先送会被服务端记成第二次完成。
    const previous=completions[taskId];
    const wasUnconfirmed=previous!==undefined&&(previous.outcome===undefined||previous.outcome==='unconfirmed');
    completions[taskId]=wasUnconfirmed
      ? {...previous,outcome:'unconfirmed'}
      : {eventId:receipt.event_id,goalId,revision:task.revision,outcome:'queued',...(recurringPlan(task)&&task.scheduledAt?{scheduledAt:task.scheduledAt}:{})};
    try { save({...state,completions}); } catch { state={...state,completions}; }
    onChange();
    return receipt.event_id;
  }
  /**
   * 历史任务按需翻页：目标快照只带最近 200 条任务，更早的按页取回，不放大每次同步的快照。
   * 返回本次新增的任务数与是否已到尽头。
   */
  async function loadHistoryPage(automatic=false) {
    if (automatic&&state.occurrenceContract!==1) return {added:0,exhausted:true};
    const cacheKey=automatic?'automaticPage':'history';
    const goalId=state.activeGoalId, goal=goalId?state.goals[goalId]:undefined;
    if (!goalId||!goal) throw Error('没有选中目标');
    const history=historyOf(state[cacheKey]);
    const current=history&&history.goalId===goalId?history:{tasks:[],cursor:undefined,exhausted:false};
    if (current.exhausted) return {added:0,exhausted:true};
    if (!canRequest()) throw Error('Along 服务尚未确认可用');
    // 记住发起请求时的那一批（游标）、序号与会话：响应只能写回同一目标、同一批次、同一会话。
    const batch=current.cursor, seq=++historySeqs[cacheKey], session=historySession;
    const page=await agentCall(config,'/sync',{after_seq:state.cursor,limit:1,conversation_version:1,...protocol(),
      tasks_page:{goal_id:goalId,...(automatic?{actor:'agent',status:'open'}:{status:'done',...(state.occurrenceContract===1?{history:true}:{})}),limit:50,...(current.cursor?{cursor:current.cursor}:{})}});
    // 迟到的响应（换了目标导致会话作废、期间换了目标、同目标已翻到别的批次，或已有更新的批次落地）直接丢弃：
    // 它不得改写当前目标的卡片、游标与「加载更早的任务」收口状态。收口值取当前真实状态，避免
    // 调用方把被丢弃的响应误当成已翻到尽头。
    if (!canRequest()||session!==historySession) return {added:0,exhausted:true};
    if (state.activeGoalId!==goalId) return {added:0,exhausted:true};
    if (seq<=appliedHistorySeq[cacheKey]) return {added:0,exhausted:historyExhausted(automatic)};
    const latest=historyOf(state[cacheKey]);
    const entry=latest&&latest.goalId===goalId?latest:undefined;
    if ((entry?.cursor??undefined)!==batch) return {added:0,exhausted:historyExhausted(automatic)};
    const tasksPage=record(page)?page.tasks_page:undefined;
    if (!record(tasksPage)||!Array.isArray(tasksPage.items)) throw Error('历史任务同步格式不正确');
    // 与目标快照同一套任务校验（同一目标、同一字段口径），标题与指标不重复信任远端。
    const pageTasks=safeTaskPage(tasksPage.items,goal);
    appliedHistorySeq[cacheKey]=seq;
    const cursor=typeof tasksPage.nextCursor==='string'&&tasksPage.nextCursor.length>0?tasksPage.nextCursor:undefined;
    // 已经看得见的（快照里的已完成任务 + 已翻过的页）不算新增：翻页要一直翻到出现新的历史任务为止。
    const keyFor=automatic?task=>task.id:taskKey;
    const revisionFor=task=>task.occurrence?.revision??task.revision;
    const snapshot=automatic?state.goals[goalId].tasks:scheduledTasks(state.goals[goalId].tasks).filter(task=>historicalTask(task,taskNow()));
    const visible=new Set(snapshot.map(keyFor));
    const tasks=new Map((entry?.tasks??[]).map(task=>[keyFor(task),task]));
    let added=0;
    for (const task of pageTasks) {
      const key=keyFor(task),previous=tasks.get(key);
      if (visible.has(key)||previous&&revisionFor(previous)>=revisionFor(task)||automatic&&!activeAgentTask(task)) continue;
      tasks.set(key,task);
      added++;
    }
    const next={...state,[cacheKey]:{goalId,tasks:[...tasks.values()],cursor,exhausted:cursor===undefined,lifecycleVersion:1,...(automatic?{}:{includesAgent:true})}};
    try { save(next); } catch { state=next; }
    onChange();
    return {added,exhausted:cursor===undefined};
  }
  /** 历史任务列表：快照、历史分页及旧版已缓存的 Agent 完成记录（按任务或期次去重）。 */
  function historyTasks() {
    const goal=state.activeGoalId?state.goals[state.activeGoalId]:undefined;
    if (!goal) return [];
    const snapshot=scheduledTasks(goal.tasks);
    const queue=pendingEvents(config);
    const ended=task=>historicalTask(task,taskNow())||feedbackHistory(task,queue);
    const base=snapshot.filter(ended);
    const history=historyOf(state.history);
    const automatic=state.automaticPage?.goalId===goal.id?state.automaticPage.tasks:[];
    const legacy=automatic.filter(task=>historicalTask(task,taskNow()));
    const reopened=new Map(automatic.filter(activeAgentTask).map(task=>[task.id,task.revision]));
    const seen=new Set(snapshot.map(taskKey));
    for (const task of [...(history?.goalId===goal.id?history.tasks:[]),...legacy]) {
      const key=taskKey(task);
      if (seen.has(key)||!ended(task)||!task.occurrence&&reopened.get(task.id)>task.revision) continue;
      seen.add(key);
      base.push(task);
    }
    // Legacy repeating tasks had no occurrence ID. An accepted event identifies the past
    // period even after sync reschedules the open parent task.
    for (const [eventId,p] of Object.entries(state.completedPeriods??{})) {
      if (p.goalId!==goal.id||base.some(t=>t.id===p.taskId&&(t.occurrence?.arrangement.scheduled_at??t.scheduledAt)===p.scheduledAt)) continue;
      base.push({id:p.taskId,goalId:p.goalId,content:p.content,status:'done',scheduledAt:p.scheduledAt,periodEventId:eventId,
        reminderPlan:{timezone:p.timezone}});
    }
    return base;
  }
  /** 历史任务是否已翻到尽头（没翻过时保守当作还有更早的，翻页确认后才收口）。 */
  function historyExhausted(automatic=false) {
    const goal=state.activeGoalId?state.goals[state.activeGoalId]:undefined;
    if (!goal||(automatic&&state.occurrenceContract!==1)) return true;
    const history=historyOf(automatic?state.automaticPage:state.history);
    if (!history||history.goalId!==goal.id) return false;
    return history.exhausted;
  }
  /**
   * 某个目标的某个任务：先看目标快照，再看按需翻页取回的那部分。
   * 分页加载出来的历史卡片因此也能打开自己的详情。
   */
  function automaticTasks() {
    const goal=state.goals[state.activeGoalId];
    if (!goal) return [];
    const cached=historyOf(state.automaticPage);
    const base=goal.tasks;
    const seen=new Set(base.map(t=>t.id));
    const other=cached?.goalId===goal.id?cached.tasks:[];
    const history=state.history?.goalId===goal.id?state.history.tasks:[];
    const completed=new Map(history.filter(task=>!task.occurrence&&historicalTask(task,taskNow())).map(task=>[task.id,task.revision]));
    return [...base,...other.filter(task=>!seen.has(task.id)&&!(completed.get(task.id)>=task.revision))]
      .filter(task=>task.goalId===goal.id&&activeAgentTask(task));
  }
  async function loadNotificationTask(goalId,taskId,occurrenceId,lookup,current) {
    if (!id(taskId)||occurrenceId!==undefined&&!id(occurrenceId)) return;
    const generation=workspaceVersion();
    const usable=()=>current()&&canRequest()&&generation===workspaceVersion()&&isActiveGoal(state,goalId);
    // Only a notification tap scans older tasks. Resume at its cursor on the next native
    // reconciliation so a large goal cannot tie up foreground sync in a single pass.
    for (let pages=0;pages<3&&usable()&&!lookup.exhausted;pages++) {
      const filter=occurrenceId===undefined?{limit:200,...(lookup.cursor?{cursor:lookup.cursor}:{})}:{task_id:taskId,occurrence_id:occurrenceId};
      const page=await agentCall(config,'/sync',{after_seq:state.cursor,limit:1,...protocol(),tasks_page:{goal_id:goalId,...filter}});
      if (!usable()||generation!==(page.workspace?.version??0)) return;
      const tasks=safeTaskPage(page.tasks_page?.items,state.goals[goalId]);
      const found=tasks.find(task=>task.id===taskId&&(occurrenceId===undefined||task.occurrence?.id===occurrenceId));
      if (found) {openedTask=found;return found;}
      const cursor=page.tasks_page.nextCursor;
      lookup.exhausted=occurrenceId!==undefined||typeof cursor!=='string'||!cursor||lookup.seen.has(cursor);
      if (!lookup.exhausted) {lookup.cursor=cursor;lookup.seen.add(cursor);}
    }
  }
  function taskById(goalId,taskId,occurrenceId) {
    const goal=goalId?state.goals[goalId]:undefined;
    if (!goal||!id(taskId)) return undefined;
    if (occurrenceId!==undefined) {
      const matches=task=>task.id===taskId&&task.occurrence?.id===occurrenceId;
      return scheduledTasks(goal.tasks).find(matches)??(state.history?.goalId===goalId?state.history.tasks.find(matches):undefined)??(openedTask?.goalId===goalId && matches(openedTask)?openedTask:undefined);
    }
    const found=goal.tasks.find(task=>task.id===taskId);
    if (found) return found;
    const automatic=historyOf(state.automaticPage);
    const paged=automatic?.goalId===goalId?automatic.tasks.find(task=>task.id===taskId&&task.goalId===goalId):undefined;
    const history=historyOf(state.history);
    const historical=history?.goalId===goalId?history.tasks.find(task=>task.id===taskId):undefined;
    const cached=paged&&(!historical||paged.revision>historical.revision)?paged:historical;
    const opened=openedTask?.goalId===goalId&&openedTask.id===taskId?openedTask:undefined;
    return cached&&(!opened||cached.revision>=opened.revision)?cached:opened;
  }
  /**
   * 旧缓存里的完成条目（更早的客户端写的，没有 outcome）：结果不明。
   * 它们需要一次同步回放——服务端在读取时把**当前**的目标快照挂在同步项上，
   * 客户端因此能按服务端真实状态收敛，而不是靠本地猜测。
   */
  function hasUnresolvedCompletions() {
    return Object.values(completionsOf(state.completions)).some(entry=>entry.outcome===undefined||entry.outcome==='unconfirmed');
  }
  /**
   * 还没确认状态的任务（台账里没有回执的旧条目）：它们的服务端状态还没核对过，
   * 在核对完成前不能替用户再投一次完成事实——否则服务端会记成第二次完成。
   */
  function unconfirmedTasks() {
    const ids=new Set();
    for (const [taskId,entry] of Object.entries(completionsOf(state.completions))) {
      if (entry.outcome===undefined||entry.outcome==='unconfirmed') ids.add(taskId);
    }
    return ids;
  }
  /**
   * 待同步项是不是「还没确认状态的那条完成事实」：是就先不送达，等核对结果。
   *
   * 台账记着的那条旧事实（更早的客户端留下的）重投是安全的——服务端按事件号幂等，
   * 同号重投不会变成第二次完成；用户重新提交的那条换了事件号，在核对完成前不送达。
   */
  function deferredCompletion(item) {
    const envelope=item?.envelope;
    if (envelope?.payload?.occurrence_id||envelope?.kind!=='task.completed'||typeof envelope.task_id!=='string') return false;
    if (!unconfirmedTasks().has(envelope.task_id)) return false;
    const entry=completionsOf(state.completions)[envelope.task_id];
    return entry?.eventId!==envelope.event_id;
  }
  /**
   * 回放之后收敛旧条目：服务端快照说这项任务已经完成，就让它退出当前列表（台账一并清掉）；
   * 快照说还没完成，就标成「结果不明」——保持可见可重试，也不再反复回放。
   */
  function resolveUnresolvedCompletions(next) {
    const completions={...completionsOf(next.completions)};
    let changed=false;
    for (const [taskId,entry] of Object.entries(completions)) {
      if (entry.outcome!==undefined&&entry.outcome!=='unconfirmed') continue;
      // 服务端说还没完成（或这次没拿到快照）：结果不明，保持可重试，也不再反复回放。
      completions[taskId]={...entry,outcome:'unknown'};
      changed=true;
    }
    if (changed) next.completions=completions;
    return changed;
  }
  /**
   * 服务端快照说这项任务已经完成：以服务端为准，这项任务退出当前列表（台账一并清掉），
   * 排队里为它等着的完成事实也不必再送达——服务端已经收过同一次完成了。
   *
   * 这一步**每页都做**：目标快照可能落在回放的中间某页，不能等到最后一页才清理。
   */
  function confirmCompletedTasks(next) {
    const completions={...completionsOf(next.completions)};
    let changed=false;
    for (const [taskId,entry] of Object.entries(completions)) {
      if (entry.outcome!==undefined&&entry.outcome!=='unconfirmed') continue;
      const goal=next.goals[entry.goalId];
      const task=goal?.tasks.find(item=>item.id===taskId);
      if (task?.status!=='done') continue;
      delete completions[taskId];changed=true;
      dropQueuedCompletions(config,taskId);
    }
    if (changed) next.completions=completions;
    return changed;
  }
  /**
   * 服务端快照确认完成或修订前进后移除台账。已拒绝的当前版本保留失败标记供重试；
   * 周期任务续排时解除本期拦截。
   */
  function pruneCompletions(next) {
    const completions=completionsOf(next.completions);
    const kept={};
    for (const [taskId,entry] of Object.entries(completions)) {
      const goal=next.goals[entry.goalId];
      const task=goal?.tasks.find(item=>item.id===taskId);
      if (task&&(task.status!=='open'||(entry.scheduledAt?entry.scheduledAt!==task.scheduledAt:task.revision>entry.revision))) continue;
      kept[taskId]=entry;
    }
    next.completions=kept;
    return next;
  }
  function prepareRecommendationFeedback(eventId) {
    const message=state.messages[eventId];
    if (!message?.recommendation||message.goalId!==state.activeGoalId||!isActiveGoal(state,state.activeGoalId)) return false;
    const taskId=message.taskId&&state.goals[state.activeGoalId].tasks.find(t=>t.id===message.taskId&&t.status!=='cancelled')?.id;
    const scope=draftScope(state),draft=state.drafts?.[scope]||`关于「${message.recommendation.title}」，`;
    save({...state,drafts:{...state.drafts,[scope]:draft},feedbackContext:{goalId:state.activeGoalId,...(taskId?{taskId}:{})}});
    onChange();return true;
  }
  /**
   * 入队一条用户原话（ATS-216：可带一张图片）。
   *
   * 有图时先按候选 event_id 上传图片，拿到服务端引用后再组装信封入队；上传失败就直接抛错，
   * 消息不入队、输入区内容与预览都保留，用户可以重试或移除图片。上传回执只确认图片暂存，
   * 消息是否被受理仍由事件回执决定，所以重发语义与纯文本完全一致。
   */
  async function submit(message, image) {
    if (!text(message,800)) throw Error('请输入 800 字以内的消息');
    const next=recoverPending();
    const generation=workspaceVersion();
    const composingScope=draftScope(next);
    const beforeGoal=next.activeGoalId, beforeDraft=next.drafts[composingScope]??'';
    if (!next.activeGoalId) next.composing=true;
    const hasImage=Boolean(image);
    const eventId=hasImage?newEventId():undefined;
    if (hasImage) {
      let staged;
      try {
        staged=await stageChatImage(config,{event_id:eventId,workspace_version:generation||0,
          media_type:image.mediaType,data_base64:image.dataBase64});
      } catch(error) {
        // 配对、工作区或草稿在上传期间变了：这次上传的结果不再属于当前会话，直接丢弃。
        if (disposed||generation!==workspaceVersion()) return eventId;
        throw Error(error?.message||'图片上传失败，请重试或移除图片');
      }
      if (disposed||generation!==workspaceVersion()) return eventId;
      // 服务端收了图却没给引用：这条消息发不出去。必须抛出来——调用方收到成功会清空输入区、
      // 丢掉预览，用户的原话和图片就无声消失了（工作区换掉的那两种情况才静默返回）。
      if (!id(staged?.attachment_id)) throw Error('图片上传未完成，请重试或移除图片');
      image={...image,attachmentId:staged.attachment_id};
    }
    const assembled=assembleEnvelope({...(eventId?{event_id:eventId}:{}),event_type:'along.user_message',occurred_at:new Date().toISOString(),
      timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Shanghai',goal_id:next.activeGoalId??undefined,
      causation_id:next.activeGoalId===null?next.conversationId??undefined:undefined,workspace_version:generation||undefined,
      task_id:next.feedbackContext?.goalId===next.activeGoalId&&next.goals[next.activeGoalId]?.tasks.some(t=>t.id===next.feedbackContext.taskId&&t.status!=='cancelled')?next.feedbackContext.taskId:undefined,
      payload:{event_type:'along.user_message',text:message,...(hasImage?{attachment_id:image.attachmentId}:{})}});
    if (!assembled.ok) throw Error(assembled.reason);
    const receipt=await queueEvent(config,assembled.envelope,{send:false});
    if (!receipt.ok) throw Error(receipt.reason);
    if (disposed||generation!==workspaceVersion()||goalDeleted(assembled.envelope.goal_id)||
        conversationDeleted(assembled.envelope.causation_id)) return receipt.event_id;
    // 会话根跟着目标走，和服务端一致：客户端只给未绑定目标的会话带 causation_id，
    // 服务端因此把每条目标内消息各自起一段会话（服务端 inbox 的 conversationRoot 就是这么定的）。
    // 复用上一个目标的会话根会让这条原话挂到旧目标上——切换目标后当前目标看不到自己的原话和
    // 等待行，旧目标反而显示别人的原话（独立复核第 1 条回归）。
    const root=next.activeGoalId===null?(next.conversationId??receipt.event_id):receipt.event_id;
    next.conversationId=root;
    next.drafts={...next.drafts};delete next.drafts[composingScope];delete next.feedbackContext;
    next.messages[receipt.event_id]={eventId:receipt.event_id,role:'user',text:message,goalId:next.activeGoalId??undefined,conversationId:root,status:'pending',
      ...(hasImage?{hasImage:true}:{}),
      ...(absoluteTime(assembled.envelope.occurred_at)?{sentAt:assembled.envelope.occurred_at}:{})};
    // The queue is already durable even if this display cache cannot be written.
    // next 是上传**之前**的整份快照：上传期间用户换目标或改草稿时，写回 next 会把这些改动回滚。
    // 队列已落盘，这次不写显示缓存，下一次同步会补上这条消息。
    if (state.activeGoalId!==beforeGoal||(state.drafts[composingScope]??'')!==beforeDraft) { onChange(); return receipt.event_id; }
    try { save(next); } catch { state=next; }
    onChange();
    return receipt.event_id;
  }
  function saveChatStatuses(updates) {
    if (!updates.length) return false;
    const messages={...state.messages};
    let changed=false;
    for (const [eventId,status] of updates) {
      const message=messages[eventId];
      if (message?.role!=='user'||version(message.seq)||message.status==='rejected'||message.status===status) continue;
      messages[eventId]={...message,status};
      changed=true;
    }
    if (changed) {
      const next={...state,messages};
      try { save(next); } catch { state=next; }
    }
    return changed;
  }
  function recordChatDeliveries(batch,outcomes) {
    if (!batch.length) return false;
    const statuses=new Map(outcomes.map(row=>[row.event_id,row.status]));
    const stopped=['retry','defer'].includes(outcomes.at(-1)?.status);
    const updates=[];
    for (const {event_id,envelope} of batch) {
      if (envelope.event_type!=='along.user_message') continue;
      const outcome=statuses.get(event_id);
      if (outcome==='accepted'||outcome==='duplicate') updates.push([event_id,'received']);
      // A stalled FIFO also leaves the unattempted tail waiting for upload.
      else if (stopped&&(outcome===undefined||outcome==='retry'||outcome==='defer')) updates.push([event_id,'retry']);
    }
    return saveChatStatuses(updates);
  }
  let continuityFlight,taskStatusOffset=0;
  function continuityCall(path,body) {
    let timer;
    return Promise.race([agentCall(config,path,body),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('连续状态读取超时')),4000);timer?.unref?.();})]).finally(()=>clearTimeout(timer));
  }
  function refreshContinuity() {
    if(continuityFlight)return continuityFlight;
    continuityFlight=readContinuity().finally(()=>{continuityFlight=null;});return continuityFlight;
  }
  async function readContinuity() {
    const generation=workspaceVersion(),current=()=>canRequest()&&generation===workspaceVersion();
    const pendingSeen=cleanContinuity(state.continuity).seenQueue.slice(0,3);
    for (const row of pendingSeen) {
      if (!current()) return;
      let invalid=false;
      try {
        const answer=await continuityCall('/results/seen',{
          task_id:row.task_id,result_id:row.result_id,result_revision:row.result_revision,workspace_version:generation
        });
        if (answer?.version!==1||!['seen','already_seen'].includes(answer.status)) continue;
      } catch (error) {
        // A legacy Host may return 404 for the endpoint. Only discard an authoritative rejection of this result.
        invalid=error?.status===404&&error.message==='not_found'||error?.status===409&&error.message==='result_changed';
        if (!invalid) continue;
      }
      if (!current()) return;
      const c=cleanContinuity(state.continuity);
      c.seenQueue=c.seenQueue.filter(r=>resultKey(r)!==resultKey(row));
      if (invalid) c.results=c.results.filter(r=>resultKey(r)!==resultKey(row));
      save({...state,continuity:c});
    }
    if (!current()) return;
    // The current chat needs only its newest accepted input. Another chat's missing event cannot
    // mask this request, and a late reply to older input cannot hide its durable execution state.
    const scope=visibleScope(state);
    const latest=latestUserInput(Object.values(state.messages).filter(message=>scope.inScope(message)&&scope.visible(message)));
    const previousStatus=continuityStatus;
    if (latest?.status==='received') {
      try {
        const response=await continuityCall('/requests/status',{event_ids:[latest.eventId],workspace_version:generation});
        if (!current()) return;
        const row=response?.items?.[0];
        if (response.version!==1||response.items?.length!==1||!requestState(row)||row.event_id!==latest.eventId||
            latest.goalId&&row.goal_id!==latest.goalId||row.conversation_id!==latest.conversationId) throw Error('请求状态与原消息不一致');
        continuityStatus='ready';
        continuityCurrent=true;
        const now=cleanContinuity(state.continuity);
        if (JSON.stringify(now.requests)!==JSON.stringify([row])) {
          save({...state,continuity:{...now,requests:[row]}});
          onChange();
        } else if (previousStatus!==continuityStatus) onChange();
      } catch (error) {
        if (!current()) return;
        continuityCurrent=false;
        continuityStatus=error?.status===404&&error.message!=='not_found'?'unsupported':'unavailable';
        if (previousStatus!==continuityStatus) onChange();
      }
    }
    const visibleGoal=state.goals[state.activeGoalId];
    const knownTasks=[...new Set([
      ...(openedTask?[openedTask]:[]),...(state.history?.tasks??[]),...(state.automaticPage?.tasks??[]),
      ...(visibleGoal?.tasks??[])
    ].filter(task=>task.goalId===state.activeGoalId&&task.status!=='cancelled'&&isActiveGoal(state,task.goalId)).map(task=>task.id))];
    // A large paginated history still makes progress within the four-batch budget on later polls.
    const offset=knownTasks.length>200?taskStatusOffset%knownTasks.length:0;
    const tasks=knownTasks.slice(offset,offset+200);
    taskStatusOffset=offset+tasks.length;
    for (let i=0;i<tasks.length;i+=50) {
      const ids=tasks.slice(i,i+50);
      try {
        const response=await continuityCall('/results/status',{task_ids:ids,workspace_version:generation});
        if (!current()) return;
        if (response?.version!==1||!Array.isArray(response.items)||response.items.some(r=>
          !resultState(r)||!ids.includes(r.task_id)||!taskById(r.goal_id,r.task_id))) continue;
        const now=cleanContinuity(state.continuity);
        const queued=new Set(now.seenQueue.map(resultKey));
        const previous=now.results.filter(r=>ids.includes(r.task_id));
        const incoming=response.items.map(r=>queued.has(resultKey(r))?{...r,seen:true}:r);
        if (JSON.stringify(previous)!==JSON.stringify(incoming)) {
          const results=[...now.results.filter(r=>!ids.includes(r.task_id)),...incoming];
          save({...state,continuity:{...now,results}});
          onChange();
        }
      } catch { if (!current()) return; }
    }
  }
  const resumeFlights=new Map();
  function resumeRequest(eventId) {
    if(resumeFlights.has(eventId)) return resumeFlights.get(eventId);
    const flight=resumeOriginalRequest(eventId).finally(()=>resumeFlights.delete(eventId));
    resumeFlights.set(eventId,flight);return flight;
  }
  async function resumeOriginalRequest(eventId) {
    const generation=workspaceVersion(),row=view().execution;
    if (!canRequest()||row?.event_id!==eventId||!row.can_resume) return;
    try { await agentCall(config,'/requests/resume',{event_id:eventId,workspace_version:generation,revision:row.revision}); }
    finally { if (canRequest()&&generation===workspaceVersion()) await refreshContinuity(); }
  }
  function markResultSeen(resultId,resultRevision) {
    const c=cleanContinuity(state.continuity),row=c.results.find(r=>r.result_id===resultId&&r.result_revision===resultRevision);
    if (!row||row.seen||goalDeleted(row.goal_id)||!isActiveGoal(state,row.goal_id)) return;
    if (!c.seenQueue.some(r=>resultKey(r)===resultKey(row))) c.seenQueue.push(row);
    c.results=c.results.map(r=>resultKey(r)===resultKey(row)?{...r,seen:true}:r);
    save({...state,continuity:c});
    if(canRequest())void refreshContinuity();
  }
  async function synchronize() {
    if (canReset()&&pendingReset()) {
      try { await resetWorkspace(); }
      catch(error) { if (pendingReset()) throw error; }
      if (!canRequest()) return;
    }
    const deletion=pendingGoalDelete();
    if (deletion&&canDelete()) {
      try { await deleteGoal(deletion.goal_id); } catch { /* Sync can still report the goal's current state. */ }
      if (!canRequest()) return;
    }
    pruneDeletedQueue();
    const generation=workspaceVersion();
    if (generation&&pendingEvents(config).some(item=>(item.envelope?.workspace_version??0)!==generation))
      discardPreviousWorkspaceEvents(config,generation);
    if (state.pendingAck?.length) {
      await agentCall(config,'/sync/ack',{seqs:state.pendingAck});
      if (!canRequest()) return;
      save({...state,pendingAck:[]});
    }
    const batch=pendingEvents(config);
    const pendingBefore=JSON.stringify([batch,readEventFailures(config)]);
    // 还没确认状态的那条完成事实先不送达：等核对结果，别让服务端记成第二次完成。
    const flushed=await flushEventQueue(config,{
      defer:item=>!canRequest()||generation!==workspaceVersion()||goalDeleted(item.envelope.goal_id)||
        conversationDeleted(item.envelope.causation_id)||deferredCompletion(item),
      onTerminal:(envelope,receipt)=>{
        const payload=envelope.payload;
        const accepted=receipt.status==='accepted'||receipt.status==='duplicate';
        const outcome=accepted?'accepted':'failed';
        if (envelope.kind==='task.completed'||envelope.kind==='task.ignored') {
          if (payload.occurrence_id) {
            const entry={revision:payload.expected_revision,choice:envelope.kind.slice(5),eventId:envelope.event_id,
              goalId:envelope.goal_id,taskId:envelope.task_id,outcome};
            save({...state,occurrenceReceipts:{...state.occurrenceReceipts,[payload.occurrence_id]:entry}});
          } else if (envelope.kind==='task.completed') {
            const task=state.goals[envelope.goal_id]?.tasks.find(t=>t.id===envelope.task_id);
            const entry=state.completions?.[envelope.task_id]??(task&&{
              eventId:envelope.event_id,goalId:envelope.goal_id,revision:task.revision,
              ...(recurringPlan(task)&&task.scheduledAt?{scheduledAt:task.scheduledAt}:{})});
            if (entry) {
              const next={...state,completions:{...state.completions,[envelope.task_id]:{...entry,outcome}}};
              if (accepted&&entry.scheduledAt&&task) next.completedPeriods={...state.completedPeriods,[envelope.event_id]:{
                taskId:task.id,goalId:task.goalId,content:task.content,scheduledAt:entry.scheduledAt,timezone:task.reminderPlan?.timezone??envelope.timezone}};
              save(next);
              // Very old caches could hold a second, deferred ID for the same confirmation.
              if (accepted&&!entry.scheduledAt) dropQueuedCompletions(config,envelope.task_id);
            }
          }
        } else if (accepted&&payload.suggestion_id) {
          save({...state,suggestionReceipts:{...state.suggestionReceipts,[payload.suggestion_id]:payload.suggestion_version}});
        }
      },
      onRejected:envelope=>{
        if (envelope.event_type!=='along.user_message') return;
        // The envelope is still available if writing the original chat bubble previously failed.
        const next=recoverPending(),message=next.messages[envelope.event_id];
        if (message?.role!=='user'||version(message.seq)) return;
        message.status='rejected';
        save(next); // A failed write leaves this envelope in the queue for same-ID recovery.
      },
    });
    if (!canRequest()||generation!==workspaceVersion()) return;
    const chatChanged=recordChatDeliveries(batch,flushed.outcomes);

    if (chatChanged||JSON.stringify([pendingEvents(config),readEventFailures(config)])!==pendingBefore) onChange();
    // 分页游标：回放与普通同步都要按服务端给的 nextCursor 接着取页，不能跳回旧游标——
    // 目标快照可能落在后面几页，跳过去就永远读不到它。
    let pageCursor,notificationTasks;
    // Persist outstanding notices with the page cursor. Only the native queue can acknowledge Host fallback.
    const noticeKey=onNotifications?'notificationResults':'foregroundCompletions';
    while (canRequest()) {
      const receipts=onNotifications?(state.notificationReceipts??[]).slice(0,50):[];
      // Old clients acknowledged messages without retaining the optional recommendation.
      // Replay once from the durable outbox, preserving the acknowledged cursor and drafts.
      const replayConversation=state.conversationVersion!==1;
      const replaySources=state.dataSourcesVersion!==1;
      const replayResults=state.resultPresentationVersion!==1;
      const replayProgress=state.goalProgressVersion!==1;
      // 旧缓存里的完成条目没有结果：回放一次同步，把服务端当前的目标快照拿回来再收敛。
      const replayCompletions=hasUnresolvedCompletions();
      const replayDynamic=state.dynamicTasksVersion!==1;
      const replay=replayDynamic||state.recommendationsVersion!==1||replayConversation||replaySources||state.executionVersion!==2||state.taskCapabilityVersion!==1||replayResults||replayProgress||replayCompletions;
      // An older migration may already be part-way through. A newly added projection
      // still needs its earlier pages, so all pending migrations share the earliest cursor.
      const replayCursors=[...(replayDynamic?[state.dynamicReplayAfter??0]:[]),...(state.recommendationsVersion!==1?[state.recommendationReplayAfter??0]:[]),
        ...(replayConversation?[state.conversationReplayAfter??0]:[]),...(replaySources?[state.dataSourcesReplayAfter??0]:[]),...(state.executionVersion!==2?[state.executionReplayAfter??0]:[]),...(state.taskCapabilityVersion!==1?[state.taskCapabilityReplayAfter??0]:[]),...(replayResults?[state.resultPresentationReplayAfter??0]:[]),...(replayProgress?[state.goalProgressReplayAfter??0]:[]),...(replayCompletions?[0]:[])];
      // 回放从最早的游标起步；后续页沿用上一页的 nextCursor。
      let after=pageCursor??(replay?Math.min(...replayCursors):state.cursor);
      const page=await agentCall(config,'/sync',{after_seq:after,limit:50,dynamic_tasks:1,conversation_version:1,...protocol(),
        ...(onNotifications?{notification_plan:1,completion_notifications:1,notificationFallback:true,notificationReceipts:receipts}:{})});
      if (!canRequest()) return;
      if (!record(page)||!Array.isArray(page.items)||page.items.length>50) throw Error('同步响应格式不正确');
      if (!adoptWorkspace(page.workspace)) return;
      if (page.nextCursor===undefined && page.clock!==undefined) {
        const {serverTime,nextBoundary}=page.clock;
        if (!absoluteTime(serverTime)||nextBoundary!==null&&(!absoluteTime(nextBoundary)||Date.parse(nextBoundary)<=Date.parse(serverTime))) throw Error('展示时间格式不正确');
        serverOffset=Date.parse(serverTime)-Date.now();
        clearTimeout(boundaryTimer);
        if (nextBoundary) {
          boundaryTimer=setTimeout(()=>{if (canRequest()) {onChange();void sync({afterCurrent:true});}},Math.min(2147483647,Date.parse(nextBoundary)-Date.parse(serverTime)));
          boundaryTimer?.unref?.();
        }
      }
      if (page.notificationPlan!==undefined && onNotifications) {
        const plan=page.notificationPlan,seen=new Set();
        if (page.nextCursor!==undefined||plan?.complete!==true||plan.userId!==config.userId||!Array.isArray(plan.tasks)) throw Error('通知清单格式不正确');
        notificationTasks=new Map();
        for (const row of plan.tasks) {
          if (!id(row?.goalId)||row.status!=='open') throw Error('通知任务归属不正确');
          const task=cleanGoalTask(row,row.goalId,seen);
          if (!notificationTasks.has(task.goalId)) notificationTasks.set(task.goalId,[]);
          notificationTasks.get(task.goalId).push(task);
        }
      }
      after=Math.max(after,state.workspaceAfterSeq??0);
      const next=recoverPending(),seqs=[];
      if (replayProgress && page.nextCursor===undefined) {
        next.goalProgressVersion=1;
        delete next.goalProgressReplayAfter;
      }
      const fallbacks=onNotifications?page.notificationFallback??[]:[];
      if (!Array.isArray(fallbacks)||fallbacks.length>50||fallbacks.some(r=>!validResult(r)||r.userId!==config.userId)) throw Error('通知补投格式不正确');
      if (fallbacks.length) {
        const pending=new Map((next.notificationResults??[]).map(r=>[r.eventId,r]));
        for (const r of fallbacks) if (!goalDeleted(r.goalId)) pending.set(r.eventId,{eventId:r.eventId,kind:r.kind,goalId:r.goalId,taskId:r.taskId??undefined,
          revision:r.revision,createdAt:r.createdAt,...(r.kind==='task_completed'?{occurrenceId:r.occurrenceId}:{}),...(r.evidence?{evidence:r.evidence}:{}),fallback:true});
        next.notificationResults=[...pending.values()];
      }
      if (receipts.length) next.notificationReceipts=next.notificationReceipts.filter(id=>!receipts.includes(id));
      if (page.items.length===0) {
        if (page.nextCursor!==undefined) throw Error('同步分页游标不正确');
        if (replay) {next.dynamicTasksVersion=1;delete next.dynamicReplayAfter;next.recommendationsVersion=1;next.conversationVersion=1;next.dataSourcesVersion=1;next.executionVersion=2;next.taskCapabilityVersion=1;next.resultPresentationVersion=1;delete next.resultPresentationReplayAfter;delete next.taskCapabilityReplayAfter;delete next.recommendationReplayAfter;delete next.conversationReplayAfter;delete next.dataSourcesReplayAfter;delete next.executionReplayAfter;delete next.executionReplayVersion;}
        // 先按服务端当前快照确认「已经完成」的任务（目标快照可能就在这一页）。
        confirmCompletedTasks(next);
        // 回放完成：其余旧条目收敛为「结果不明」，保持可重试，也不再反复回放。
        if (replay) resolveUnresolvedCompletions(next);
        // 终态回执（被拒／冲突）立刻收敛完成事实台账：任务回到可完成状态，不必等下一张有内容的同步页。
        const beforeCompletions=JSON.stringify(completionsOf(next.completions));
        pruneCompletions(next);
        const completionsChanged=JSON.stringify(next.completions)!==beforeCompletions;
        if (replay||fallbacks.length||receipts.length||completionsChanged) save(next);
        if (completionsChanged) onChange();
        break;
      }
      let previous=after;
      for (const item of page.items) {
        if (!record(item)||!version(item.seq)||item.seq<=previous||item.userId!==config.userId||!record(item.payload)||
            !['goal_updated','task_updated','changeset_note','message','delivery_failed'].includes(item.kind)||
            (item.goalId!==undefined&&!id(item.goalId))) throw Error('同步记录格式不正确');
        previous=item.seq;seqs.push(item.seq);
        if (item.payload.deleted===true) {
          const goal=safeWorkspaceGoal(item.payload.snapshot),root=item.payload.conversation_id;
          if (item.kind!=='goal_updated'||goal.id!==item.goalId||goal.status!=='archived'||goal.tasks.length||
              (root!==undefined&&!id(root))) throw Error('目标删除同步格式不正确');
          removeGoal(next,goal.id,root);
          continue;
        }
        if (next.deletedGoals?.includes(item.goalId)) continue;
        if (item.goalId!==undefined) {
          const goal=safeWorkspaceGoal(item.payload.snapshot);
          if (item.payload.snapshot.occurrenceContract===1) next.occurrenceContract=1;
          const pruneReceipt=o=>{
            const r=next.occurrenceReceipts?.[o.id];
            if (r&&(r.revision??r)<o.revision) delete next.occurrenceReceipts[o.id];
          };
          for (const task of scheduledTasks(goal.tasks)) if (task.occurrence) pruneReceipt(task.occurrence);
          if (item.payload.changed_task!==undefined) {
            const changed=cleanGoalTask(item.payload.changed_task,goal.id);
            const o=changed.occurrence;
            if (!o||o.id!==item.payload.occurrence_id||changed.id!==item.taskId) throw Error('期次更新关联不正确');
            pruneReceipt(o);
            if (openedTask?.occurrence?.id===o.id) openedTask=changed;
            if (next.history?.goalId===goal.id) {
              const rows=next.history.tasks.filter(task=>taskKey(task)!==taskKey(changed));
              if (historicalTask(changed,taskNow())) rows.unshift(changed);
              next.history={...next.history,tasks:rows};
            }
          }
          if (goal.id!==item.goalId) throw Error('目标同步关联不正确');
          if (!next.goals[goal.id]||goal.revision>=next.goals[goal.id].revision) next.goals[goal.id]=goal;
        }
        // Existing caches can record a boundary below which notifications were already handled.
        if ((onNotifications||onCompletion)&&(!replay||item.seq>state.cursor)&&item.seq>(state.notificationHandoffThrough??0)) {
          const notice=localResult(item,onNotifications?(item.remoteNotifications??page.remoteNotifications):false);
          if (notice&&(onNotifications||notice.kind==='task_completed')) {
            const queue=next[noticeKey]??=[];
            if (!queue.some(r=>r.eventId===notice.eventId)) queue.push(notice);
          }
        }
        if (item.kind==='message') {
          const previous=replay&&item.seq<=state.cursor?state.messages[item.payload.message?.eventId]:undefined;
          const message=safeMessage(item.payload.message,item,previous);
          if (!message.goalId&&next.deletedConversations?.includes(message.conversationId)) continue;
          next.messages[message.eventId]=message;
          if (item.goalId&&state.activeGoalId===null&&message.conversationId===state.conversationId) {
            next.activeGoalId=item.goalId;next.returnGoalId=item.goalId;next.composing=false;
          }
        }
        if (item.kind==='delivery_failed') {
          const eventId=item.payload.event_id;
          if (id(eventId)&&next.messages[eventId]) next.messages[eventId]={...next.messages[eventId],status:'failed'};
        }
      }
      if (page.nextCursor!==undefined&&String(page.nextCursor)!==String(previous)) throw Error('同步分页游标不正确');
      restoreSelection(next);
      // 先按服务端当前快照确认「已经完成」的任务（每页都做），再剪枝：剪枝会先删掉
      // 「服务端说已完成」的条目，清理排队里那条完成事实就来不及了。
      confirmCompletedTasks(next);
      // 回放结束（最后一页）才把其余旧条目收敛为「结果不明」：中途收敛会把还没读到的
      // 目标快照当成「服务端没说完成」。
      if (replay&&page.nextCursor===undefined) resolveUnresolvedCompletions(next);
      // 快照确认后收敛完成事实台账：同一任务不再重复提交完成事实。
      pruneCompletions(next);
      next.cursor=Math.max(next.cursor,previous);next.pendingAck=seqs;
      if (replay) {
        if (page.nextCursor===undefined) {next.dynamicTasksVersion=1;delete next.dynamicReplayAfter;next.recommendationsVersion=1;next.conversationVersion=1;next.dataSourcesVersion=1;next.executionVersion=2;next.taskCapabilityVersion=1;next.resultPresentationVersion=1;delete next.resultPresentationReplayAfter;delete next.taskCapabilityReplayAfter;delete next.recommendationReplayAfter;delete next.conversationReplayAfter;delete next.dataSourcesReplayAfter;delete next.executionReplayAfter;delete next.executionReplayVersion;}
        else {if(replayDynamic) next.dynamicReplayAfter=previous;next.recommendationReplayAfter=previous;if(replayConversation)next.conversationReplayAfter=previous;if(replaySources)next.dataSourcesReplayAfter=previous;if(state.executionVersion!==2)next.executionReplayAfter=previous;if(state.taskCapabilityVersion!==1)next.taskCapabilityReplayAfter=previous;if(replayResults)next.resultPresentationReplayAfter=previous;}
      }
      if (replayProgress && page.nextCursor!==undefined) next.goalProgressReplayAfter=previous;
      commitGoalDeletions(next);onChange();
      // Cache commit precedes ack. A failed ack is retried before pulling further, without replaying data.
      if (!canRequest()) return;
      await agentCall(config,'/sync/ack',{seqs});
      if (!canRequest()) return;
      save({...state,pendingAck:[]});
      if (page.nextCursor===undefined) break;
      // 下一页接着本页的游标取。
      pageCursor=Number(page.nextCursor);
    }
    if (onCompletion&&canRequest()&&state.foregroundCompletions?.length) {
      const current=state.foregroundCompletions.filter(r=>applicableResult(r,state.goals));
      save({...state,foregroundCompletions:[]});
      if (current.length) onCompletion(current);
    }
    if (onNotifications&&canRequest()) {
      // Reconcile only a complete sync. A torn page, stale connection or offline cache must never withdraw other tasks.
      const cached=Object.values(state.goals).filter(g=>g.status==='active');
      // An older service can only establish completeness for goals below its 200-task limit.
      if (!notificationTasks && (state.occurrenceContract===1 || cached.some(g=>g.tasks.length>=200))) return;
      const active=notificationTasks?Array.from(notificationTasks,([id,tasks])=>({id,tasks})).filter(goal=>!goalDeleted(goal.id)):cached;
      const now=taskNow();
      const queue=pendingEvents(config);
      // The old native calendar rule shares one ID across every occurrence. Removing
      // it for one local confirmation would cancel all later reminders.
      const isActive=task=>task.status==='open'&&!historicalTask(task,now)&&
        (!task.occurrence&&recurringPlan(task)||!feedbackHistory(task,queue));
      const canRemind=(task,goal)=>isActive(task)&&!taskConditionsPending(task,state.goals[goal.id]?.tasks??goal.tasks);
      const reminders=active.flatMap(g=>g.tasks.filter(t=>canRemind(t,g)&&!t.occurrence?.weekly&&(!t.trigger||t.trigger.actor==='user'||t.trigger.notifyBefore===true)&&
        (Date.parse(t.scheduledAt)>Date.now()||recurringPlan(t)))
        .map(t=>({goalId:g.id,taskId:t.id,revision:t.revision,scheduledAt:new Date(t.scheduledAt).toISOString(),body:t.occurrence?.arrangement.title??t.content,...(t.occurrence?{occurrenceId:t.occurrence.id}:{}),
          ...(recurringPlan(t)?{repeat:t.reminderPlan.repeat,timezone:t.reminderPlan.timezone,
            ...(t.reminderPlan.wallTime?{wallTime:t.reminderPlan.wallTime}:{}),
            ...(t.reminderPlan.repeat==='weekly'?{weekday:t.reminderPlan.weekday}:{})}:{})})));
      for (const goal of active) for (const task of scheduledTasks(goal.tasks)) {
        const o=task.occurrence;
        if (o?.weekly&&canRemind(task,goal)&&Date.parse(o.arrangement?.remind_at)>Date.now()) {
          reminders.push({goalId:goal.id,taskId:task.id,revision:o.revision,occurrenceId:o.id,body:o.arrangement.title,scheduledAt:o.arrangement.remind_at});
        }
      }
      const activeTasks=active.flatMap(g=>scheduledTasks(g.tasks).filter(isActive).map(t=>({goalId:g.id,taskId:t.id,revision:t.occurrence?.weekly?t.occurrence.revision:t.revision,...(t.occurrence?{occurrenceId:t.occurrence.id}:{})})));
      const queued=state.notificationResults??[];
      const results=queued.filter(r=>applicableResult(r,state.goals));
      // 归属标识用 bindingScopeId，不再用叶指纹：换叶证书不会被当成新用户
      // （docs/iphone-ca-profile-design.md §2.2）。
      const currentVersion=workspaceVersion();
      await onNotifications({userId:config.userId,bindingScopeId:config.bindingScopeId,cursor:state.cursor,reminders,activeTasks,results,
        ...(currentVersion?{workspaceVersion:currentVersion}:{})});
      if (canRequest()&&currentVersion===workspaceVersion()&&queued.length) {
        const receipts=new Set(state.notificationReceipts??[]);
        for (const r of queued) if (r.fallback) receipts.add(r.eventId);
        save({...state,notificationResults:[],notificationReceipts:[...receipts]});
      }
    }
  }
  function sync({afterCurrent=false}={}) {
    if (!canRequest()) return Promise.resolve();
    if (flight) return afterCurrent?flight.then(()=>sync()):flight;
    const beforeError=lastError;
    flight=synchronize().then(()=>{lastError='';}).catch(error=>{lastError=error?.message||'同步未完成';})
      .finally(()=>{flight=null;if(!disposed&&lastError!==beforeError) onChange();if(continuity&&canRequest())void refreshContinuity();});
    return flight;
  }
  return {view,refreshContinuity,resumeRequest,markResultSeen,draft,setDraft,select,leaveConversation,prepareRecommendationFeedback,actOnSuggestion,pendingSuggestion,actOnOccurrence,pendingOccurrence,taskFeedback,feedbackHistory,automaticTasks,occurrenceFailure,completeTask,pendingTaskCompletions,acceptedTaskCompletions,loadHistoryPage,historyTasks,historyExhausted,taskNow,taskById,loadNotificationTask,submit,sync,workspaceVersion,pendingReset,resetWorkspace,
    goalDeleted,pendingGoalDelete,deleteGoal,
    dispose:()=>{clearTimeout(boundaryTimer);disposed=true;retireEventAuthority(config);}};
}
