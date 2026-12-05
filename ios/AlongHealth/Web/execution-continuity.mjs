// Optional protocol: absence or failure never blocks the existing workspace sync.
const ident=v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(v);
const stamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const states=new Set(['queued','running','waiting','needs_input','recoverable','answered','superseded','stopped']);
export function requestState(v) {
  return v&&ident(v.event_id)&&ident(v.conversation_id)&&(!v.goal_id||ident(v.goal_id))&&states.has(v.state)&&
    typeof v.can_resume==='boolean'&&ident(v.revision)&&stamp(v.updated_at)&&typeof v.reason_code==='string';
}
export function resultState(v) {
  return v&&ident(v.result_id)&&ident(v.result_revision)&&ident(v.goal_id)&&ident(v.task_id)&&
    (!v.occurrence_id||ident(v.occurrence_id))&&(!v.event_id||ident(v.event_id))&&
    (!v.calculation_receipt_id||ident(v.calculation_receipt_id))&&stamp(v.created_at)&&typeof v.seen==='boolean';
}
export const resultKey=r=>`${r.result_id}:${r.result_revision}`;
export function cleanContinuity(value) {
  return {requests:Array.isArray(value?.requests)?value.requests.filter(requestState).slice(-50):[],
    results:Array.isArray(value?.results)?value.results.filter(resultState).slice(-1000):[],
    seenQueue:Array.isArray(value?.seenQueue)?value.seenQueue.filter(resultState).slice(-1000):[]};
}
export function requestCopy(item) {
  if (item?.reason_code==='original_request_resumed') {
    if (item.state==='queued') return '已恢复，等待继续处理';
    if (item.state==='running') return '已恢复，正在处理';
  }
  if (item?.state==='recoverable'&&!item.can_resume) return '处理已中断，暂时无法继续';
  return {queued:'已收到，等待处理',running:'正在处理',waiting:'已收到，等待继续处理',needs_input:'需要你补充信息，请在当前对话回复',recoverable:'处理暂时中断，可以继续',answered:'已回复',superseded:'已由后续消息接续',stopped:'这次处理已停止'}[item?.state]??'';
}
