// Routing evidence contains opaque receipt identities only; private calculation inputs never enter notifications.
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const receipt=x=>typeof x==='string'&&/^calc_[a-f0-9]{40}$/.test(x);
const event=x=>typeof x==='string'&&/^[A-Za-z0-9_.:-]{1,200}$/.test(x);
export function resultEvidence(payload) {
  if(receipt(payload?.calculation_receipt_id))return {kind:'calculation',id:payload.calculation_receipt_id};
  const r=payload?.recommendation,n=payload?.notification;
  if(n?.kind==='task_result'&&event(n.event_id)&&Number.isSafeInteger(payload.task_execution_revision)&&payload.task_execution_revision>0)
    return {kind:'research',id:n.event_id};
  return r?.version===1&&Array.isArray(r.sources)&&r.sources.length>0&&event(n?.event_id)
    ?{kind:'research',id:n.event_id}:undefined;
}
export function validResultEvidence(e) {
  return record(e)&&Object.keys(e).every(k=>['kind','id'].includes(k))&&
    (e.kind==='calculation'?receipt(e.id):e.kind==='research'&&event(e.id));
}
// A completed day can be an additional occurrence after the reminder has
// rolled forward. Compare its revision, never the long-lived plan revision.
export function healthCompletionRelevant(route,goal,task) {
  if (!goal||goal.id!==route.goalId||goal.status!=='active'||!task||task.goalId!==goal.id||
      task.id!==route.taskId||!['open','done'].includes(task.status)||!route.occurrenceId) return false;
  const day=[task.occurrence,...(Array.isArray(task.additionalOccurrences)?task.additionalOccurrences:[])].find(o=>o?.id===route.occurrenceId);
  if(!day||day.taskId!==task.id||day.result!=='completed'||!Number.isSafeInteger(day.revision)||
    day.revision<1||route.revision!==undefined&&day.revision<route.revision)return false;
  if(day.walking)return day.completionSource==='health'&&Number.isFinite(day.walking.minutes)&&
    Number.isSafeInteger(day.walking.target)&&day.walking.target>0&&day.walking.minutes>=day.walking.target&&day.walking.minutes<=1440;
  if(day.steps)return Number.isSafeInteger(day.steps.value)&&Number.isSafeInteger(day.steps.target)&&day.steps.target>0&&day.steps.value>=day.steps.target;
  if(day.sleep)return Number.isFinite(Date.parse(day.sleep.observedAt));
  if(day.health)return typeof day.health.observation==='string'&&day.health.observation.length>0;
  return day.completionSource==='health'&&task.status==='done';
}

export function taskResultRelevant(route,goal,task) {
  if(route.kind==='task_completed')return healthCompletionRelevant(route,goal,task);
  if(!goal||goal.id!==route.goalId||goal.status!=='active')return false;
  if(!route.taskId)return route.kind==='task_result'||(goal.currentRevision??goal.revision)===route.revision;
  if(!task||task.id!==route.taskId||task.goalId!==route.goalId||task.status==='cancelled'||
    (task.currentRevision??task.revision)!==route.revision)return false;
  if(task.status==='open')return true;
  if(task.status!=='done'||!validResultEvidence(route.evidence))return false;
  const execution=task.execution,e=route.evidence;
  return execution?.version===1&&Number.isSafeInteger(execution.count)&&execution.count>0&&Array.isArray(execution.records)&&
    execution.records.some(r=>e.kind==='calculation'
      ?r.kind==='calculation'&&r.outcome==='calculated'&&r.calculationReceiptId===e.id
      :r.kind==='research'&&r.outcome==='researched'&&r.recommendationEventId===e.id);
}

// A private result body requires a durable execution link.
export function taskResultBodyRelevant(message,goal,task) {
  const e=message?.resultEvidence;
  if(message?.role!=='assistant'||message.status!=='received'||message.audience!=='background'||
    message.goalId!==goal?.id||message.taskId!==task?.id||!validResultEvidence(e)||
    !event(message.notificationEventId)||message.notificationEventId!==message.eventId||
    !Number.isSafeInteger(message.notificationRevision)||message.notificationRevision<1)return false;
  if(!taskResultRelevant({goalId:message.goalId,taskId:message.taskId,revision:message.notificationRevision,kind:'task_result',evidence:e},goal,task))return false;
  const x=task.execution;
  return x?.version===1&&Number.isSafeInteger(x.count)&&x.count>0&&Array.isArray(x.records)&&x.records.some(r=>
    e.kind==='calculation'?r.kind==='calculation'&&r.outcome==='calculated'&&r.calculationReceiptId===e.id:
      r.kind==='research'&&r.outcome==='researched'&&r.recommendationEventId===e.id);
}
