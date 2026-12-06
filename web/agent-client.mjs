import {assembleEnvelope} from './event-envelope.mjs?v=169';

export const AGENT_KEY = 'along.agent.v1';
// 事件待同步队列（docs/stage-a-tech-design.md §2.2.7，SD-4：队列落 web 层，协议层组件、不接任何 UI）。
// pending 存序列化信封本身：重试复用同一份信封、不重新组包，payload_hash 才稳定（同号重试不被误判
// conflict，001 §4.3）。failed 记录终态回执（rejected/conflict），让「已登记但被拒」本地可查。
export const EVENT_WORKSPACE_KEY = 'along.event-workspace.v1';
export const EVENT_QUEUE_KEY = 'along.events.pending.v1';
export const EVENT_FAILED_KEY = 'along.events.failed.v1';
const EVENT_FAILED_LIMIT = 50;

export function readStored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

function writeStored(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function pairingDeviceHint() {
  return typeof window.AlongAgentBridge?.request==='function'?'':'请在 iPhone 的 Along App 中连接 Along';
}

export async function agentCall(config, path, body) {
  const hint=pairingDeviceHint();
  if (hint) throw Error(hint);
  if (!config?.baseURL) throw Error('请先完成 Along 连接设置');
  if (path !== '/pair' && !config.token) throw Error('请先连接 Along');
  // bindingScopeId 是稳定的归属标识，不是凭证，也不发给模型。
  const payload = {
    baseURL: config.baseURL,
    path,
    token: config.token ?? '',
    body,
  };
  if (config.bindingScopeId) payload.bindingScopeId = config.bindingScopeId;
  return window.AlongAgentBridge.request(payload);
}

/**
 * 上传一张聊天图片并拿到服务端引用（ATS-216）。走同一条配对桥、同一个绑定身份与同一套鉴权，
 * 只是请求体上限单独放宽；事件本身仍按原样入队、重发，图片字节不进 localStorage。
 * @returns `{attachment_id, expires_at}`——上传回执只确认图片已暂存，消息是否受理仍以事件回执为准。
 */
export async function stageChatImage(config, {event_id, workspace_version, media_type, data_base64}) {
  return agentCall(config, '/chat/images/stage', {event_id, workspace_version, media_type, data_base64});
}

// ---- 事件待同步队列（BC-08-01/02 的客户端断言）----------------------------------------------------------

export function eventStorageKey(base,config) {
  const scope=config?.storageScope??config?.userId;
  return scope?`${base}:${scope}`:base;
}

export function eventStorageScope(userId,origin,verifiedSavedBinding) {
  const ownerKey=`along.event-storage-origin.v1:${userId}`;
  let owner=localStorage.getItem(ownerKey);
  if (owner===null) {
    // Preserve current event data only when its saved binding proves the origin.
    const hasData=[EVENT_WORKSPACE_KEY,EVENT_QUEUE_KEY,EVENT_FAILED_KEY].some(key=>
      localStorage.getItem(eventStorageKey(key,{userId}))!==null);
    owner=verifiedSavedBinding||!hasData?origin:'';
    localStorage.setItem(ownerKey,owner);
  }
  return owner===origin?userId:`${userId}:${encodeURIComponent(origin)}`;
}
const eventAuthorities=new Map();
const authority=config=>JSON.stringify([config?.baseURL,config?.bindingScopeId,config?.token]);
export function bindEventAuthority(config) {eventAuthorities.set(config.userId,authority(config));}
export function retireEventAuthority(config) {
  if(eventAuthorities.get(config.userId)===authority(config))eventAuthorities.set(config.userId,null);
}
export function pendingEvents(config) { return readStored(eventStorageKey(EVENT_QUEUE_KEY,config), []); }

export function discardPreviousWorkspaceEvents(config,version) {
  const queued=pendingEvents(config);
  const kept=queued.filter(item=>(item.envelope?.workspace_version??0)===version);
  if (queued.length!==kept.length) writeStored(eventStorageKey(EVENT_QUEUE_KEY,config),kept);
  localStorage.removeItem(eventStorageKey(EVENT_FAILED_KEY,config));
}

function dropPending(eventId,config,envelope) {
  writeStored(eventStorageKey(EVENT_QUEUE_KEY,config), pendingEvents(config).filter(item => item.event_id !== eventId||JSON.stringify(item.envelope)!==envelope));
}

function recordFailure(eventId, receipt,config) {
  const failures = readStored(eventStorageKey(EVENT_FAILED_KEY,config), []);
  failures.unshift({event_id:eventId, status:receipt?.status, reason:receipt?.reason, at:new Date().toISOString()});
  writeStored(eventStorageKey(EVENT_FAILED_KEY,config), failures.slice(0, EVENT_FAILED_LIMIT));
}

/**
 * 发送一个待同步项并按回执处置（§2.2.7）：
 * - 200 accepted|duplicate → 删除本地项（重复回执也是成功：服务端已收，BC-08-03）；
 * - 400 rejected / 409 conflict → 终止重试并删除本地项，失败状态记入 EVENT_FAILED_KEY 可查
 *   （被拒事件重发不会变成 accepted，同号不同内容重发只会继续冲突）；
 * - 401/404/5xx 与网络失败 → 保留待同步项，等下一次 flush 用同一份信封同号重试（BC-08-02）。
 * iOS 桥把非 2xx 的回执体挂在 Error.receipt 上（仅协议层透传，不带状态码时一律按可重试处理）。
 */
async function sendQueuedEvent(config, item, onRejected, onTerminal) {
  const envelope=JSON.stringify(item.envelope);
  let receipt;
  try {
    receipt = await agentCall(config, '/events', item.envelope);
  } catch (error) {
    receipt = error?.receipt;
    if (receipt?.status !== 'rejected' && receipt?.status !== 'conflict') {
      return {event_id:item.event_id, status:'retry', error:error?.message ?? '网络失败'};
    }
  }
  // A reply from a superseded binding must not acknowledge the active queue.
  // The exact current envelope is re-read as well, so a same-id replacement is never lost.
  if(eventAuthorities.has(config.userId)&&eventAuthorities.get(config.userId)!==authority(config)||
    !pendingEvents(config).some(row=>row.event_id===item.event_id&&JSON.stringify(row.envelope)===envelope))
    return {event_id:item.event_id,status:'retry',error:'投递归属或事件已更新'};
  // 终态回执可以不带事件号：Host 把 Along Agent 的归属拒绝原样透传（{status:'rejected',reason:'not_found'}，
  // 见 test/pairing-host-verify.test.mjs）。只有事件号存在且不符才不采信；缺号若也按 retry 处理，
  // 这一项会永远留在队列里、flushEventQueue 每次都在它上面 break，整条队列被堵死且失败台账无记录。
  if(receipt?.event_id!==undefined&&receipt.event_id!==item.event_id)return {event_id:item.event_id,status:'retry',error:'回执事件不匹配'};
  const taskId=item.envelope?.kind==='task.completed'&&!item.envelope.payload?.occurrence_id&&typeof item.envelope.task_id==='string'?item.envelope.task_id:undefined;
  if (receipt?.status === 'accepted' || receipt?.status === 'duplicate') {
    onTerminal?.(item.envelope,receipt);
    dropPending(item.event_id,config,envelope);
    return {event_id:item.event_id, status:receipt.status, ...(taskId?{task_id:taskId}:{}), ...(receipt.received_seq !== undefined ? {received_seq:receipt.received_seq} : {})};
  }
  if (receipt?.status === 'rejected' || receipt?.status === 'conflict') {
    recordFailure(item.event_id, receipt,config);
    onRejected?.(item.envelope);
    onTerminal?.(item.envelope,receipt);
    dropPending(item.event_id,config,envelope);
    return {event_id:item.event_id, status:receipt.status, reason:receipt.reason, ...(taskId?{task_id:taskId}:{})};
  }
  return {event_id:item.event_id, status:'retry', error:'回执不可识别'};
}

/**
 * 信封入队并立即尝试投递一次。信封先经共享校验（event-envelope.mjs）：不合格不入队（发了也只会被
 * 拒，重试没有意义）；缺 event_id 时生成稳定新号；同号已在队中时不重复入队（服务端可能已见过第一份
 * 序列化信封，换内容只会把 duplicate 变 conflict）。真机页面接线随阶段 B 迁移切换，本阶段不接 UI。
 */
export async function queueEvent(config, envelope, {send=true}={}) {
  const assembled = assembleEnvelope(envelope);
  if (!assembled.ok) return {ok:false, reason:assembled.reason};
  const {envelope:safe} = assembled;
  const queued = pendingEvents(config);
  if (queued.some(item => item.event_id === safe.event_id)) return {ok:true, event_id:safe.event_id, queued:false};
  queued.push({event_id:safe.event_id, envelope:safe});
  writeStored(eventStorageKey(EVENT_QUEUE_KEY,config), queued);
  if (!send) return {ok:true,event_id:safe.event_id,queued:true,status:'pending'};
  const outcome = await sendQueuedEvent(config, {event_id:safe.event_id, envelope:safe});
  return {ok:true, event_id:safe.event_id, queued:true, ...outcome};
}

/**
 * 按入队顺序重投待同步项（同一份序列化信封、同一 event_id）。终态回执（accepted/duplicate/rejected/
 * conflict）继续处理后续项；遇到需要保留重试的暂时性失败即停止，保持顺序与至少一次语义。
 *
 * `outcomes` 逐项带上终态回执（accepted/duplicate/rejected/conflict）：调用方据此知道每一条事实的
 * 下落。本地失败台账是**有上限的诊断记录**（最旧的可能被挤掉），不能拿它当「这条事实有没有被受理」
 * 的依据——依据必须来自这条事实自己的回执。
 *
 * `defer` 用来暂缓某一条待同步项：这一项暂时不能送达（调用方还没确认它的去向），与暂时性失败同样
 * 停止重投，保留顺序与至少一次语义——它仍留在队列里，下次重投照旧按原顺序、原 event_id 进行。
 */
export async function flushEventQueue(config, {defer,onRejected,onTerminal}={}) {
  let removed = 0, retried = 0;
  const outcomes = [];
  for (const item of pendingEvents(config)) {
    if (!pendingEvents(config).some(row=>row.event_id===item.event_id)) continue;
    if (typeof defer==='function'&&defer(item)) {
      outcomes.push({event_id:item.event_id, status:'defer'});
      break;
    }
    const outcome = await sendQueuedEvent(config, item, onRejected, onTerminal);
    retried += 1;
    outcomes.push(outcome);
    if (outcome.status === 'retry') break;
    removed += 1;
  }
  return {pending:pendingEvents(config).length, retried, removed, outcomes};
}

/**
 * 丢弃一条待同步项（按 event_id）：调用方已经确认这条事实的去落，不必再送达。
 * 与终态回执同样处理——留在队列里只会一直重投。
 */
export function dropQueuedEvent(config, eventId) {
  if (typeof eventId!=='string'||eventId==='') return false;
  const queued=pendingEvents(config);
  const kept=queued.filter(item=>item.event_id!==eventId);
  if (kept.length===queued.length) return false;
  writeStored(eventStorageKey(EVENT_QUEUE_KEY,config), kept);
  return true;
}

/**
 * 丢弃某个任务的全部待同步完成事实：调用方已经确认这项任务在服务端已经完成，
 * 排队里为它等着的完成事实不必再送达——再送一次会被服务端记成第二次完成。
 */
export function dropQueuedCompletions(config, taskId) {
  if (typeof taskId!=='string'||taskId==='') return false;
  const queued=pendingEvents(config);
  const isCompletion=item=>item?.envelope?.kind==='task.completed'&&!item.envelope.payload?.occurrence_id&&item.envelope.task_id===taskId;
  const kept=queued.filter(item=>!isCompletion(item));
  if (kept.length===queued.length) return false;
  writeStored(eventStorageKey(EVENT_QUEUE_KEY,config), kept);
  return true;
}

/** 本地失败状态（被拒/冲突回执），供排查「为什么没有生效」；只记录、不提供任何重试入口。上限 50 条，最旧的会被挤掉。 */
export function readEventFailures(config) {
  return readStored(eventStorageKey(EVENT_FAILED_KEY,config), []);
}

export async function loadNativeConnection() {
  if (!window.AlongAgentBridge?.connection) return null;
  return window.AlongAgentBridge.connection('load');
}

export async function saveNativeConnection(config) {
  if (!window.AlongAgentBridge?.connection) return null;
  // 原生会补上 trustPolicy 与 bindingScopeId（docs/iphone-ca-profile-design.md §2.2），
  // 网页必须用原生确认过的值，而不是自己猜出来的。
  return window.AlongAgentBridge.connection('save', config);
}
