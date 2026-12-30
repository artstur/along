import {requestCopy} from './execution-continuity.mjs?v=177';
import {KEY, loadState, setSnapshot, summaryHasData} from './health.mjs?v=177';
import {ACTIVE_GOAL_KEY, FINANCE_KEY, ensureHealthGoal, withoutDefaultHealthGoal, loadFinance, connectFinanceDemo, addFinanceDemoRecord, healthView, financeView} from './workspace.mjs?v=177';
import {createEventWorkspace, scheduledTasks, sortPendingTasks, waitingTaskPrerequisites, taskConditionsPending, historicalTask, occurrenceActions, immediateTodoVisible, suggestionActionOpen, recurringPlan, occurrenceWindowClosed, chatTimeline, captureChatAnchor, anchoredScrollTop} from './event-workspace.mjs?v=177';
import {recommendationCard} from './recommendations.mjs?v=177';
import {dataSourceProvider} from './data-sources.mjs?v=177';
import {taskResultBodyRelevant,healthCompletionRelevant} from './task-results.mjs?v=177';
import {readableResultText,taskResultCard,captureResultReading,restoreResultReading} from './task-result-view.mjs?v=177';
import {eventStorageScope,AGENT_KEY, readStored, agentCall, pairingDeviceHint, loadNativeConnection, saveNativeConnection} from './agent-client.mjs?v=177';
import {NICKNAME_MAX,cleanNickname,readProfile,writeProfile,scopeKey,DEVICE_SCOPE,profileNickname as profileNicknameFor,adoptProfile as adoptProfileFor,setNickname} from './user-profile.mjs?v=177';
import {prepareChatImage,DEFAULT_IMAGE_TEXT} from './chat-image.mjs?v=177';
import {VOICE_TEXT_LIMIT,isTerminalVoiceState,normalizeVoiceEvent,newVoiceSessionId,appendTranscript,voiceMessage,voiceNeedsSettings} from './voice-input.mjs?v=177';
const INCOMPATIBLE_HOST='Along 服务版本不兼容，请更新服务后重试';

const app = document.querySelector('#app');
const sheet = document.querySelector('#sheet');
const toast = document.querySelector('#toast');
const nativePage = location.protocol === 'along:';
const pageScroller = nativePage ? app : window;
if (nativePage) document.documentElement.classList.add('along-native');
// 离线缓存：只有浏览器支持时才注册（App 内的 along:// 不是安全上下文，会自动跳过）。
if ('serviceWorker' in navigator) {
  try {
    // 首次注册前先记下有没有被接管：首次装上 Service Worker 时不该重载页面。
    const hadController=Boolean(navigator.serviceWorker.controller);
    void navigator.serviceWorker.register('./sw.js').catch(()=>{});
    // 脚本地址不变时，浏览器 24 小时内只检查一次更新；这里强制检查一次，
    // 否则发布新版本后客户端可能一直跑旧脚本（见 web/sw.js 的缓存版本）。
    // 离线时不去试：离线取不到脚本，只会多一次失败请求。
    if (navigator.onLine) {
      const pending=navigator.serviceWorker.getRegistration?.();
      if(pending)void pending.then(registration=>registration?.update()).catch(()=>{});
    }
    // 新 Service Worker 接管后重载一次，让本次启动也用上新资源。
    // 每个会话最多重载一次，避免反复重载。
    navigator.serviceWorker.addEventListener?.('controllerchange',()=>{
      if(!hadController)return;
      try {
        if(sessionStorage.getItem('along.shell-reloaded'))return;
        sessionStorage.setItem('along.shell-reloaded','1');
      } catch { /* 隐私模式下拿不到 sessionStorage，重载一次也无妨。 */ }
      location.reload();
    });
  }
  catch { /* 注册失败不影响正常使用。 */ }
}
let state = loadState(localStorage.getItem(KEY));
// 升级时恢复旧实验写进本机存储的健康备份。
const RETIRED_EXPERIMENT='weekly-workout-120-v1';
const restoringExperiment=state.loop?.experiment===RETIRED_EXPERIMENT;
if (restoringExperiment) {
  const backup=state.loop.previousState;
  state=Array.isArray(backup?.goals)&&backup.loop?.experiment!==RETIRED_EXPERIMENT?backup:loadState(null);
}
let finance = loadFinance(localStorage.getItem(FINANCE_KEY));
const storedActiveGoal=localStorage.getItem(ACTIVE_GOAL_KEY);
let activeGoal = storedActiveGoal==='finance'?'finance':'health';
let screen = 'home';
// 设置页从哪儿进的：返回时回到那一页，不把用户丢回首页。
let settingsFrom = 'home';
let nativeLocationStatus;
let memoryDocument=null,memoryRequest=null,memoryFailed=false;
let memoryOffline=globalThis.navigator?.onLine===false;
let locationStatusRequest = 0;
// 设置页里正在输入、尚未保存的昵称。null 表示没在编辑，页面显示已保存的值。
// 草稿要带上它属于哪一对身份：换绑到另一台 Host（或另一个 UID）之后，
// 上一对身份的草稿不能跟着飘过去，也不能被误存进新身份。
let nicknameDraft = null;
let nicknameDraftScope = null;
let agentBusy = false;
let agentBusyOwner = null;
let chatComposition=null;
// 当前输入区选中的图片（ATS-216）。只保留一份：首版每条消息一张图。
// 选图时就在本地转码并生成预览，点发送才上传；发送失败时图片与文字都留在输入区，可重试或移除。
// 图片跟着它被选中时的草稿作用域走：换目标、换会话或换绑之后，旧图不再属于当前输入区。
let chatImage=null;
let chatImageToken=0;
// 宫格菜单（拍照 / 上传图片）打开时属于哪个草稿作用域；null 表示收起。
// 按作用域记而不是布尔值：换目标、换会话后渲染出来的菜单自动不再属于当前输入区。
let imageMenuScope=null;
function discardChatImage(image=chatImage) {
  // 作废在途的选图转码：它回来时不得再写进输入区。
  chatImageToken++;
  imageMenuScope=null;
  if (image?.previewUrl) URL.revokeObjectURL(image.previewUrl);
  if (chatImage===image) chatImage=null;
}
// 语音输入（首版）：一次录音绑定「工作区实例 + 草稿作用域 + 录音 ID」。
// 离开聊天、换目标、换绑、归档或重置都会让这三样对不上，那次录音立刻作废。
let voiceSession=null;
// 中文选词期间到达的转写：等候选提交后再追加，不能把拼音串挤进草稿。
let pendingVoiceText=null;
// 权限被拒时留着「打开设置」入口，直到用户重新录音或把消息发出去。
let voiceDenied=null;
let connectionBusy = false;
let agentConfig=validConfig(readStored(AGENT_KEY,{}))??{};
let agentConnection = {status:agentConfig.token?'checking':'unconfigured',error:''};
let eventWorkspace=null,eventWorkspaceBinding=null;
let taskCompletionConfirmation=null;
let resetConfirmation=null,resetSubmitting=null;
let goalDeleteConfirmation=null,goalDeleteSubmitting=null;
const okxStates=new Map();
const okxPending=new Map();
// 待回读的 OKX 目标：设置页重开时标记一次，原生状态回读后就清掉。
const okxStale=new Set();
let focusedEventRecommendation=null;
let selectedEventTaskId=null,selectedOccurrenceId;
// 仅由用户从列表打开详情时记录；通知和切换目标各走自己的入口。
let taskListEntry=null;
let pendingNotificationOpen=null,settledNotificationId=null;
let waitingForSavedGoal=false;
let lastNotificationProjection='',lastNotificationCheck=0,notificationGeneration=0;
let renderedRecommendationValidity='';
const EVENT_CONNECTION_KEY='along.event-connection.v1';
// 绑定作用域由 iPhone 根据 HTTPS origin 和配对凭据派生。
function originOf(baseURL) {
  if (typeof baseURL!=='string'||!baseURL.trim()) return null;
  try {
    const url=new URL(baseURL);
    if (url.protocol!=='https:') return null;
    const port=url.port||'443';
    return `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
  } catch { return null; }
}
function validConfig(config) {
  const {baseURL,token,bindingScopeId,trustPolicy}=config??{};
  return originOf(baseURL)&&typeof token==='string'&&/^[a-f0-9]{64}$/i.test(token)&&
    typeof bindingScopeId==='string'&&bindingScopeId&&(trustPolicy===undefined||trustPolicy==='system-pki-v1')
    ? {baseURL,token,bindingScopeId,...(trustPolicy?{trustPolicy}:{})}:null;
}
function validUserId(value) {
  return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
}
function eventConnection() {
  const saved=readStored(EVENT_CONNECTION_KEY,null);
  return agentConfig.bindingScopeId&&validUserId(saved?.userId)&&saved.bindingScopeId===agentConfig.bindingScopeId&&saved.bindingOrigin===originOf(agentConfig.baseURL)?saved:null;
}
function disconnectEventWorkspace() {
  clearMemoryDocument();
  discardChatImage();
  eventWorkspace?.dispose();
  eventWorkspace=null;
  eventWorkspaceBinding=null;
  // 提交在途时工作区被换掉或断开：提交自己的 finally 只在 eventWorkspace===workspace 时复位，
  // 不在这里清掉，agentBusy 会永远为 true，发送键与选图入口恒为 disabled。
  agentBusy=false;agentBusyOwner=null;
  okxStates.clear();okxPending.clear();okxStale.clear();
  focusedEventRecommendation=null;selectedEventTaskId=null;pendingNotificationOpen=null;settledNotificationId=null;taskListEntry=null;
  waitingForSavedGoal=false;
  if (resetConfirmation||goalDeleteConfirmation||taskCompletionConfirmation) sheet.close();
  taskCompletionConfirmation=null;
  resetConfirmation=null;resetSubmitting=null;
  goalDeleteConfirmation=null;goalDeleteSubmitting=null;
  lastNotificationProjection='';lastNotificationCheck=0;
  discardVoice();
}
// ---- 语音输入（首版）----
// 原生桥只在 App 内置页面注入：网页演示页没有麦克风，按钮也就不渲染。
function voiceBridge() { return window.AlongSpeechBridge; }
function voiceAvailable() { return Boolean(voiceBridge()?.start); }
// 录音会话是否仍然属于「现在这个输入框」：工作区实例、草稿作用域、聊天页三者都要对得上。
function voiceSessionValid(session) {
  return Boolean(session&&eventWorkspace&&eventWorkspace===session.workspace&&screen==='agent'&&
    eventWorkspace.view().draftScope===session.scope);
}
// 作废当前录音：先让原生停下，再清掉本地会话；迟到回调因此找不到主人。
function discardVoice() {
  const session=voiceSession;
  voiceSession=null;
  pendingVoiceText=null;
  if (!session) return;
  try { voiceBridge()?.cancel?.(session.id); } catch { /* 原生侧已经结束也没关系。 */ }
}
function syncVoiceSession() {
  if (voiceSession&&!voiceSessionValid(voiceSession)) discardVoice();
  if (pendingVoiceText&&!voiceSessionValid(pendingVoiceText)) pendingVoiceText=null;
}
function startVoice() {
  if (!voiceAvailable()||!eventWorkspace||voiceSession) return;
  const session={id:newVoiceSessionId(),workspace:eventWorkspace,scope:eventWorkspace.view().draftScope,state:'requesting'};
  voiceSession=session;
  pendingVoiceText=null;
  voiceDenied=null;
  try { voiceBridge().start(session.id); }
  catch { voiceSession=null; notice('无法开始录音，请重试'); }
  renderEventUpdate();
}
function stopVoice() {
  if (!voiceSession) return;
  try { voiceBridge()?.stop?.(voiceSession.id); } catch { /* 原生侧已结束。 */ }
}
// 把转写追加到「此刻」同会话的最新草稿；录音期间用户可以继续打字。
function applyVoiceText(session,text) {
  if (!voiceSessionValid(session)) return;
  const input=app.querySelector('#agent-form textarea');
  const sameScope=Boolean(input)&&input.dataset?.draftScope===session.scope;
  const current=sameScope&&typeof input.value==='string'?input.value:eventWorkspace.draft();
  const result=appendTranscript(current,text);
  if (!result.ok) { notice(`草稿已满 ${VOICE_TEXT_LIMIT} 字，请先缩短后再试`); return; }
  eventWorkspace.setDraft(result.value);
  if (sameScope) {
    input.value=result.value;
    input.style.height='auto';
    input.style.height=`${Math.min(input.scrollHeight,120)}px`;
  }
}
function handleVoiceEvent(detail) {
  const event=normalizeVoiceEvent(detail);
  const session=voiceSession;
  // 旧会话、迟到回调、形状不对的回调一律不认。
  if (!event||!session||event.sessionId!==session.id) return;
  if (!voiceSessionValid(session)) { discardVoice(); renderEventUpdate(); return; }
  if (!isTerminalVoiceState(event.state)) { session.state=event.state; renderEventUpdate(); return; }
  // 终态只认一次：之后同一 session 的任何回调都因为找不到主人而丢弃。
  voiceSession=null;
  if (event.state==='done'&&event.text) {
    const input=app.querySelector('#agent-form textarea');
    if (chatComposition&&chatComposition.input===input) pendingVoiceText={...session,text:event.text};
    else applyVoiceText(session,event.text);
  } else {
    const message=voiceMessage(event.state,event.code);
    if (message) notice(message);
    if (voiceNeedsSettings(event.state,event.code)) voiceDenied=event.code;
  }
  renderEventUpdate();
}
function connectEventWorkspace(userId) {
  const binding={bindingScopeId:agentConfig.bindingScopeId,userId,bindingOrigin:originOf(agentConfig.baseURL)};
  const previous=eventConnection();
  const storageScope=eventStorageScope(userId,binding.bindingOrigin,previous?.userId===userId);
  localStorage.setItem(EVENT_CONNECTION_KEY,JSON.stringify(binding));
  // 身份确认了：把还挂在设备上的昵称认领到它。认领只改昵称归属，UID 与配对关系不动。
  adoptProfile(userId);
  const bindingKey=JSON.stringify([agentConfig.baseURL,agentConfig.bindingScopeId,agentConfig.token,userId]);
  if (!eventWorkspace||previous?.userId!==userId||eventWorkspaceBinding?.key!==bindingKey) {
    disconnectEventWorkspace();
    const binding={key:bindingKey};
    const workspace=createEventWorkspace({continuity:true,config:{...agentConfig,userId,storageScope},
      canSync:()=>agentConnection.status==='ready',canReset:()=>agentConnection.workspaceReset===1,
      canDelete:()=>agentConnection.goalDelete===1,
      onWorkspaceReset:()=>{
        if (eventWorkspace!==workspace) return;
        selectedEventTaskId=null;focusedEventRecommendation=null;pendingNotificationOpen=null;settledNotificationId=null;
        okxStates.clear();okxPending.clear();okxStale.clear();
        agentBusy=false;agentBusyOwner=null;waitingForSavedGoal=false;taskListEntry=null;
        notificationGeneration++;lastNotificationProjection='';
        if (resetConfirmation) {resetConfirmation=null;sheet.close();}
        if (goalDeleteConfirmation) {goalDeleteConfirmation=null;sheet.close();}
        settingsFrom='home';
        if (screen==='memory') refreshChangedMemory();
        else if (screen!=='settings') screen='home';
      },onResetConfirmed:()=>{
        if (eventWorkspace!==workspace) return;
        screen='home';settingsFrom='home';notice('已重置');
      },onGoalDeleted:(goalId,wasSelected)=>{
        if (eventWorkspace!==workspace) return;
        if (goalDeleteConfirmation?.goalId===goalId) {goalDeleteConfirmation=null;sheet.close();}
        if (pendingNotificationOpen?.route.goalId===goalId) pendingNotificationOpen=null;
        okxStates.delete(goalId);okxPending.delete(goalId);okxStale.delete(goalId);
        if (wasSelected) {
          selectedEventTaskId=null;focusedEventRecommendation=null;taskListEntry=null;
          agentBusy=false;agentBusyOwner=null;
          if (screen!=='settings'&&screen!=='memory') screen='home';
        }
        if (screen==='memory') refreshChangedMemory();
      },onChange:()=>{
        if (eventWorkspace===workspace) renderEventUpdate();
      },
      onCompletion:results=>{if(eventWorkspace===workspace)showCompletedTasks(results);},
      onNotifications:window.AlongAgentBridge?.notification?value=>syncEventNotifications(value,binding):undefined});
    eventWorkspace=workspace;
    eventWorkspaceBinding=binding;
    const health=healthStateForWorkspace(state);
    if (health!==state) persistHealthState(health);
    const view=eventWorkspace.view();
    waitingForSavedGoal=!view.activeGoalId&&!view.composing;
    screen=screen==='settings'||screen==='memory'?screen:view.activeGoalId||workspace.workspaceVersion()&&!view.composing?'home':'agent';
  }
}
let nativeHealthStatus=window.AlongHealthBridge?.refresh?'checking':'available';
let sourceGeneration=0;

function activateAgentConfig(config,{rebind=false}={}) {
  const sameBinding=agentConfig.bindingScopeId===config.bindingScopeId&&agentConfig.token===config.token&&
    originOf(agentConfig.baseURL)===originOf(config.baseURL);
  if (!rebind&&sameBinding&&agentConfig.baseURL===config.baseURL) return;
  localStorage.setItem(AGENT_KEY,JSON.stringify(config));
  if (rebind||!sameBinding) {
    disconnectEventWorkspace();
    notificationGeneration++;
    if (agentConfig.token) localStorage.removeItem(EVENT_CONNECTION_KEY);
    agentBusy=false;
    agentBusyOwner=null;
  }
  agentConfig=config;
  agentConnection={status:'checking',error:'',httpStatus:null};
}
function syncAgentViewportHeight() {
  const height=window.visualViewport?.height || window.innerHeight;
  document.documentElement.style.setProperty('--agent-viewport-height',`${Math.round(height)}px`);
  resetDocumentScroll();
}
// 软键盘弹出时 iOS 会滚动文档去露出输入框。原生壳的页面主体是 position:fixed 的，
// 这一滚会把整个界面（含底部输入区）顶到可视区上方，发送键就落在可视区外点不到。
// 只在视口尺寸变化时复位；若监听每次 scroll 回顶，就会和聚焦输入框后的滑动手势竞争。
// 只在原生壳里复位：网页端的文档滚动就是正常浏览，拦掉会让人没法往下看。
function resetDocumentScroll() {
  if (nativePage && window.scrollY) window.scrollTo(0,0);
}
syncAgentViewportHeight();
window.visualViewport?.addEventListener('resize',syncAgentViewportHeight);
window.addEventListener('resize',syncAgentViewportHeight);
if (!eventConnection()||restoringExperiment) persistHealthState(state);

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
// 仓库外的 Agent 服务给出的字段不保证是字符串：不能直接对它调用 .slice()，
// 那会在 render() 里抛 TypeError，整个界面停在旧页面上再也动不了。
// 旧版本宿主写下的记录里可能没有时间戳：Intl 格式化无效日期会抛 RangeError，
// 整个 render() 挂掉，界面停在旧页面上再也动不了。
const formatStamp = (value,options) => {
  // 宿主用 0 表示「起始时间未知」（Number(entry.createdAt)||0），
  // 那不是 1970 年：显示一个看起来很正常的时间，比显示「未知」更糟。
  if (value==null || value===0 || typeof value==='boolean') return '—';
  const date=new Date(value);
  return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',options).format(date):'—';
};
function notice(message) {
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3200);
}
async function enableAgentNotifications() {
  if (!window.AlongAgentBridge?.notification) return;
  try { await window.AlongAgentBridge.notification('enable'); }
  catch { /* 通知权限不阻塞 Agent 编排。 */ }
}
// 同一连接的较旧探测也可能晚于新探测返回。
let agentProbeSeq=0;
async function refreshAgentConnection() {
  const config=agentConfig;
  if (!config.token) return;
  const seq=++agentProbeSeq;
  agentConnection={status:'checking',error:'',httpStatus:null};
  if (screen==='agent'||screen==='settings') {
    if (eventWorkspace) renderEventUpdate();
    else render();
  }
  try {
    const status=await agentCall(config,'/connection/status',{});
    if (agentConfig!==config||seq!==agentProbeSeq) return;
    if (status?.eventProtocol!==1) {
      disconnectEventWorkspace();
      agentConnection={status:'error',incompatible:true,error:INCOMPATIBLE_HOST};
      render();
      return;
    }
    if (status.along!==true||status.ready!==true||!validUserId(status.userId))
      throw Error('Along 服务尚未就绪');
    const previousWorkspace=eventWorkspace;
    connectEventWorkspace(status.userId);
    agentConnection={status:'ready',error:'',httpStatus:null,workspaceReset:status.workspaceReset,goalDelete:status.goalDelete,chatImages:status.chatImages};
    if (previousWorkspace===eventWorkspace && screen==='agent') renderEventUpdate();
    else render();
    void eventWorkspace.sync();
    void syncNickname();
    if (screen==='memory') void readMemoryDocument();
    void Promise.resolve(window.AlongHealthBridge?.healthEvents?.()).catch(()=>{});
  } catch(error) {
    if (agentConfig!==config||seq!==agentProbeSeq) return;
    agentConnection={status:'error',error:error.message||'连接检查失败',httpStatus:typeof error.status==='number'?error.status:null};
    if (eventWorkspace) renderEventUpdate();
    else render();
  }
}
function healthStateForWorkspace(next) {
  if (eventWorkspace||eventConnection()) return withoutDefaultHealthGoal(next);
  return ensureHealthGoal(next);
}
function persistHealthState(next) {
  state=healthStateForWorkspace(next);
  localStorage.setItem(KEY,JSON.stringify(state));
}
function saveHealth(next) {
  persistHealthState(next);
  if (screen !== 'agent') render();
}
function saveFinance(next) {
  finance = next;
  localStorage.setItem(FINANCE_KEY, JSON.stringify(finance));
  render();
}
function show(html) {
  sheet.innerHTML = html;
  sheet.showModal();
}

function brand() {
  return `<div class="brand"><img class="brand-symbol" src="./app-icon.png" alt=""><span>along</span></div>`;
}

// 昵称沿用既有身份，不另建账号体系：规则在 user-profile.mjs 里，
// 这里只负责存取与渲染。认领只改昵称归属，不改 UID，也不动配对关系。
const PROFILE_KEY='along.user-profile.v1';
function currentUserId() { return eventConnection()?.userId||null; }
function currentProfileScope() {
  const bound=eventConnection();
  return bound?scopeKey(bound.bindingOrigin,bound.userId):DEVICE_SCOPE;
}
function storedProfile() { return readProfile(localStorage.getItem(PROFILE_KEY)); }
function profileNickname() { return profileNicknameFor(storedProfile(),currentProfileScope()); }
function saveProfile(nickname,scope=currentProfileScope()) {
  const record=setNickname(storedProfile(),scope,nickname);
  if (Object.keys(record.nicknames).length) localStorage.setItem(PROFILE_KEY,writeProfile(record));
  else localStorage.removeItem(PROFILE_KEY);
}
function adoptProfile(userId) {
  const host=originOf(agentConfig.baseURL);
  if (!host||!userId) return;
  const profile=storedProfile();
  const next=adoptProfileFor(profile,scopeKey(host,userId));
  if (next!==profile) localStorage.setItem(PROFILE_KEY,writeProfile(next));
}
function nicknameEditKey(scope) { return `along.nickname-edit.v1:${scope}`; }
function nicknameRevisionKey(scope) { return `along.nickname-revision.v1:${scope}`; }

async function syncNickname(retryOnly=false) {
  const binding=eventWorkspaceBinding,config=agentConfig;
  if (!binding||agentConnection.status!=='ready'||binding.syncingNickname) return;
  const scope=currentProfileScope();
  if (scope===DEVICE_SCOPE) return;
  const key=nicknameEditKey(scope);
  let raw=localStorage.getItem(key);
  if (retryOnly&&((raw===null&&!binding.retryNickname)||Date.now()<binding.nicknameRetryAt)) return;
  const active=()=>eventWorkspaceBinding===binding&&agentConfig===config&&currentProfileScope()===scope;
  const call=body=>agentCall(config,'/profile',body);
  binding.syncingNickname=true;
  binding.nicknameRetryAt=Date.now()+15_000;
  try {
    const pending=readStored(key,null);
    let profile=pending?.revision===undefined?await call({}):null;
    if (!active()||localStorage.getItem(key)!==raw) return;
    if (profile&&!Number.isSafeInteger(profile.revision)) return;

    // An existing local nickname initializes an empty account once. Explicit edits
    // keep their original revision across retries, including after an App restart.
    const nickname=pending?.nickname??(profile?.nickname===null?profileNickname()||undefined:undefined);
    let edit;
    if (nickname!==undefined) {
      edit={nickname,revision:pending?.revision??profile.revision};
      if (pending&&pending.revision===undefined) {
        raw=JSON.stringify(edit);
        localStorage.setItem(key,raw);
      }
      profile=await call(edit);
    }
    if (!active()||!Number.isSafeInteger(profile?.revision)) return;
    binding.retryNickname=false;
    const newer=localStorage.getItem(key);
    if (newer!==raw) {
      // If a local edit was saved while this write was in flight, advance its
      // revision only when our write made the immediately preceding change.
      if (newer!==null&&edit&&profile.nickname===edit.nickname&&profile.revision===edit.revision+1) {
        const later=readStored(key,null);
        if (later&&(later.revision===undefined||later.revision===edit.revision)) {
          localStorage.setItem(key,JSON.stringify({...later,revision:profile.revision}));
        }
      }
      return;
    }
    const displayName=profile.nickname??'';
    if (displayName!==profileNickname()) {
      saveProfile(displayName,scope);
      renderEventUpdate();
    }
    localStorage.setItem(nicknameRevisionKey(scope),JSON.stringify(profile.revision));
    if (pending) {
      localStorage.removeItem(key);
      if (profile.nickname!==pending.nickname) notice('服务端昵称已更新，如需修改请重新保存');
    }
  } catch {
    binding.retryNickname=true;
  } finally {
    binding.syncingNickname=false;
    if (active()&&localStorage.getItem(key)!==null&&localStorage.getItem(key)!==raw) void syncNickname();
  }
}
// 顶部栏的个人入口：设置过昵称就显示昵称，否则显示身份标识，都没有就写「设置」。
function profileChip() {
  const label=profileNickname()||currentUserId()||'设置';
  return `<button class="topbar-profile" data-action="open-settings" aria-label="设置" title="设置">${esc(label)}</button>`;
}
function topbar(caption='') {
  return `<header class="topbar"><div class="topbar-inner">${brand()}<div class="topbar-side">${caption?`<span class="topbar-caption">${esc(caption)}</span>`:''}${profileChip()}</div></div></header>`;
}
function backButton(action,label) {
  return `<button class="back-button icon-only" data-action="${esc(action)}" aria-label="${esc(label)}" title="${esc(label)}"><svg viewBox="0 0 12 24" aria-hidden="true"><path d="M9 18l-6-6 6-6"/></svg></button>`;
}
function goalMenu(id,currentId,goals) {
  const current=goals.find(goal=>goal.id===currentId)??goals[0];
  const options=goals.map(goal=>{
    const selected=goal.id===current.id;
    return `<button type="button" class="goal-option" data-action="goal-option" data-goal-picker="${esc(id)}" data-goal-id="${esc(goal.id)}" role="menuitemradio" aria-checked="${selected}" tabindex="-1"><span>${esc(goal.title)}</span></button>`;
  }).join('');
  return `<div class="goal-switch"><label for="${esc(id)}">当前目标</label><div class="goal-switch-actions"><div class="goal-menu" data-goal-menu="${esc(id)}"><button type="button" class="goal-menu-trigger" id="${esc(id)}" data-action="goal-menu-toggle" aria-label="切换目标：${esc(current.title)}" aria-haspopup="menu" aria-expanded="false" aria-controls="${esc(id)}-options"><span>${esc(current.title)}</span></button><div class="goal-menu-options" id="${esc(id)}-options" role="menu" aria-label="目标选项" hidden>${options}</div></div><button class="goal-add-button" data-action="new-goal">新建</button></div></div>`;
}
function demoModel(key=activeGoal) {
  return key==='finance'?financeView(finance):healthView(state);
}
function home() {
  const picker=goalMenu('goal-select',activeGoal,[{id:'health',title:'健康 · 每周运动'},{id:'finance',title:'理财 · 应急储备'}]);
  const model=demoModel();
  const health=activeGoal!=='finance';
  const connection=model.connection;
  return `<div class="app-shell">${topbar()}<main class="content">${picker}
    <section class="goal-card"><div class="goal-card-top"><span class="eyebrow">${esc(model.category)}</span></div><h1>${esc(model.title)}</h1><div class="goal-numbers"><strong>${esc(model.measure)}</strong><span>${esc(model.measureUnit)}</span></div>
    <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${model.percent}" aria-label="目标进度"><span style="width:${model.percent}%"></span></div><p class="progress-caption">${esc(model.progressText)}</p><p class="goal-note">${esc(model.note)}</p></section>
    <section class="task-section" aria-label="动态任务"><div class="section-heading"><h2>动态任务</h2></div><div class="focus-task"><h3>${esc(model.primary.title)}</h3><p>${esc(model.primary.detail)}</p></div>
    ${model.secondary.length?`<div class="task-list">${model.secondary.map(task=>`<div class="task-row"><div><strong>${esc(task.title)}</strong><p>${esc(task.detail)}</p></div><div class="task-row-status">${esc(task.status)}</div></div>`).join('')}</div>`:''}</section>
    ${connection?`<section class="connection-section" aria-label="连接来源"><div class="section-heading"><h2>连接数据源</h2></div>
    ${sourceCard(health?'♥':'¥',connection.name,{kind:connection.kind,label:connection.label,detail:connection.detail},
      {id:health?'connect-health':connection.kind==='demo'?'finance-event':'connect-finance',label:connection.action})}
    ${health&&['demo','healthkit'].includes(state.source)?`<button class="minor-action" data-action="clear-health-data">${state.source==='healthkit'?'清除本机健康摘要':'退出健康演示数据'}</button>`:''}</section>`:''}</main><footer>Along · 一起，慢慢向前</footer></div>`;
}

function lastMessageScrollTop(scroller) {
  if (!scroller) return 0;
  const messages=scroller.querySelectorAll?.('.agent-message')||[];
  const last=messages[messages.length-1];
  if (!last||typeof last.getBoundingClientRect!=='function'||typeof scroller.getBoundingClientRect!=='function')
    return scroller.scrollHeight||0;
  const delta=last.getBoundingClientRect().bottom-scroller.getBoundingClientRect().bottom;
  const top=scroller.scrollTop+delta;
  return Math.min(Math.max(0,top),Math.max(0,scroller.scrollHeight-scroller.clientHeight));
}
function pairForm() {
  const unavailable=pairingDeviceHint()?' disabled':'';
  return `<form id="pair-form"><input name="baseURL" type="url" aria-label="Along 服务地址" placeholder="Along 服务地址" value="${esc(agentConfig.baseURL||'')}" required${unavailable}><input name="code" aria-label="一次性连接码" placeholder="一次性连接码" inputmode="numeric" required${unavailable}><button class="button"${connectionBusy?' disabled':unavailable}>${agentConfig.token?'重新配对':'连接 Along'}</button></form>`;
}
function connectionSetup(error) {
  const label=pairingDeviceHint()||(error?`连接需处理 · ${error}`:'Along 连接');
  return `<details class="agent-setup" data-agent-connection><summary>${esc(label)}</summary>${pairForm()}</details>`;
}
// 设置页的三个功能都用同一批既有流程：健康与 OKX 走原生桥接的既有授权，
// 配对走既有的 /pair 与 Keychain 凭据。设置页只做状态汇总与入口，不新造连接逻辑。
function healthSourceStatus() {
  if (nativeHealthStatus==='checking') return {label:'检查中',kind:'pending',detail:'正在确认本机健康读取权限。'};
  if (nativeHealthStatus==='unlinked') return {label:'未连接',kind:'none',detail:'本机没有可用的健康数据授权，可以重新连接。'};
  if (nativeHealthStatus==='unavailable') return {label:'读取失败',kind:'error',detail:'暂时读不到本机健康数据，可以重试。'};
  if (state.source==='demo') return {label:'演示数据',kind:'demo',detail:'当前是演示数据，没有连接真实健康数据。'};
  if (state.source==='healthkit') {
    const types=state.snapshot?.selectedTypes?.length??0;
    // 选了类型却读不到任何数值：这台机现在拿不到健康记录（没样本、权限被撤、
    // 或读取失败）。这时不能说「已连接」——那会让用户以为数据已经接上了。
    // 空读数按 health.mjs 的口径不算「用户没有数据」，所以要看真实读数而不是状态位。
    if (!summaryHasData(state.snapshot)) return {label:'无可读取记录',kind:'error',detail:`已选 ${types} 项，但本机读不到数值。请检查系统健康权限或「健康」App 里是否有记录。`};
    return state.snapshot?.contextReviewAllowed===true
      ? {label:'已连接',kind:'real',detail:`已选 ${types} 项 · 已允许 Agent 评估`}
      : {label:'已导入',kind:'none',detail:`已选 ${types} 项 · 尚未允许 Agent 评估`};
  }
  return {label:'未连接',kind:'none',detail:'在 iPhone 上选择要读取的健康数据后导入本机。'};
}
function okxSourceStatus(goal) {
  const status=okxStates.get(goal.id);
  // 设置页可能显示的不是当前选中的目标，所以要说清这是哪个目标的 OKX。
  const where=goal?.title?`「${goal.title}」`:'';
  if (!status) return {label:'未连接',kind:'none',detail:`${where}只读接入 · 尚未连接`};
  if (status.error) return {label:'连接失败',kind:'error',detail:`${where}连接状态暂不可用，可以重试。`};
  if (status.state==='connected') return {label:'已连接',kind:status.syncState==='received'?'real':'pending',detail:`${where}只读 · ${status.syncState==='received'?'云端已收到摘要':'等待同步到云端'}`};
  // 本机已经停了采集、但撤回还排着队等 Host 收尾：这跟「从没连过」不是一回事，
  // 不能混成同一句话（原生 PhoneSourceCoordinator 的 syncState 就是这么分的）。
  if (status.syncState==='pending') return {label:'已停止采集',kind:'pending',detail:`${where}本机已停止采集，撤回仍待 Host 接收。`};
  // 原生在收到断开回执时把对应序号记为已接收并转 stopped，所以 disconnected+received
  // 说的是「撤回已获 Host 接收」，不是「最后一份摘要已被接收」。
  if (status.syncState==='received') return {label:'已停止采集',kind:'none',detail:`${where}本机已停止采集，撤回已获 Host 接收。`};
  return {label:'未连接',kind:'none',detail:`${where}只读接入 · 尚未连接`};
}
// 服务状态按「可观测结果」分类，不靠猜：
//   401/403 → 凭据失效，下一步是重新配对；
//   5xx     → 服务暂不可用（Agent 未就绪），下一步是稍后重试；
//   没有状态码 → 请求没到 Host，下一步是查网络和服务地址。
// 配对本身成功（凭据已存）时，卡片要说「已配对」，不能说「连接需处理」——
// 那会让用户以为配对没成，白白重配一遍。
function serverStatusView() {
  if (!agentConfig.token) return {label:'未配对',kind:'none',detail:pairingDeviceHint()||'还没有连接 Along 服务。'};
  if (agentConnection.status==='ready') return {label:'已连接',kind:'real',detail:`${agentConfig.baseURL||''}`};
  if (agentConnection.status==='error') {
    const code=agentConnection.httpStatus;
    const reason=agentConnection.error||'连接检查失败';
    if (agentConnection.incompatible||code===426) return {label:'已配对',kind:'error',detail:reason};
    if (code===401||code===403) return {label:'已配对',kind:'error',detail:`凭据已失效，需要重新配对：${reason}`};
    if (typeof code==='number'&&code>=500) return {label:'已配对',kind:'error',detail:`服务暂不可用（Agent 未就绪）：${reason}`};
    // 拿不到状态码：请求多半没到 Host（网络不通、地址不对、服务没起）。
    // 原生给的传输错误文案本身会说清是哪一种，这里不再替它猜。
    return {label:'已配对',kind:'error',detail:`服务暂不可用，暂时联系不上 Along 服务：${reason}`};
  }
  return {label:'检查中',kind:'pending',detail:'正在验证 Along 服务。'};
}
// OKX 的入口跟着「本人获推荐的目标」走：设置页不该要求用户先切目标才管得到 OKX。
// 但只有活跃目标能接 OKX——Host 明确要求目标与修订都活跃，
// 已归档目标即使还留着推荐，也不该给出连不上的连接按钮。
function okxGoal() {
  const view=eventWorkspace?.view();
  if (!view) return null;
  const goals=view.goals||{};
  const list=(Array.isArray(goals)?goals:Object.values(goals)).filter(goal=>goal?.status==='active');
  const active=list.find(goal=>goal.id===view.activeGoalId);
  const hasOkx=goal=>!!goal?.dataSources?.some(source=>source.provider==='okx');
  if (hasOkx(active)) return active;
  return list.find(hasOkx)||null;
}
function settingsSourceIcon(kind) {
  const paths={
    health:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8Z"/>',
    location:'<circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  };
  return `<svg viewBox="0 0 24 24" focusable="false">${paths[kind]}</svg>`;
}
function sourceCard(symbol,name,status,action,settings=false) {
  const manage=settings&&action.label==='管理';
  const quiet=settings&&(manage||action.label==='刷新');
  return `<div class="connection-card${settings?' settings-source-card':''}"><div class="connection-symbol" aria-hidden="true">${symbol}</div><div class="connection-copy"><div class="connection-name"><strong>${esc(name)}</strong><span class="source-tag ${esc(status.kind)}">${esc(status.label)}</span></div><p>${esc(status.detail)}</p></div><button class="agent-action connection-agent-action${quiet?' settings-quiet-action':''}" data-action="${esc(action.id)}" ${action.disabled?'disabled':''}>${esc(action.label)}${manage?'<span class="settings-action-chevron" aria-hidden="true">›</span>':''}</button></div>`;
}
async function updateLocationStatus(action='status') {
  const bridge=window.AlongAgentBridge;
  if (!bridge?.location) return;
  const request=++locationStatusRequest;
  try {
    const value=await bridge.location(action);
    if (request!==locationStatusRequest) return;
    nativeLocationStatus=value;
  } catch {
    if (request!==locationStatusRequest) return;
    nativeLocationStatus={permission:'unavailable'};
  }
  if (screen==='settings') render();
}

window.addEventListener('along-location-status',()=>{
  if (screen==='settings') void updateLocationStatus();
});

function locationSourceCard() {
  if (!window.AlongAgentBridge?.location) return '';
  const current=nativeLocationStatus;
  const icon=settingsSourceIcon('location');
  const states={
    unpaired:{label:'未配对',kind:'none',detail:'配对 Along 后即可连接。',disabled:true},
    off:{label:'未连接',kind:'none',detail:'读取当前位置和系统到访记录。',action:'连接'},
    restricted:{label:'系统限制',kind:'error',detail:'这台 iPhone 无法授权 Along 使用位置。',disabled:true},
    denied:{label:'未授权',kind:'error',detail:'在 iPhone 设置中允许 Along 使用位置。',action:'打开设置'},
    unavailable:{label:'读取失败',kind:'error',detail:'暂时无法读取位置连接状态。',action:'重试'},
  };
  const permission=current?.permission;
  const state=states[permission];
  if (state) return sourceCard(icon,'地理位置',state,{id:'settings-location',label:state.action??'连接',disabled:state.disabled},true);
  if (permission!=='foreground'&&permission!=='always') {
    return sourceCard(icon,'地理位置',{label:'检查中',kind:'pending',detail:'正在读取 iPhone 定位权限。'},
      {id:'settings-location',label:'连接',disabled:true},true);
  }
  const detail=permission==='always'?'当前位置与系统到访':'当前位置';
  const status=current.pending?{label:'等待同步',kind:'pending'}
    :current.error?{label:'采集或同步失败',kind:'error'}
    :current.last_synced_at?{label:'已连接',kind:'real'}
    :{label:'已授权',kind:'none'};
  const label=permission==='foreground'?'允许后台':current.pending||current.error?'重试':'刷新';
  return sourceCard(icon,'地理位置',{...status,detail},{id:'settings-location',label},true);
}

function clearMemoryDocument() {
  memoryDocument=null;
  memoryRequest=null;
  memoryFailed=false;
}

function refreshChangedMemory() {
  if (screen!=='memory') return;
  clearMemoryDocument();
  render();
  void readMemoryDocument();
}

async function readMemoryDocument() {
  if (screen!=='memory'||memoryRequest) return;
  const config=agentConfig,userId=currentUserId(),workspace=eventWorkspace?.workspaceVersion();
  if (!userId||!config.token) return;
  if (memoryOffline) {
    if (!memoryFailed) {memoryFailed=true;render();}
    return;
  }
  const request={};
  memoryRequest=request;
  const current=()=>screen==='memory'&&memoryRequest===request&&agentConfig===config&&currentUserId()===userId;
  try {
    const value=await agentCall(config,'/memory/document',{});
    if (!current()) return;
    const nowWorkspace=eventWorkspace?.workspaceVersion();
    if (!value||typeof value.version!=='string'||!/^[a-f0-9]{64}$/.test(value.version)||
        !Number.isSafeInteger(value.workspace_version)||value.workspace_version<0||
        (value.updated_at!==null&&(typeof value.updated_at!=='string'||!Number.isFinite(Date.parse(value.updated_at))))||
        !Array.isArray(value.sections)||value.sections.some(section=>!section||typeof section.title!=='string'||
          !Array.isArray(section.paragraphs)||section.paragraphs.some(paragraph=>typeof paragraph!=='string'))) throw Error('记忆文档响应无效');
    if (value.workspace_version<Math.max(nowWorkspace??workspace??0,memoryDocument?.workspace_version??0)) {
      if (!memoryDocument) throw Error('记忆文档版本已过期');
      return;
    }
    const changed=memoryFailed||memoryDocument?.version!==value.version||memoryDocument?.updated_at!==value.updated_at||
      memoryDocument?.workspace_version!==value.workspace_version;
    memoryDocument=value;
    memoryFailed=false;
    if (changed) render();
  } catch {
    if (!current()) return;
    const changed=memoryDocument!==null||!memoryFailed;
    memoryDocument=null;
    memoryFailed=true;
    if (changed) render();
  } finally {
    if (memoryRequest===request) memoryRequest=null;
  }
}

function memoryPage() {
  const value=memoryDocument;
  const updated=value?.updated_at?new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value.updated_at)):'';
  const body=memoryFailed?'<p role="status">暂时读不到记忆文档。</p><button class="agent-action memory-retry" data-action="memory-retry">重试</button>'
    :!currentUserId()?'<p role="status">连接 Along 后查看个人记忆。</p>'
    :!value?'<p role="status">正在读取记忆…</p>'
    :!value.sections.length?'<p role="status">还没有记录下来的记忆。</p>'
    :value.sections.map(section=>`<section><h3>${esc(section.title)}</h3>${section.paragraphs.map(text=>`<p>${esc(text)}</p>`).join('')}</section>`).join('');
  return `<div class="app-shell">${topbar()}<main class="content settings-content memory-page">
    <div class="settings-header">${backButton('memory-back','返回设置')}<h1>记忆库</h1></div>
    <article class="memory-card">
      <header class="memory-card-header"><h2>我的记忆</h2>${updated?`<p class="memory-date">最后更新 ${esc(updated)}</p>`:''}</header>
      <div class="memory-document">${body}</div>
    </article>
  </main></div>`;
}

function settingsPage(pairOpen=false) {
  const nickname=profileNickname();
  // 正在输入的昵称先记在草稿里：后台同步会重画整页，不能把用户打到一半的字抹掉。
  // 草稿只在它所属的作用域里有效：换绑之后回到别的身份，就该看到那边已存的（或空的）值。
  const scope=currentProfileScope();
  const draft=nicknameDraftScope===scope?(nicknameDraft??nickname):nickname;
  const nicknameDirty=cleanNickname(draft)!==nickname;
  const userId=currentUserId();
  const health=healthSourceStatus();
  const healthAction=eventWorkspace?'event-health-connect':'connect-health';
  const healthButton=health.kind==='real'?{id:healthAction,label:'管理'}
    :(health.label==='读取失败'||health.label==='无可读取记录')?{id:'settings-retry-health',label:'重试'}
    :{id:healthAction,label:'连接'};
  const okx=okxGoal();
  if (okx) queueOkxStatus(okx.id);
  const serverLabel=serverStatusView();
  return `<div class="app-shell">${topbar()}
  <main class="content settings-content">
    <div class="settings-header">${backButton('settings-back','返回')}<h1>设置</h1></div>
    <section class="settings-section" aria-label="账号">
      <div class="section-heading"><h2>账号</h2></div>
      <div class="settings-account-card">
        <div class="settings-nickname">
          <form id="nickname-form" class="settings-form" data-scope="${esc(scope)}">
            <input name="nickname" type="text" maxlength="${NICKNAME_MAX}" aria-label="昵称" placeholder="你的昵称" value="${esc(draft)}">
            <button class="button" type="submit" ${connectionBusy||!nicknameDirty?'disabled':''}>保存</button>
          </form>
          ${userId?'':'<p class="settings-note">还没有配对 Along。昵称先保存在本机，配对后归到该身份下。</p>'}
        </div>
        <button class="settings-memory-link" data-action="memory-open">
          <span class="settings-memory-symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6.5 3.75h8.5a2 2 0 0 1 2 2v14.5H8.5a2 2 0 0 1-2-2V3.75Z"/><path d="M6.5 16.25H17M9.5 8h4.5M9.5 11h4.5"/></svg></span>
          <span class="settings-memory-text"><strong>我的记忆</strong><span class="settings-memory-copy">查看 Along 记住的背景与偏好</span></span>
          <span class="settings-memory-chevron" aria-hidden="true">›</span>
        </button>
      </div>
    </section>
    <section class="settings-section" aria-label="数据源">
      <div class="section-heading"><h2>数据源</h2></div>
      ${sourceCard(settingsSourceIcon('health'),'Apple Health',health,healthButton,true)}
      ${locationSourceCard()}
      ${okx?sourceCard('O','OKX',okxSourceStatus(okx),{id:'event-okx-connect',label:okxStates.get(okx.id)?.state==='connected'?'管理':'连接'},true):''}
    </section>
    <section class="settings-section" aria-label="Along 服务">
      <div class="section-heading"><h2>Along 服务</h2></div>
      <div class="settings-service-card"><div class="settings-service-head"><div class="settings-service-status ${esc(serverLabel.kind)}"><i aria-hidden="true"></i><strong>${esc(serverLabel.label)}</strong></div>${agentConfig.token&&agentConnection.status!=='ready'?`<button class="agent-action settings-retry-action" data-action="settings-retry-connection" ${connectionBusy?'disabled':''}>重试连接</button>`:''}</div><p>${esc(serverLabel.detail)}</p></div>
      <details class="agent-setup settings-pair" data-agent-connection data-settings-pair${!agentConfig.token||pairOpen?' open':''}><summary>${agentConfig.token?'重新配对':'连接 Along'}</summary>${pairForm()}</details>
    </section>
    ${eventWorkspace&&agentConnection.workspaceReset===1?`<section class="settings-section settings-reset-section" aria-label="重置目标和任务">
      <button class="button secondary settings-reset-button" data-action="workspace-reset" ${resetSubmitting||connectionBusy?'disabled':''}>${resetSubmitting?'重置中…':eventWorkspace.pendingReset()?'正在确认重置结果 · 重试':'重置目标和任务'}</button>
    </section>`:''}
  </main></div>`;
}
function connectionPage() {
  const status=serverStatusView();
  return `<div class="app-shell">${topbar()}<main class="content">${backButton('agent-back','返回目标')}
    <div class="agent-title"><h1>连接 Along</h1></div>
    ${agentConfig.token?`<p role="status">${esc(status.detail)}</p><button class="agent-action" data-action="settings-retry-connection">重试连接</button>`:''}
    ${connectionSetup(agentConnection.error)}</main></div>`;
}

function eventDataSources(goal) {
  if (!goal) return '';
  const sources=goal.dataSources.length?goal.dataSources:goal.domain==='health'
    ?[{provider:'apple-health',status:'recommended',reason:'使用所选健康摘要跟进这个目标。'}]:[];
  if (!sources.length) return '';
  return `<section class="connection-section" aria-label="连接数据源"><div class="section-heading"><h2>连接数据源</h2></div>${sources.map(source=>{
    const provider=dataSourceProvider(source.provider);
    const health=source.provider==='apple-health';
    if(!health) queueOkxStatus(goal.id);
    const okx=okxStates.get(goal.id);
    const connected=health?state.source==='healthkit'&&state.snapshot?.contextReviewAllowed:okx?.state==='connected';
    const detail=health?(connected?'所选健康摘要变化后，Along 会自动跟进。':'连接所选健康摘要，让 Along 随变化自动跟进。')
      :okx?.error?'连接状态暂不可用，请打开管理重试。':connected?(okx?.syncState==='received'?'只读 · iPhone 已连接，云端已接收摘要':'只读 · iPhone 已连接，等待同步至云端'):'只读接入 · 尚未连接';
    const action=health?`<button class="agent-action connection-agent-action" data-action="event-health-connect">${connected?'管理':'连接'}</button>`
      :`<button class="agent-action connection-agent-action" data-action="event-okx-connect">${connected?'管理连接':'连接'}</button>`;
    return `<div class="connection-card"><div class="connection-symbol" aria-hidden="true">${provider.symbol}</div><div class="connection-copy"><div class="connection-name"><strong>${provider.name}</strong><span class="source-tag">Agent 推荐</span></div><p>${esc(source.reason)}</p><p>${detail}</p></div>${action}</div>`;
  }).join('')}</section>`;
}
// 原生把 OKX 状态分成 received / pending / none 三档（PhoneSourceCoordinator.snapshot）：
// pending 不只是「还没同步」，也包括「本机已停采集、撤回还排着队等 Host 收尾」。
// 三档必须原样带到页面，不能压成两档。
function okxSyncState(value){return value?.syncState==='received'?'received':value?.syncState==='pending'?'pending':'none';}
function queueOkxStatus(goalId) {
  if(!window.AlongAgentBridge?.source||okxPending.has(goalId))return;
  // 缓存在设置页重开时是过期的（Host 可能已经收过摘要、原生也可能已排队撤回），
  // 所以标记为「待回读」的目标一定要重新问一次原生。
  if(okxStates.has(goalId)&&!okxStale.has(goalId))return;
  const binding=eventWorkspaceBinding;
  const request={};
  okxPending.set(goalId,request);
  const current=()=>binding===eventWorkspaceBinding&&okxPending.get(goalId)===request;
  void Promise.resolve().then(()=>window.AlongAgentBridge.source('status',goalId)).then(value=>{
    if(current())okxStates.set(goalId,{state:value?.provider==='okx'&&value.state==='connected'?'connected':'disconnected',syncState:okxSyncState(value)});
  }).catch(()=>{if(current())okxStates.set(goalId,{error:true});}).finally(()=>{
    if(current()){okxPending.delete(goalId);okxStale.delete(goalId);render();}
  });
}
async function connectOkx(goalId) {
  const goal=eventWorkspace?.view().goals[goalId];
  if(!goal?.dataSources?.some(s=>s.provider==='okx'))return;
  if(!window.AlongAgentBridge?.source){notice('请在 iPhone Along App 中连接 OKX');return;}
  if(okxPending.get(goalId)?.connect)return;
  const binding=eventWorkspaceBinding,request={connect:true};
  okxPending.set(goalId,request);
  const current=()=>binding===eventWorkspaceBinding&&okxPending.get(goalId)===request;
  try {
    const value=await window.AlongAgentBridge.source('connect',goalId);
    if(current())okxStates.set(goalId,{state:value?.provider==='okx'&&value.state==='connected'?'connected':'disconnected',syncState:okxSyncState(value)});
  }catch{if(current())notice('无法打开连接，请检查 Along 服务后重试');}
  if(current()){okxPending.delete(goalId);render();}
}
function showCompletedTasks(results) {
  const completed=results.filter(r=>r.kind==='task_completed');
  if(!completed.length)return;
  const {goalId,taskId,occurrenceId}=completed[0];
  const task=eventWorkspace.taskById(goalId,taskId,occurrenceId);
  if(task)notice(completed.length===1?`已完成 · ${taskHeading(task)}`:`${completed.length} 项任务已完成`);
}
async function syncEventNotifications(value,binding) {
  if (binding!==eventWorkspaceBinding) return;
  const projection=JSON.stringify(value);
  if (projection===lastNotificationProjection && Date.now()-lastNotificationCheck<30_000) return;
  const generation=notificationGeneration;
  const response=await window.AlongAgentBridge.notification('eventTaskSync',value);
  if (binding!==eventWorkspaceBinding||generation!==notificationGeneration) return;
  lastNotificationProjection=projection;lastNotificationCheck=Date.now();
  if (response?.notificationsAllowed===false) showCompletedTasks(value.results);
  if (response?.route) await openEventNotification(response.route,true);
}
async function openEventNotification(route,synced=false) {
  if (!eventWorkspace||route?.userId!==eventWorkspace.view().userId||route.bindingScopeId&&route.bindingScopeId!==agentConfig.bindingScopeId||
    !['reminder','reminder_due','recommendation_ready','task_result','task_completed'].includes(route.kind)) return;
  if (synced&&settledNotificationId===route.eventId) return;
  if (!synced) settledNotificationId=null;
  const workspace=eventWorkspace;
  const previous=pendingNotificationOpen;
  const sameRoute=previous?.route.eventId===route.eventId&&previous.route.goalId===route.goalId&&
    previous.route.taskId===route.taskId&&previous.route.occurrenceId===route.occurrenceId;
  const intent={route,waitingForMessage:false,lookup:synced&&sameRoute?previous.lookup:{seen:new Set()}};
  pendingNotificationOpen=intent;
  const current=()=>pendingNotificationOpen===intent&&workspace===eventWorkspace;
  if (!synced&&(nativePage||agentConnection.workspaceReset===1||eventWorkspace.workspaceVersion())) {
    if (agentConnection.status==='checking') await initialConnectionCheck;
    if (!current()||agentConnection.status!=='ready') return;
    await workspace.sync();
    if (!current()||workspace.view().error) return;
  }
  const goal=eventWorkspace.view().goals[route.goalId];
  if (!goal||goal.status!=='active') {
    if (eventWorkspace.goalDeleted(route.goalId)) return;
    if (eventWorkspace.workspaceVersion()) {pendingNotificationOpen=null;screen='home';render();}
    else if (!synced&&['recommendation_ready','task_result'].includes(route.kind)) {
      intent.waitingForMessage=true;void eventWorkspace.sync();
    }
    return;
  }
  const recommendationMessage=eventWorkspace.view().messages.find(m=>m.goalId===route.goalId&&m.notificationEventId===route.eventId);
  if (['recommendation_ready','task_result'].includes(route.kind)&&!recommendationMessage) {
    intent.waitingForMessage=true;
    if (!synced) void eventWorkspace.sync();
    return;
  }
  const linkedTaskId=route.taskId??recommendationMessage?.taskId;
  // 通知指向的任务可能在按需翻页取回的那部分里：快照与分页缓存都算数。
  let task=workspace.taskById(goal.id,linkedTaskId,route.occurrenceId);
  if (!task&&linkedTaskId) {
    try { task=await workspace.loadNotificationTask(goal.id,linkedTaskId,route.occurrenceId,intent.lookup,current); } catch { return; }
    if (!current()||!task) return;
  }
  if (route.occurrenceId!==undefined&&route.occurrenceId!==task?.occurrence?.id) return;
  if(route.kind==='task_completed'&&!healthCompletionRelevant(route,goal,task))return;
  const recommendation=Boolean(recommendationMessage?.recommendation);
  // A result can never cross a task boundary merely because the goal matches.
  const matchesResult=!recommendation||recommendationMessage.taskId===task?.id;
  if (recommendation&&!matchesResult||recommendationMessage?.taskId&&route.taskId&&recommendationMessage.taskId!==route.taskId) return;
  pendingNotificationOpen=null;
  settledNotificationId=route.eventId;
  waitingForSavedGoal=false;
  eventWorkspace.select(goal.id);
  focusedEventRecommendation=recommendation&&matchesResult?recommendationMessage.eventId:null;
  selectedEventTaskId=task?.id??null;selectedOccurrenceId=route.occurrenceId;
  taskListEntry=null;
  screen=task&&goal.status==='active'?'task':'home';render();
  if (task) {
    const target=(recommendation&&matchesResult?document.getElementById('event-message-'+route.eventId):null)
      ??(task.occurrence?document.getElementById('event-task-'+task.occurrence.id):null)
      ??document.getElementById('event-task-'+task.id);
    target?.focus?.({preventScroll:true});target?.scrollIntoView?.({block:'center'});
  }
  await window.AlongAgentBridge.notification('eventTaskOpened',{eventId:route.eventId,userId:route.userId,
    goalId:goal.id,taskId:task?.id??null});
}
function taskReminderLine(task,goalTasks) {
  if (task.status==='open'&&taskConditionsPending(task,goalTasks)) return task.occurrence?'':'<p>等待条件</p>';
  const plan=task.reminderPlan;
  const executionOnly=task.trigger?.actor==='agent'&&task.trigger.notifyBefore===false;
  const next=task.scheduledAt?esc(eventTaskStamp(task.scheduledAt,plan?.timezone)):'';
  if (!plan) return next?`<p>${next}</p>`:'';
  if (task.status!=='open') return '';
  if (plan.state==='needs_time') return `<p>${executionOnly?'执行时间待补':'提醒时间待补'} · ${esc(plan.question)}</p>`;
  if (plan.state==='off') return plan.reason==='opt_out'?'<p>已关闭提醒</p>':'';
  const frequency=plan.repeat==='weekly'?'每周'+'一二三四五六日'[plan.weekday-1]:plan.repeat==='daily'?'每天':'一次';
  const future=Date.parse(task.scheduledAt)>(eventWorkspace?.taskNow()??Date.now());
  const clock=esc(new Date(plan.wallTime??task.scheduledAt).toLocaleTimeString('zh-CN',{
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',...(plan.timezone?{timeZone:plan.timezone,timeZoneName:'short'}:{})}));
  const timing=future?`下次 ${next} · ${frequency}`:plan.repeat==='once'?`计划于 ${next}`:`${frequency} ${clock}`;
  if (executionOnly) return `<p>执行安排 · ${timing}</p><p>结果保存在任务详情</p>`;
  return `<p>${plan.source==='agent'?'Agent 安排':'你指定的提醒'} · ${timing}</p><p>${esc(plan.explanation)}</p>`;
}
function eventTaskStamp(value,timezone) {
  // 主机给的时区不保证是合法 IANA 时区（建议里的 timezone 只校验了长度）：非法值会让 Intl 抛
  // RangeError，整个 render() 挂掉——而且这条坏数据已经写进本地缓存，冷启动照样崩。脏时区只降级
  // 成本地时区显示，不崩页（与 formatStamp 上方注释同一条红线）。
  let zone={},named='';
  if (timezone) {
    try { new Intl.DateTimeFormat('en-US',{timeZone:timezone}); zone={timeZone:timezone}; named=timezone; }
    catch { /* 非法时区：按本地时区显示 */ }
  }
  const year=new Intl.DateTimeFormat('en-US',{year:'numeric',...zone});
  const date=new Date(value);
  // formatStamp 的口径是「无效时间显示 —」。年份要不要带出来必须先算，但不能让无效日期进
  // Intl.format：那会抛 RangeError，整个 render() 挂掉，界面停在旧页面上再也动不了
  // （与 formatStamp 上方注释同一条红线）。主机可以给出没有时间的记录：目标内的建议在
  // 带 occurrenceId 时不要求 scheduledAt（event-workspace.mjs 的 cleanSuggestions）。
  const crossYear=Number.isFinite(date.getTime())&&year.format(date)!==year.format(new Date());
  const stamp=formatStamp(value,{...(crossYear?{year:'numeric'}:{}),
    month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',...zone});
  if (stamp==='—') return stamp;
  const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  return named&&named!==localZone?`${stamp}（${named==='Asia/Shanghai'?'北京时间':named}）`:stamp;
}
function eventTaskTime(task) {
  if(task.status==='done'&&task.execution?.records?.[0]?.executedAt)return eventTaskStamp(task.execution.records[0].executedAt,task.reminderPlan?.timezone);
  if(task.trigger&&task.trigger.kind!=='time')return task.trigger.label;
  if (!task.scheduledAt) return '待安排';
  const plan=task.reminderPlan;
  if (plan?.state==='scheduled'&&['daily','weekly'].includes(plan.repeat)&&Date.parse(task.scheduledAt)<=(eventWorkspace?.taskNow()??Date.now())) {
    const day=plan.repeat==='daily'?'每天':'每周'+'一二三四五六日'[plan.weekday-1];
    return day+' '+new Date(plan.wallTime??task.scheduledAt).toLocaleTimeString('zh-CN',{
      hour:'2-digit',minute:'2-digit',hourCycle:'h23',...(plan.timezone?{timeZone:plan.timezone,timeZoneName:'short'}:{})});
  }
  return eventTaskStamp(task.scheduledAt,task.reminderPlan?.timezone);
}
function suggestionChoices(occurrenceId) {
  const view=eventWorkspace.view();
  const goal=view.goals[view.activeGoalId];
  return (goal?.suggestions??[]).filter(s=>s.occurrenceId===occurrenceId&&Date.parse(s.expiresAt)>eventWorkspace.taskNow()).map(s=>{
    const pending=eventWorkspace.pendingSuggestion(s);
    // 各类建议共用下方提交入口的可操作时间判定。
    const open=suggestionActionOpen(goal,s,eventWorkspace.taskNow());
    const control=(choice,label,option)=>open?`<button class="task-detail-link" data-action="event-suggestion" data-id="${esc(s.id)}" data-version="${s.version}" data-choice="${choice}" ${option?`data-option="${esc(option)}"`:''} ${pending?'disabled':''}>${label}</button>`:'';
    return `<section class="event-suggestion">${s.title?`<strong>${esc(s.title)}</strong><p>${esc(s.detail)}</p><p>${esc(eventTaskStamp(s.scheduledAt,s.timezone))}</p>`:''}${s.options.map(o=>`<p>${esc(o.title)}${o.reason?' · '+esc(o.reason):''}${o.conditions?.length?' · '+esc(o.conditions.join('，')):''} ${control('accepted','接受',o.id)}</p>`).join('')}${pending?'提交中':control('ignored','忽略')}</section>`;
  }).join('');
}
function taskHeading(task) {
  const occurrence=task.occurrence;
  if (occurrence?.steps) return `走满 ${occurrence.steps.target.toLocaleString('zh-CN')} 步`;
  const source=(occurrence?.arrangement.title??task.content).trim();
  const [firstLine]=source.split(/\r?\n/);
  if (firstLine!==source) return incompleteHeading(firstLine)?source:firstLine.trim();
  // 旧任务常把说明塞在括号里，里面也可能有冒号或分号。先识别附注，再找标题边界。
  if (source.length<=24) return source;
  const main=source.replace(/[（(]([^（）()]+)[）)]/gu,(note,body,offset)=>{
    if (/前提|仅限|只在|除非|只有|必须|不得|禁止/u.test(body)) return note;
    if (/^(?:约\s*\d|预计用时|是否|(?:候选|备选|备注|已确认|[^：；，（）]{0,4}路线)[：:])/u.test(body)) return '';
    // 有些附注重复了标题里的对象，再以分号列出它的说明。
    const repeated=body.match(/^(\p{Script=Han}{4})[^；;]*[；;]/u);
    if (repeated && source.slice(0,offset).includes(repeated[1])) return '';
    return note;
  });
  const boundary=/[：；;。，,]|:\s+/.exec(main);
  if (!boundary) return main.trim()||source;
  const action=main.slice(0,boundary.index).trim();
  if (!action || incompleteHeading(action) || /[（(][^（）()]*$/u.test(action)) return source;
  const extra=main.slice(boundary.index+boundary[0].length).trim();
  const elaborates=/^[：:]/u.test(boundary[0]);
  // 分号和逗号也可能连接两个必做动作。只将明确的附注或操作细节折入详情。
  const logistics=/^(?:[^，。；（）]{2,10}(?:时|前|后)(?:选|查询|自查|检查)|若已|备选[：:]|备注[：:])/u.test(extra);
  const caution=boundary[0]==='。' && main!==source && /^(?:注意|请勿|切勿|不要在)/u.test(extra);
  if (elaborates || logistics || caution || !extra) return action;
  return main.trim()||source;
}
function incompleteHeading(text) {
  return /^(?:如果|若|当|除非|仅当|只有|因为|为了|根据|首先|先|注意[：:]?|if\b|when\b|unless\b)/iu.test(text)
    || /(?:[，,:：]|的话|时|之前|之后|前提下)$/u.test(text);
}

function taskRequirements(task,title) {
  const arrangement=task.occurrence?.arrangement;
  const original=arrangement?.title??task.content;
  const full=task.occurrence?.steps && task.content.startsWith(original)?task.content:original;
  const lines=full.trim().split(/\r?\n/);
  const requirements=lines[0]===title?lines.slice(1):[full];
  if (task.occurrence?.steps && task.content!==full) requirements.push(task.content);
  if (arrangement) requirements.push(arrangement.detail);
  return [...new Set(requirements)].filter(line=>line && line!==title).map(line=>`<p>${esc(line)}</p>`).join('');
}
function feedbackStatus(feedback) {
  if (!feedback) return '';
  if (feedback.outcome==='failed') return '未受理 · 可重试';
  if (feedback.outcome==='unknown') return '待完成 · 未取得回执';
  if (feedback.choice==='recorded') return '操作已受理 · 待核对结果';
  const label=feedback.choice==='completed'?'已完成':'已忽略';
  return feedback.outcome==='queued'?label+' · 待同步':label+' · 已受理';
}
function occurrenceFeedback(task) {
  const o=task.occurrence,a=o.arrangement,now=eventWorkspace.taskNow();
  const goal=eventWorkspace.view().goals[task.goalId];
  const blocked=taskConditionsPending(task,goal.tasks);
  const actions=task.status==='open'&&task.trigger?.actor==='user'&&!blocked?occurrenceActions(o,now):[];
  const feedback=eventWorkspace.taskFeedback(task);
  const buttons=feedback&&feedback.outcome!=='failed'?'':actions.map(action=>`<button class="task-detail-link" data-action="event-occurrence-action" data-choice="${action}" data-task-id="${esc(task.id)}" data-occurrence-id="${esc(o.id)}" data-revision="${o.revision}">${action==='completed'?'完成':'忽略'}</button>`).join('');
  let status;
  if (o.result==='completed') status=o.completionSource==='health'?'已完成 · 健康数据已确认':'已完成';
  else if (o.result==='ignored') status='已忽略';
  else if (o.result==='skipped') status='已跳过';
  else if (o.result==='missed'||o.result==='unconfirmed'&&(o.sleep||o.health)) status='未完成';
  else if (o.walking&&task.status==='open') status='待自动更新';
  else if (o.result==='unconfirmed') status='未确认';
  else if (task.status==='cancelled') status='已取消';
  else if (o.steps||o.sleep||o.health) status=o.steps?.value!==undefined&&!occurrenceWindowClosed(o,now)?'进行中':'待自动更新';
  else if (occurrenceWindowClosed(o,now)) status='未确认';
  else if (blocked) status='等待条件';
  else if (Date.parse(a.action_until)<=now) status='待确认';
  else status=actions.includes('completed')?'待完成':'待执行';
  return {status:feedbackStatus(feedback)||status,buttons};
}
function occurrenceCard(task,{detail=false,showTimeLabel=true}={}) {
  const o=task.occurrence,a=o.arrangement;
  const title=taskHeading(task);
  const goal=eventWorkspace.view().goals[task.goalId];
  const {status,buttons}=occurrenceFeedback(task);
  const walkProgress=o.walking?.minutes===undefined?'':`Apple 健康 · ${o.walking.outdoor?'户外':''}步行 ${o.walking.minutes} 分钟，目标 ${o.walking.target} 分钟`;
  const stepProgress=o.steps?.value===undefined?walkProgress:`已有 ${o.steps.value.toLocaleString('zh-CN')} 步，目标 ${o.steps.target.toLocaleString('zh-CN')} 步`;
  const sleepProgress=o.sleep?.observedAt?`入睡 · ${eventTaskStamp(o.sleep.observedAt,o.timezone)}`:'';
  const deadlines=o.reminderRepeat?'':occurrenceDeadlines(o);
  const timeLabel=showTimeLabel?(o.reminderRepeat?'提醒时间 · ':'安排时间 · '):'';
  const issues=goal.decisionIssues??[];
  const warnings=issues.filter(issue=>issue.occurrenceId===o.id).map(issue=>`<p>${esc(issue.text)}</p>`).join('');
  const detailLink=detail?'':`<button class="task-detail-link" data-action="event-task-detail" data-occurrence-id="${esc(o.id)}" data-task-id="${esc(task.id)}">查看详情<span class="task-detail-chevron" aria-hidden="true">›</span></button>`;
  return `<article class="task-row event-task-card" id="event-task-${esc(o.id)}"${detail?' tabindex="-1"':''}><div><strong>${esc(title)}</strong>${a.route?`<p>路线 · ${esc(a.route)}</p>`:''}${warnings}${suggestionChoices(o.id)}${stepProgress||sleepProgress||o.health?.observation?`<p>${esc(stepProgress||sleepProgress||o.health.observation)}</p>`:''}${detail?taskRequirements(task,title):''}<p>${timeLabel}${esc(eventTaskStamp(a.scheduled_at,o.timezone))}</p>${deadlines}</div><div class="event-task-meta"><span class="task-row-status">${status}</span><div class="event-task-links">${buttons}${detailLink}</div></div></article>`;
}
function occurrenceDeadlines(o) {
  return [['动作截止',o.arrangement.action_until],['确认截止',o.arrangement.confirm_until]].filter(([,at])=>at)
    .map(([label,at])=>`<p>${label} · ${esc(eventTaskStamp(at,o.timezone))}</p>`).join('');
}
function eventTaskCard(task,pending,{showTimeLabel=true,goalTasks=[],unreadTasks}={}) {
  if (task.periodEventId) return `<article class="task-row event-task-card" id="event-task-${esc(task.periodEventId)}"><div><strong>${esc(task.content)}</strong><p>执行时间 · ${esc(eventTaskStamp(task.scheduledAt,task.reminderPlan.timezone))}</p></div><span class="task-row-status">已完成 · 已受理</span></article>`;
  if (task.occurrence) return occurrenceCard(task,{showTimeLabel});
  if (task.trigger?.actor==='agent') return agentTaskCard(task,{unreadTasks});
  const prerequisites=waitingTaskPrerequisites(task,goalTasks),blocked=taskConditionsPending(task,goalTasks);
  const titles=prerequisites.map(id=>goalTasks.find(item=>item.id===id)).filter(Boolean).map(taskHeading);
  const summary=titles.length&&titles.length===prerequisites.length&&/^等待前置(?:周期)?任务/.test(task.trigger.label)
    ?'前置任务 · '+titles.join('、'):eventTaskTime(task);
  const expired=task.status==='open'&&historicalTask(task,eventWorkspace.taskNow());
  const complete=task.status==='open'&&!expired&&!blocked&&!pending.has(task.id)
    ?`<button class="task-detail-link" data-action="event-task-complete" data-task-id="${esc(task.id)}">完成</button>`:'';
  const feedback=eventWorkspace.taskFeedback(task);
  const status=expired&&(!feedback||['unknown','failed'].includes(feedback.outcome))?'已过期 · 未确认':feedbackStatus(feedback)||(task.status==='done'?'已完成':task.status==='cancelled'?'已取消':pending.has(task.id)?'待核对结果':blocked?'等待条件':'待完成');
  return `<article class="task-row event-task-card" id="event-task-${esc(task.id)}"><div><strong>${esc(taskHeading(task))}</strong>${newResultLabel(task,unreadTasks)}<p>${showTimeLabel?'执行时间 · ':''}${esc(summary)}</p></div><div class="event-task-meta"><span class="task-row-status">${status}</span><div class="event-task-links">${complete}<button class="task-detail-link" data-action="event-task-detail" data-task-id="${esc(task.id)}">查看详情<span class="task-detail-chevron" aria-hidden="true">›</span></button></div></div></article>`;
}
function newResultLabel(task,unreadTasks) {
  return unreadTasks?.has(task.id)?'<span class="task-new-result">有新结果</span>':'';
}
function taskTabs(current,unread) {
  const tab=(screenName,action,label)=>`<button type="button" data-action="${action}" ${current===screenName?'aria-current="page"':''}>${label}</button>`;
  return `${unread?`<p class="goal-note">${unread} 项新结果，可在任务详情查看。</p>`:''}<nav class="task-tabs" aria-label="任务分类">${tab('home','event-task-pending','待完成')}${tab('history','event-task-history','已结束')}${tab('automatic','event-automatic-tasks','跟进中')}</nav>`;
}
const taskActivityLabels={waiting_data:'等待数据',retrying:'正在重试'};
const executionStates={pending:'待执行',scheduled:'已排程',waiting:'等待条件',running:'执行中',settled:'已结束',cancelled:'已取消'};
function agentTaskCard(task,{followUp=false,unreadTasks}={}) {
  const latest=task.execution?.records?.[0],time=eventTaskTime(task);
  const waitingCondition=task.trigger.state==='waiting'&&task.trigger.label!==time?`<p>${esc(task.trigger.label)}</p>`:'';
  const activity=task.execution?.inProgress?.[0];
  const lastFailure=task.status==='open'?task.lastFailure:undefined;
  const failure=lastFailure&&(!activity||Date.parse(lastFailure.at)>Date.parse(activity.at))?lastFailure:undefined;
  const status=task.status==='done'?'已完成':task.status==='cancelled'?'已取消':failure?'执行失败':activity?taskActivityLabels[activity.state]:executionStates[task.trigger.state];
  return `<article class="task-row event-task-card${failure?' has-error':''}" id="event-task-${esc(task.id)}"><div><strong>${esc(taskHeading(task))}</strong>${newResultLabel(task,unreadTasks)}<p>${followUp&&recurringPlan(task)?'下次执行 · ':''}${esc(time)}</p>${failure?`<p class="task-error">执行失败 · ${esc(failure.reason)} · ${esc(eventTaskStamp(failure.at,task.reminderPlan?.timezone))}</p>`:''}${waitingCondition}${latest?`<p>${esc(latest.summary??eventTaskStamp(latest.executedAt,task.reminderPlan?.timezone))}</p>`:''}</div><div class="event-task-meta"><span class="task-row-status">${esc(status)}</span><button class="task-detail-link" data-action="event-task-detail" data-task-id="${esc(task.id)}">查看详情<span class="task-detail-chevron" aria-hidden="true">›</span></button></div></article>`;
}
function automaticTasksPage(tasks,more,unreadTasks) {
  const cards=tasks.map(task=>agentTaskCard(task,{followUp:true,unreadTasks}));
  return `<section class="task-section task-category-panel" aria-label="跟进中"><div class="task-list">${cards.join('')||'<p class="agent-empty">暂无跟进中的任务。</p>'}</div>${more?'<div class="history-more"><button class="minor-action" data-action="event-task-history-more">加载更早的任务</button></div>':''}</section>`;
}
// 已完成页复用目标快照里的已完成任务和历史期次，更早的记录按需翻页。
function eventTaskHistory(goal,pending,unreadTasks) {
  const done=eventWorkspace?eventWorkspace.historyTasks():goal.tasks.filter(task=>task.status==='done');
  const more=eventWorkspace?!eventWorkspace.historyExhausted():false;
  return `<section class="task-section task-category-panel" aria-label="已结束"><div class="task-list">${done.map(task=>eventTaskCard(task,pending,{unreadTasks})).join('')||'<p class="agent-empty">暂无已结束任务。</p>'}</div>${more?'<div class="history-more"><button class="minor-action" data-action="event-task-history-more">加载更早的任务</button></div>':''}</section>`;
}
// 历史任务翻页：目标快照只带最近 200 条任务，一直翻到找到快照之外的任务或翻到尽头。
async function loadMoreHistory() {
  if (!eventWorkspace) return;
  const workspace=eventWorkspace, origin=screen;
  try {
    for (let page=0;page<10&&screen===origin;page++) {
      const result=await workspace.loadHistoryPage(origin==='automatic');
      if (result.added>0||result.exhausted) break;
    }
  } catch(error) {
    if (eventWorkspace===workspace) notice(error?.message||'历史任务加载失败');
  }
}
// 完成确认层：取消不发任何请求，卡片状态原样保留（服务端只认确认后发出的 task.completed）。
// 周期任务完成的是「本次」：服务端续排并保持 open，文案必须与实际行为一致。
function openEventTaskCompleteConfirm(taskId,occurrenceId,revision) {
  if (!eventWorkspace||!taskId) return;
  const workspace=eventWorkspace,view=workspace.view(),goal=view.goals[view.activeGoalId];
  const task=workspace.taskById(view.activeGoalId,taskId,occurrenceId);
  if (!goal||!task||task.status!=='open'||task.trigger?.actor==='agent'||taskConditionsPending(task,goal.tasks)) return;
  if (occurrenceId) {
    const o=task.occurrence;
    if (!o||o.revision!==revision||!occurrenceActions(o,workspace.taskNow()).includes('completed')||workspace.pendingOccurrence(o)) return;
  } else if (task.occurrence||historicalTask(task,workspace.taskNow())||workspace.pendingTaskCompletions().has(taskId)) return;
  taskCompletionConfirmation={workspace,generation:workspace.workspaceVersion(),goalId:goal.id,taskId,occurrenceId,revision:revision??task.revision,scheduledAt:task.scheduledAt};
  const copy=task.occurrence?.weekly||recurringPlan(task)
    ?'本次将移入已结束；下一期到准备时间后会出现在待完成。'
    :'确认后任务会移入历史任务。';
  show(`<div class="sheet-head"><h2 id="sheet-title">确认完成</h2><button class="icon-button" data-action="close" aria-label="关闭">×</button></div><p class="sheet-copy">确认「${esc(task.occurrence?.arrangement.title??task.content)}」已完成？${copy}</p><div class="sheet-actions"><button class="button sheet-main-button" data-action="event-task-complete-confirm" data-task-id="${esc(task.id)}">确认完成</button><button class="button secondary" data-action="event-task-complete-cancel">取消</button></div>`);
}
function openWorkspaceReset() {
  if (!eventWorkspace||agentConnection.workspaceReset!==1||connectionBusy||resetSubmitting) return;
  if (eventWorkspace.pendingReset()) {void confirmWorkspaceReset(eventWorkspace);return;}
  resetConfirmation={workspace:eventWorkspace,version:eventWorkspace.workspaceVersion()};
  show('<div class="sheet-head"><h2 id="sheet-title">重置目标和任务？</h2></div><p class="sheet-copy">将清空此账号的目标、任务和相关对话，删除历史工单，停止提醒。已记住的长期偏好会保留。</p><div class="sheet-actions"><button class="button secondary" data-action="workspace-reset-cancel" autofocus>取消</button><button class="button secondary destructive" data-action="workspace-reset-confirm">重置</button></div>');
}
async function confirmWorkspaceReset(workspace,expectedVersion) {
  if (workspace!==eventWorkspace||connectionBusy||resetSubmitting) return;
  resetSubmitting=workspace;
  render();
  try {
    await workspace.resetWorkspace(expectedVersion);
  } catch(error) {
    if (eventWorkspace!==workspace) return;
    notice(workspace.pendingReset()?'正在确认重置结果':error?.message||'重置未完成');
  } finally {
    if (resetSubmitting===workspace) {resetSubmitting=null;render();}
  }
  if (eventWorkspace===workspace&&!workspace.pendingReset()) {
    await workspace.sync({afterCurrent:true});
  }
}
function openGoalDelete() {
  const workspace=eventWorkspace;
  if (!workspace||agentConnection.goalDelete!==1||agentConnection.status!=='ready'||goalDeleteSubmitting) return;
  const view=workspace.view(),goal=view.goals[view.activeGoalId];
  if (screen!=='agent'||goal?.status!=='active') return;
  if (workspace.pendingGoalDelete()?.goal_id===goal.id) {
    void confirmGoalDelete({workspace,goalId:goal.id});
    return;
  }
  goalDeleteConfirmation={workspace,goalId:goal.id,version:workspace.workspaceVersion()};
  show(`<div class="sheet-head"><h2 id="sheet-title">删除目标？</h2></div><p class="sheet-copy">确认删除「${esc(goal.title)}」吗？该目标的任务、对话、工单和提醒也会清除。此操作无法撤销。</p><div class="sheet-actions"><button type="button" class="button secondary" data-action="goal-delete-cancel" autofocus>取消</button><button type="button" class="button secondary destructive" data-action="goal-delete-confirm">确认删除</button></div>`);
}
async function confirmGoalDelete({workspace,goalId,version}) {
  if (workspace!==eventWorkspace||goalDeleteSubmitting) return;
  goalDeleteSubmitting=workspace;
  render();
  try {
    if (await workspace.deleteGoal(goalId,version)&&eventWorkspace===workspace) notice('已删除目标');
  } catch (error) {
    if (eventWorkspace===workspace) notice(workspace.pendingGoalDelete()?'正在确认删除结果':error?.message||'删除未完成');
  } finally {
    if (goalDeleteSubmitting===workspace) {goalDeleteSubmitting=null;render();}
  }
  if (eventWorkspace===workspace&&!workspace.pendingGoalDelete()) await workspace.sync({afterCurrent:true});
}
async function submitOccurrence(workspace,taskId,occurrenceId,revision,choice) {
  const eventId=await workspace.actOnOccurrence(taskId,occurrenceId,revision,choice);
  if (workspace!==eventWorkspace) return;
  await workspace.sync({afterCurrent:true});
  if (workspace!==eventWorkspace) return;
  const failure=workspace.occurrenceFailure(eventId);
  const occurrence=workspace.taskById(workspace.view().activeGoalId,taskId,occurrenceId)?.occurrence;
  if (failure) notice(failure);
  else if (choice==='completed'&&occurrence?.reminderRepeat&&occurrence.result==='completed') notice('本次已完成');
  if (!occurrence&&screen==='task'&&selectedOccurrenceId===occurrenceId) returnToTaskList();
}
async function completeEventTask({workspace,generation,goalId,taskId,occurrenceId,revision,scheduledAt}) {
  if (eventWorkspace!==workspace||generation!==workspace.workspaceVersion()||workspace.view().activeGoalId!==goalId) return;
  try {
    if (occurrenceId) return await submitOccurrence(workspace,taskId,occurrenceId,revision,'completed');
    const task=workspace.taskById(goalId,taskId);
    if (!task||task.revision!==revision||task.scheduledAt!==scheduledAt) throw Error('本次安排已更新，请重新选择');
    const eventId=await workspace.completeTask(taskId);
    if (eventWorkspace!==workspace) return;
    await workspace.sync({afterCurrent:true});
    const failure=workspace.occurrenceFailure(eventId);
    if (failure&&workspace===eventWorkspace) notice(failure);
  } catch(error) {
    if (eventWorkspace===workspace) notice(error?.message||'完成反馈未提交，请稍后重试');
  }
}
function taskExecutionHistory(task) {
  const execution=task.execution;
  const rows=[
    ...(execution?.records??[]).map(record=>({at:record.executedAt,
      title:record.summary??(record.kind==='research'?'已整理推荐方案':record.kind==='calculation'?'已完成计算':'已确认完成')})),
    ...(execution?.inProgress??[]).map(({at,state})=>({at,title:taskActivityLabels[state]})),
    ...(execution?.failures??[]).map(({at,reason})=>({at,title:'执行失败',detail:reason}))
  ].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  const heading=execution?.count?`已完成 ${execution.count} 次执行`:'执行记录';
  return `<section class="task-section"><div class="section-heading"><h2>${heading}</h2></div>${rows.length?`<ol class="task-execution-list">${rows.map(({at,title,detail})=>`<li><strong>${esc(title)}</strong>${detail?`<p>${esc(detail)}</p>`:''}<p>${esc(eventTaskStamp(at,task.reminderPlan?.timezone))}</p></li>`).join('')}</ol>`:'<p class="goal-note">暂无可核实的执行记录</p>'}</section>`;
}
function returnToTaskList() {
  const entry=taskListEntry?.goalId===eventWorkspace.view().activeGoalId?taskListEntry:null;
  selectedEventTaskId=null;selectedOccurrenceId=undefined;focusedEventRecommendation=null;taskListEntry=null;
  screen=entry?.screen??'home';
  render();
  if (!entry) return;
  const occurrence=entry.occurrenceId?`[data-occurrence-id="${entry.occurrenceId}"]`:'';
  const link=app.querySelector(`[data-action="event-task-detail"][data-task-id="${entry.taskId}"]${occurrence}`);
  const linkTop=link?.getBoundingClientRect?.().top;
  const scrollTop=nativePage?app.scrollTop:window.scrollY;
  const top=Number.isFinite(linkTop)&&Number.isFinite(entry.linkTop)?scrollTop+linkTop-entry.linkTop:entry.scrollTop;
  if (Number.isFinite(top)) pageScroller.scrollTo({top,behavior:'instant'});
  (link??app.querySelector('.task-tabs [aria-current="page"]'))?.focus({preventScroll:true});
}
function eventTaskDetail(goal,messages,continuityResults) {
  // 分页加载出来的历史任务不在目标快照里：先看快照，再看按需翻页取回的那部分。
  const task=eventWorkspace?eventWorkspace.taskById(goal.id,selectedEventTaskId,selectedOccurrenceId):goal.tasks.find(t=>t.id===selectedEventTaskId&&t.status!=='cancelled');
  const back=backButton('event-task-back',taskListEntry?.screen==='automatic'?'返回自动任务':taskListEntry?.screen==='history'?'返回历史任务':'返回动态任务');
  if (!task) return `${back}<section class="goal-card"><h1>任务已更新</h1><p>请返回查看最新安排。</p></section>`;
  const o=task.occurrence;
  if (o?.weekly||o?.steps||o?.sleep||o?.health||o?.arrangement.route||o&&suggestionChoices(o.id)) return `${back}${occurrenceCard(task,{detail:true})}`;
  const feedback=o?occurrenceFeedback(task):undefined;
  const title=taskHeading(task);
  const candidates=messages.filter(m=>m.goalId===goal.id&&m.taskId===task.id&&(m.recommendation||taskResultBodyRelevant(m,goal,task)));
  const result=candidates.find(m=>m.eventId===focusedEventRecommendation)??candidates.at(-1);
  const identifies=(r,message)=>Number.isSafeInteger(r.publication_seq)&&r.publication_seq>0&&r.publication_seq===message.publicationSeq&&r.goal_id===goal.id&&r.task_id===task.id&&(r.event_id?[message.eventId,message.notificationEventId].includes(r.event_id):r.calculation_receipt_id&&r.calculation_receipt_id===message.resultEvidence?.id);
  const results=result?[result,...candidates.filter(m=>m!==result&&continuityResults.some(r=>identifies(r,m))).reverse()]:[];
  const resultSections=results.map(message=>{
    const identity=continuityResults.find(r=>identifies(r,message));
    return `<section class="task-section" tabindex="-1" ${identity?`data-result-id="${esc(identity.result_id)}" data-result-revision="${esc(identity.result_revision)}"`:''} id="event-message-${esc(message.notificationEventId??message.eventId)}">${message.recommendation?recommendationCard(message.recommendation,{eventId:message.eventId}):taskResultCard(message)}</section>`;
  }).join('');
  const scheduledByAgent=task.status==='open'&&task.trigger?.actor==='agent'&&task.trigger.kind==='time'&&
    Boolean(task.scheduledAt)&&task.reminderPlan?.state==='scheduled';
  return `${back}<section class="goal-card" tabindex="-1" id="event-task-${esc(task.id)}"><p class="goal-note">${esc(goal.title)}</p><h1>${esc(title)}</h1>${taskRequirements(task,title)}${o?`<p>安排时间 · ${esc(eventTaskStamp(o.arrangement.scheduled_at,o.timezone))}</p>${occurrenceDeadlines(o)}<div class="event-task-meta"><span class="task-row-status">${feedback.status}</span><div class="event-task-links">${feedback.buttons}</div></div>`:`<p>执行时间 · ${esc(eventTaskTime(task))}</p>`}${scheduledByAgent?'<span class="task-schedule-tag">定时任务</span>':''}${taskReminderLine(task,goal.tasks)}</section>${resultSections}${taskExecutionHistory(task)}`;
}
function recommendationValidity(view) {
  const now=eventWorkspace.taskNow();
  const goal=view.goals[view.activeGoalId];
  const clocks=scheduledTasks(goal?.tasks??[]).filter(t=>t.occurrence?.result==='pending'||t.occurrence?.steps||t.occurrence?.sleep||t.occurrence?.health||
    !t.occurrence&&t.status==='open'&&t.trigger?.kind==='time'&&t.reminderPlan?.repeat==='once').map(t=>{
    const o=t.occurrence;
    if (!o) return [t.id,historicalTask(t,now)].join(',');
    return [o.id,historicalTask(t,now),Date.parse(o.arrangement.action_until)<=now,Date.parse(o.arrangement.prepare_at)<=now,...occurrenceActions(o,now)].join(',');
  }).join('|');
  return `${visibleGoalProgress(goal,now)}|`+clocks+(goal?.suggestions??[]).map(s=>Date.parse(s.expiresAt)<=now).join(',')+view.messages.filter(m=>m.goalId===view.activeGoalId&&m.recommendation).map(m=>
    `${m.eventId}:${Date.parse(m.recommendation.validUntil)<=now}:${m.recommendation.sources.map(s=>Date.parse(s.expiresAt)<=now).join(',')}`).join('|');
}
function refreshRecommendationValidity() {
  if (eventWorkspace&&recommendationValidity(eventWorkspace.view())!==renderedRecommendationValidity) renderEventUpdate();
}
function visibleGoalProgress(goal,now) {
  const progress=goal?.latestProgress;
  if (progress?.validUntil&&window.AlongHealthBridge?.refresh&&nativeHealthStatus==='unlinked') return '';
  return progress&&(!progress.validUntil||Date.parse(progress.validUntil)>now)?progress.text:'';
}
function agentMessageBody({role,text,hasImage}) {
  const marker=hasImage?'<p class="agent-image-tag">已发送一张图片</p>':'';
  return role==='assistant'?`<div class="task-result-prose">${readableResultText(text)}</div>`:`${marker}<p>${esc(text)}</p>`;
}
// 麦克风只在原生桥存在时出现：网页演示页没有语音输入。
const VOICE_STATE_TEXT={requesting:'正在等待麦克风与语音识别权限…',listening:'正在录音，说完点停止',transcribing:'正在转写…'};
const VOICE_MIC_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>';
const VOICE_STOP_ICON='<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';
const IMAGE_MENU_ICONS={
  camera:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3.2l1.4-2h6.8l1.4 2H20v10H4z"/><circle cx="12" cy="13" r="3.2"/></svg>',
  upload:'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M4.5 16.5l4.2-4.2 3.6 3.6 2.7-2.7 4.5 4.5"/><circle cx="9" cy="9.6" r="1.3"/></svg>',
};
function voiceComposerParts() {
  if (!voiceAvailable()) return {button:'',bar:''};
  const session=voiceSession;
  const listening=session?.state==='listening';
  const button=!session
    ? `<button type="button" class="agent-mic" data-action="voice-start" aria-label="语音输入">${VOICE_MIC_ICON}</button>`
    : listening
      ? `<button type="button" class="agent-mic recording" data-action="voice-stop" aria-label="停止录音">${VOICE_STOP_ICON}</button>`
      : `<button type="button" class="agent-mic recording" disabled aria-label="${esc(VOICE_STATE_TEXT[session.state]??'正在处理语音')}">${VOICE_STOP_ICON}</button>`;
  const bar=session
    ? `<div class="voice-bar"><p class="voice-status" role="status">${esc(VOICE_STATE_TEXT[session.state]??'')}</p><button type="button" class="voice-cancel" data-action="voice-cancel">取消</button></div>`
    : voiceDenied
      ? `<div class="voice-bar"><p class="voice-status" role="status">语音权限未开启，可以继续打字</p><button type="button" class="voice-cancel" data-action="voice-open-settings">打开设置</button></div>`
      : '';
  return {button,bar};
}
function eventWorkspacePage() {
  const view=eventWorkspace.view();
  // 选中的图片只属于它被选中时的那个会话：换目标、换会话后旧图必须作废并释放，
  // 否则它会跟着输入区飘到另一段对话（换绑时甚至飘到另一个账号）里被发出去。
  if (chatImage&&chatImage.scope!==view.draftScope) discardChatImage();
  // 菜单同理：换目标、换会话后直接收起，换回原来的会话也不恢复。
  if (imageMenuScope!==null&&imageMenuScope!==view.draftScope) imageMenuScope=null;
  renderedRecommendationValidity=recommendationValidity(view);
  const goals=Object.values(view.goals).filter(goal=>goal.status==='active');
  const goal=view.goals[view.activeGoalId];
  const chat=screen==='agent'||Boolean(goal&&goal.status!=='active');
  const newGoal=chat&&!goal;
  const scopedMessages=view.scopedMessages;
  const messages=view.visibleMessages;
  const pendingCompletions=eventWorkspace.pendingTaskCompletions();
  const goalTasks=goal?.tasks??[];
  const now=eventWorkspace.taskNow();
  const openTasks=scheduledTasks(goalTasks).filter(task=>{
    if (task.status!=='open'||task.trigger?.actor==='agent'||historicalTask(task,now)) return false;
    const o=task.occurrence;
    if (eventWorkspace.feedbackHistory(task)) return false;
    if (!o) return true;
    // 一次性人工待办同步到客户端就出现在「待完成」，准备时间只约束操作窗口（ATS-156）。
    if (immediateTodoVisible(task)) return true;
    return Date.parse(o.arrangement.prepare_at)<=now;
  });
  const goalResults=view.continuity.results.filter(row=>row.goal_id===view.activeGoalId);
  const unreadResults=goalResults.filter(row=>!row.seen);
  const unreadTasks=new Set(unreadResults.map(row=>row.task_id));
  const automatic=eventWorkspace.automaticTasks();
  const goalProgress=visibleGoalProgress(goal,eventWorkspace.taskNow());
  const goalPicker=goalMenu('event-goal-select',view.activeGoalId??'',[{id:'',title:'新目标'},...goals]);
  const timeline=chatTimeline(messages);
  const execution=view.execution;
  const executionRow=execution&&!['answered','superseded'].includes(execution.state)
    ?`<div class="agent-message assistant pending" role="status"><p>${esc(requestCopy(execution))}</p>${execution.can_resume?`<button type="button" class="task-detail-link" data-action="event-request-resume" data-event-id="${esc(execution.event_id)}">继续处理 ›</button>`:''}</div>`
    :'';
  const history=messages.map((message,index)=>`${timeline[index]?`<time class="agent-time-divider" datetime="${esc(new Date(timeline[index].at).toISOString())}">${esc(timeline[index].label)}</time>`:''}<div ${message.notificationEventId?`id="event-message-${esc(message.notificationEventId)}"`: ''} class="agent-message ${message.role==='user'?'user':'assistant'}" data-event-id="${esc(message.eventId)}">${agentMessageBody(message)}${message.status==='pending'?'<p class="agent-disclaimer">待同步</p>':message.status==='rejected'||message.status==='failed'?'<p class="agent-disclaimer">发送未完成，请通过聊天重新说明。</p>':''}</div>${execution?.event_id===message.eventId?executionRow:''}`).join('');
  const waiting=execution||!view.awaiting?'':view.temporarilyUnavailable
    ?'<div class="agent-message assistant pending" role="status">已收到，暂时无法读取处理进度</div>'
    :'<div class="agent-message assistant pending" role="status"><div class="agent-thinking"><span aria-hidden="true"><i></i><i></i><i></i></span><p class="agent-thinking-status">Agent 正在回复…</p></div></div>';
  const emptyNewGoal=newGoal&&!history&&!waiting;
  const canDelete=goal?.status==='active'&&agentConnection.goalDelete===1;
  const pendingDeletion=canDelete?eventWorkspace.pendingGoalDelete():null;
  const deleteEntry=canDelete?`<button type="button" class="goal-delete-entry" data-action="goal-delete" ${goalDeleteSubmitting||agentConnection.status!=='ready'||pendingDeletion&&pendingDeletion.goal_id!==goal.id?'disabled':''}>${goalDeleteSubmitting?'删除中…':pendingDeletion?'重试删除':'删除目标'}</button>`:'';
  const conversation=`${newGoal?'':`<div class="agent-title${deleteEntry?' goal-conversation-title':''}"><h1>${esc(goal?.title||'')}</h1>${deleteEntry}</div>`}<div class="agent-messages" role="log" aria-live="polite">${history}${waiting||(history?'':'<p class="agent-empty">说说你的想法，Along 会和你一起理清下一步。</p>')}</div>`;
  const goalCard=goal?`<section class="goal-card"><h1>${esc(goal.title)}</h1>${goal.summary?`<p class="event-goal-summary">${esc(goal.summary)}</p>`:''}${goalProgress?`<p class="event-goal-summary event-goal-progress">${esc(goalProgress)}</p>`:''}${goal.metric?`<p class="goal-note">${esc(goal.metric.target)} ${esc(goal.metric.unit)} · ${esc(goal.metric.period)}</p>`:''}<div class="card-actions"><button class="agent-action" data-action="event-chat">聊聊这个目标</button></div></section>`:'';
  const taskPanel=screen==='automatic'?automaticTasksPage(automatic,!eventWorkspace.historyExhausted(true),unreadTasks)
    :screen==='history'?eventTaskHistory(goal,pendingCompletions,unreadTasks)
    :`<section class="task-section task-category-panel" aria-label="待完成">${(goal?.linkedProgress??[]).map(line=>`<p class="goal-note">${esc(line)}</p>`).join('')}<div class="task-list">${sortPendingTasks(openTasks,goalTasks).map(task=>eventTaskCard(task,pendingCompletions,{showTimeLabel:false,goalTasks,unreadTasks})).join('')||'<p class="agent-empty">通过聊天安排下一步。</p>'}</div>${suggestionChoices()}</section>`;
  const content=chat?`${backButton('agent-back','返回目标')}${emptyNewGoal?'<div class="new-goal-empty"><h1>说说你想做什么</h1><p>说说你的想法，Along 会和你一起理清下一步。</p></div>':conversation}`
    :goal&&screen==='task'?eventTaskDetail(goal,scopedMessages,goalResults)
    :goal?`${goalCard}${taskTabs(screen,unreadResults.length)}${taskPanel}${screen==='home'?eventDataSources(goal):''}`:'';
  // 语音输入与选图共用同一个输入区：左侧选图、右侧发送与麦克风，语音只追加文字草稿，
  // 不碰图片的预览与移除状态。
  const voice=voiceComposerParts();
  // 选图入口与输入框同属一个输入区：预览、移除、换图都在这里完成，历史气泡只显示「已发送一张图片」。
  const imagePreview=chatImage?`<div class="agent-image-preview"><img src="${esc(chatImage.previewUrl)}" alt="已选择的图片"><button type="button" class="agent-image-remove" data-action="agent-image-remove" aria-label="移除图片">×</button></div>`:'';
  // 选图入口只在服务明确声明支持后出现：能力撤掉时旧版本 App 自动回到纯文本，图片不会被静默丢弃。
  const imagePicker=agentConnection.chatImages===1?`<button type="button" class="agent-image-pick" data-action="agent-image-menu-toggle" aria-label="添加图片" aria-expanded="${imageMenuScope===view.draftScope}" ${agentBusy?'disabled':''}>＋</button><input type="file" id="agent-image-input" accept="image/png,image/jpeg,image/webp,image/gif,image/*" hidden ${agentBusy?'disabled':''}><input type="file" id="agent-camera-input" accept="image/*" capture="environment" hidden ${agentBusy?'disabled':''}>`:'';
  // 菜单从输入框下方升起：渲染在 form 之后，两条入口共用下面那一条选图链路。
  const imageMenu=imagePicker&&imageMenuScope===view.draftScope?`<div class="agent-image-menu" role="menu" aria-label="添加图片"><button type="button" role="menuitem" class="agent-image-menu-item" data-action="agent-image-camera">${IMAGE_MENU_ICONS.camera}<span>拍照</span></button><button type="button" role="menuitem" class="agent-image-menu-item" data-action="agent-image-upload">${IMAGE_MENU_ICONS.upload}<span>上传图片</span></button></div>`:'';
  return `<div class="app-shell ${chat?'agent-shell':''}${newGoal?' new-goal-shell':''}${newGoal&&view.awaiting?' is-awaiting':''}">${topbar()}<main class="content ${chat?'agent-page':goal&&screen==='task'?'event-task-detail':''}"><div class="${chat?'agent-scroll':''}">${newGoal?'':goalPicker}${content}</div>${chat?`<div class="agent-composer-dock">${imagePreview}<form id="agent-form" class="agent-composer${imagePicker?' has-image-pick':''}${voice.button?' has-voice':''}">${imagePicker}<textarea name="message" rows="1" placeholder="说说你的想法" maxlength="800" data-draft-scope="${esc(view.draftScope)}" required>${esc(eventWorkspace.draft())}</textarea>${voice.button}<button class="agent-send" aria-label="发送" ${agentBusy?'disabled':''}>↑</button></form>${imageMenu}${voice.bar}<p class="agent-disclaimer">Along · 一起，慢慢向前</p></div>`:''}</main></div>`;}
function renderEventUpdate() {
  if (!eventWorkspace||screen==='memory') return;
  syncVoiceSession();
  if (waitingForSavedGoal&&eventWorkspace.view().activeGoalId) {
    if (screen!=='settings') screen='home';
    waitingForSavedGoal=false;
  }
  renderWorkspaceContent();
  const pending=pendingNotificationOpen;
  if (pending?.waitingForMessage&&eventWorkspace.view().messages.some(m=>m.goalId===pending.route.goalId&&m.notificationEventId===pending.route.eventId)) {
    void openEventNotification(pending.route,true);
  }
}
function renderWorkspaceContent() {
  // Preserve live input only within the same draft scope. A sync can archive the goal and
  // move the composer to a fresh conversation; that scope must use its own persisted draft.
  const input=app.querySelector('#agent-form textarea');
  const sameScope=input?.dataset.draftScope===eventWorkspace.view().draftScope;
  const draft=input?.value,selectionStart=input?.selectionStart,selectionEnd=input?.selectionEnd;
  const focused=document.activeElement===input;
  // The OS tracks the candidate range on this exact node. A replacement would
  // commit the phonetic spelling as ordinary text before the user selects a word.
  if (chatComposition && chatComposition.input===input && screen==='agent' && sameScope && focused) {
    chatComposition.needsRender=true;
    return;
  }
  const scroller=app.querySelector('.agent-scroll');
  const scrollTop=scroller?.scrollTop??0;
  const follow=scroller&&(scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<80);
  // 读者在看历史时，重渲染可能在他上方插入内容（历史回放补时间就会加分割线）。
  // 先记下他正在看的那条气泡，重渲染后按它复位，而不是按同一个 scrollTop。
  const anchor=follow?null:captureChatAnchor(scroller);
  const reading=captureResultReading(app,{activeElement:document.activeElement,scrollY:nativePage?app.scrollTop:window.scrollY});
  const openMenu=app.querySelector('.goal-menu-trigger[aria-expanded="true"]')?.closest?.('[data-goal-menu]');
  const selectedGoal=openMenu?.querySelector('.goal-option[aria-checked="true"]')?.dataset.goalId;
  const highlighted=openMenu?.contains(document.activeElement)?document.activeElement.dataset.goalId:undefined;
  render();
  if (openMenu) {
    const menu=app.querySelector('[data-goal-menu="event-goal-select"]');
    if (menu&&menu.querySelector('.goal-option[aria-checked="true"]')?.dataset.goalId===selectedGoal) {
      setGoalMenu(menu,true,highlighted);
    }
  }
  restoreResultReading(app,reading,{scrollTo:options=>pageScroller.scrollTo(options)});
  const next=app.querySelector('#agent-form textarea');
  if (sameScope&&next&&typeof draft==='string') {next.value=draft;if (focused) {next.focus();next.setSelectionRange?.(selectionStart,selectionEnd);}}
  const nextScroller=app.querySelector('.agent-scroll');
  if (scroller&&nextScroller) {
    const top=follow?lastMessageScrollTop(nextScroller):(anchoredScrollTop(nextScroller,anchor)??scrollTop);
    nextScroller.scrollTo({top,behavior:'instant'});
  }
}
let resultVisibilityObserver;
function observeDisplayedResult() {
  resultVisibilityObserver?.disconnect();
  if (screen!=='task'||document.visibilityState==='hidden'||!globalThis.IntersectionObserver) return;
  const workspace=eventWorkspace;
  resultVisibilityObserver=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      const section=entry.target.closest('[data-result-id]');
      if (!entry.isIntersecting||entry.intersectionRatio<=0||document.visibilityState==='hidden'||screen!=='task'||workspace!==eventWorkspace||!section?.isConnected) continue;
      resultVisibilityObserver.unobserve(entry.target);
      workspace.markResultSeen(section.dataset.resultId,section.dataset.resultRevision);
    }
  });
  for (const section of app.querySelectorAll('[data-result-id]')) {
    const content=section.querySelector('.task-result-summary,.task-result-preview,.task-result-card > .task-result-prose,.recommendation-next');
    if(content)resultVisibilityObserver.observe(content);
  }
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')observeDisplayedResult();});
function render() {
  syncVoiceSession();
  chatComposition=null;
  if (screen!=='memory') clearMemoryDocument();
  // Event sync redraws the workspace. Keep unsent connection fields only in the
  // currently open panel so a sync cannot close it while someone is pairing.
  const panel=connectionBusy?null:app.querySelector('[data-agent-connection][open]');
  const pairOpen=app.querySelector('[data-settings-pair][open]')?.open===true;
  const fields=panel?.querySelectorAll('input');
  const focused=document.activeElement;
  // 昵称输入框：后台同步会重画整页，正在输入的昵称不能被抹掉，
  // 也不能因此把焦点从输入框里拽走。
  const nicknameInput=app.querySelector('#nickname-form [name="nickname"]');
  const nicknameFocused=nicknameInput===focused;
  const wasChat=Boolean(app.querySelector('.agent-scroll'));
  app.innerHTML = screen === 'settings' ? settingsPage(pairOpen) : screen === 'memory' ? memoryPage() : eventWorkspace ? eventWorkspacePage() : screen === 'agent' ? connectionPage() : home();
  observeDisplayedResult();
  const nextPanel=fields?.length?app.querySelector('[data-agent-connection]'):null;
  if (nextPanel) {
    nextPanel.open=true;
    for (const field of fields) {
      const input=nextPanel.querySelector(`#${field.form.id} [name="${field.name}"]`);
      if (input) {
        input.value=field.value;
        if (field===focused) input.focus();
      }
    }
  }
  if (nicknameFocused) app.querySelector('#nickname-form [name="nickname"]')?.focus();
  if (!wasChat) {
    const scroller=app.querySelector('.agent-scroll');
    scroller?.scrollTo({top:lastMessageScrollTop(scroller),behavior:'instant'});
  }
}
window.__alongNavigateBack = () => {
  const button=app.querySelector('.back-button[data-action]');
  if (!button) return false;
  button.click();
  return true;
};

function connectInfo() {
  show(`<div class="sheet-head"><h2 id="sheet-title">连接 Apple Health</h2><button class="icon-button" data-action="close" aria-label="关闭">×</button></div><p class="sheet-copy">只有 iPhone App 可以读取 Apple Health。你可逐项选择、预览摘要，再决定是否导入本机 Along。</p><div class="permission-list"><span>步数</span><span>健身</span><span>体重</span><span>睡眠</span></div><button class="button sheet-main-button" data-action="health-demo">先体验演示数据</button><p class="sheet-footnote">演示数据不会显示为真实连接。</p>`);
}
async function connectHealth() {
  if (!window.AlongHealthBridge?.connect) { connectInfo(); return; }
  try {
    const snapshot=await window.AlongHealthBridge.connect({types:['steps','weight','workout','sleep']});
    sourceGeneration++;
    nativeHealthStatus='available';
    persistHealthState(setSnapshot(state,snapshot,'healthkit'));
    if (eventWorkspace) await window.AlongHealthBridge.healthEvents();
    render();
    notice(eventWorkspace?'所选健康摘要变化后将自动跟进':'健康数据已导入本机');
  } catch(error) {notice(error?.message||'健康连接未完成');}
}

async function clearHealthData() {
  sourceGeneration++;
  const real=state.source==='healthkit';
  let stopped=true;
  if (real) {try {await window.AlongHealthBridge?.clear?.();} catch {stopped=false;}}
  nativeHealthStatus=window.AlongHealthBridge?.refresh?'unlinked':'available';
  saveHealth({...state,source:null,snapshot:null});
  notice(real ? (stopped ? '已清除本机健康摘要，并停止读取 Apple Health' : '已清除本机健康摘要；请到系统设置里撤销 Apple Health 权限') : '已退出健康演示数据');
}

function beginNewGoal() {
  if (eventWorkspace) {
    focusedEventRecommendation=null;waitingForSavedGoal=false;eventWorkspace.select(null);
  }
  screen='agent';
  render();
}

function closeGoalMenus(except=null) {
  for(const menu of app.querySelectorAll('[data-goal-menu]')) {
    if(menu===except)continue;
    menu.querySelector('.goal-menu-trigger')?.setAttribute('aria-expanded','false');
    const options=menu.querySelector('.goal-menu-options');
    if(options)options.hidden=true;
  }
}
function setGoalMenu(menu,open,highlighted) {
  if(!menu)return;
  closeGoalMenus(menu);
  const trigger=menu.querySelector('.goal-menu-trigger'),options=menu.querySelector('.goal-menu-options');
  trigger?.setAttribute('aria-expanded',String(open));
  if(options)options.hidden=!open;
  if(open) {
    const option=highlighted===undefined?null:[...menu.querySelectorAll('.goal-option')].find(item=>item.dataset.goalId===highlighted);
    (option??menu.querySelector('.goal-option[aria-checked="true"]')??menu.querySelector('.goal-option'))?.focus();
  }
}
function selectGoal(pickerId,value) {
  if(pickerId==='event-goal-select'&&eventWorkspace) {
    waitingForSavedGoal=false;
    selectedEventTaskId=null;focusedEventRecommendation=null;taskListEntry=null;
    eventWorkspace.select(value||null);
    screen=value?'home':'agent';
  } else if(pickerId==='goal-select') {
    activeGoal=value==='finance'?'finance':'health';
    localStorage.setItem(ACTIVE_GOAL_KEY,activeGoal);
  } else return;
  render();
  app.querySelector(`#${pickerId}`)?.focus();
}
app.addEventListener('keydown',event=>{
  const menu=event.target.closest?.('[data-goal-menu]');
  if(!menu)return;
  const trigger=menu.querySelector('.goal-menu-trigger');
  const options=[...menu.querySelectorAll('.goal-option')];
  const open=trigger?.getAttribute('aria-expanded')==='true';
  if(event.key==='Escape'&&open) {
    event.preventDefault();closeGoalMenus();trigger?.focus();return;
  }
  if(event.target===trigger&&['ArrowDown','ArrowUp'].includes(event.key)) {
    event.preventDefault();setGoalMenu(menu,true);
    if(event.key==='ArrowUp')options.at(-1)?.focus();
    return;
  }
  if(!open)return;
  if(event.key==='Tab'){closeGoalMenus();return;}
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  event.preventDefault();
  const current=options.indexOf(event.target);
  const next=event.key==='Home'?0:event.key==='End'?options.length-1:
    event.key==='ArrowDown'?(current+1)%options.length:(current<=0?options.length:current)-1;
  options[next]?.focus();
});
document.addEventListener('click',event=>{
  if(!event.target.closest?.('[data-goal-menu]'))closeGoalMenus();
});
app.addEventListener('compositionstart',event=>{
  if (event.target.matches?.('#agent-form textarea')) chatComposition={input:event.target,needsRender:false};
});
app.addEventListener('compositionend',event=>{
  if (chatComposition?.input!==event.target) return;
  const {input,needsRender}=chatComposition;
  chatComposition=null;
  // 选词期间到达的转写等候选提交后再追加：有些键盘在 compositionend 之后才送来最终
  // input 事件，立刻写会把候选词挤掉，所以跟重画一样推到下一个任务。
  const pending=pendingVoiceText;
  pendingVoiceText=null;
  if (pending) setTimeout(()=>applyVoiceText(pending,pending.text),0);
  // Some keyboards deliver the final input event after compositionend.
  if (needsRender) setTimeout(()=>{
    if (input===app.querySelector('#agent-form textarea')) renderEventUpdate();
  },0);
});
app.addEventListener('input', event => {
  if (event.target.matches?.('#nickname-form [name="nickname"]')) {
    nicknameDraft=event.target.value;
    nicknameDraftScope=currentProfileScope();
    // 只更新保存按钮，不重画输入框，避免输入过程中丢失焦点或光标。
    const save=app.querySelector('#nickname-form button[type="submit"]');
    save.disabled=connectionBusy||cleanNickname(nicknameDraft)===profileNickname();
    return;
  }
  if (!event.target.matches('#agent-form textarea')) return;
  if (eventWorkspace) {waitingForSavedGoal=false;eventWorkspace.setDraft(event.target.value);}
  event.target.style.height='auto';
  event.target.style.height=`${Math.min(event.target.scrollHeight,120)}px`;
});
// 选图只在本地处理（ATS-216）：转码、去元数据、缩放与预览都在这里完成，点发送才上传。
// 取消选择（没有文件）什么都不改；失败时保留当前输入区的文字与已有预览，只提示原因。
app.addEventListener('change', async event => {
  if (!event.target.matches?.('#agent-image-input')&&!event.target.matches?.('#agent-camera-input')) return;
  const file=event.target.files?.[0];
  if (!file) return;
  const token=++chatImageToken;
  const workspace=eventWorkspace;
  const scope=workspace?.view().draftScope;
  try {
    const prepared=await prepareChatImage(file);
    // 转码期间这张图已被移除、被另一张取代，或输入区已换了会话/绑定：直接丢弃，不写进任何输入区。
    if (!workspace||token!==chatImageToken||workspace!==eventWorkspace||scope!==eventWorkspace.view().draftScope) return;
    discardChatImage();
    chatImage={...prepared,previewUrl:URL.createObjectURL(file),scope};
    // 仅发图片时用发送前可见的默认文字，沿用原来的「非空文本」约定。
    const input=app.querySelector('#agent-form textarea');
    if (input&&!input.value.trim()) {input.value=DEFAULT_IMAGE_TEXT;eventWorkspace?.setDraft(DEFAULT_IMAGE_TEXT);}
    renderEventUpdate();
  } catch(error) { notice(error?.message||'这张图片无法使用，请换一张'); }
  finally { event.target.value=''; }
});
app.addEventListener('click', async event => {
  const actionTarget=event.target.closest('[data-action]');
  const action = actionTarget?.dataset.action;
  if (!action) return;
  if (action==='agent-image-remove') {
    // 移除只清掉本地预览与已转码数据，文字留在输入区，用户可以直接改发纯文本。
    discardChatImage();
    renderEventUpdate();
    return;
  }
  if (action==='agent-image-menu-toggle') {
    imageMenuScope=imageMenuScope?null:eventWorkspace?.view().draftScope??null;
    renderEventUpdate();
    return;
  }
  if (action==='agent-image-camera'||action==='agent-image-upload') {
    // 先收起菜单再点开选图：重画后的 input 才是当前 DOM 里的那一个，点击仍在本轮用户手势内。
    imageMenuScope=null;
    renderEventUpdate();
    app.querySelector(action==='agent-image-camera'?'#agent-camera-input':'#agent-image-input')?.click();
    return;
  }
  if (pendingNotificationOpen&&['goal-option','memory-open','memory-back','open-settings','settings-back','new-goal','event-task-detail',
    'event-automatic-tasks','event-task-history','event-task-pending','event-task-back','event-chat','agent-back'].includes(action)) {
    const {route}=pendingNotificationOpen;
    pendingNotificationOpen=null;
    settledNotificationId=route.eventId;
    notificationGeneration++;
    void window.AlongAgentBridge.notification('eventTaskDismissed',{eventId:route.eventId,userId:route.userId,goalId:route.goalId,
      bindingScopeId:agentConfig.bindingScopeId}).catch(()=>{});
  }
  if (action==='goal-menu-toggle') {
    const menu=actionTarget.closest('[data-goal-menu]');
    setGoalMenu(menu,menu.querySelector('.goal-menu-trigger')?.getAttribute('aria-expanded')!=='true');
    return;
  }
  if (action==='goal-option') {
    discardVoice();
    selectGoal(actionTarget.dataset.goalPicker,actionTarget.dataset.goalId??'');
    return;
  }
  // 设置页在两种链路下都能进，所以它的动作放在事件工作区分支之前。
  // 已经在设置页时不改返回目标：否则返回键会把用户留在设置页里。
  if (action==='memory-open') {clearMemoryDocument();screen='memory';render();void readMemoryDocument();return;}
  if (action==='memory-back') {clearMemoryDocument();screen='settings';render();return;}
  if (action==='memory-retry') {void readMemoryDocument();return;}
  if (action==='open-settings') {
    if (screen==='memory') {clearMemoryDocument();screen='settings';render();return;}
    if (screen!=='settings') settingsFrom=screen;
    screen='settings';
    // 重开设置页要回读一次原生状态：Host 可能已经收过摘要，原生也可能已排队撤回，
    // 页面不能拿上一次缓存的「等待同步」继续骗用户。
    const okx=okxGoal();
    if (okx) {okxStale.add(okx.id);queueOkxStatus(okx.id);}
    void updateLocationStatus();
    render();
    return;
  }
  if (action==='settings-back') {screen=settingsFrom||'home';render();return;}
  if (action==='workspace-reset') {openWorkspaceReset();return;}
  if (action==='goal-delete') {openGoalDelete();return;}
  if (action==='settings-retry-connection') {void refreshAgentConnection().then(()=>render());return;}
  if (action==='settings-location') {void updateLocationStatus(nativeLocationStatus?.permission==='unavailable'?'status':'connect');return;}
  if (action==='settings-retry-health') {void refreshFromNative(true).then(()=>render());return;}
  if (action==='new-goal') {discardVoice();beginNewGoal();return;}
  // 语音输入：只有原生桥存在时这些按钮才会渲染出来。
  if (action==='voice-start') {startVoice();return;}
  if (action==='voice-stop') {stopVoice();return;}
  if (action==='voice-cancel') {discardVoice();renderEventUpdate();return;}
  if (action==='voice-open-settings') {try {voiceBridge()?.openSettings?.();} catch { /* 设置打不开时用户仍可继续打字。 */ } return;}
  if (eventWorkspace) {
    if (action==='event-request-resume') {
      try {await eventWorkspace.resumeRequest(actionTarget.dataset.eventId);} catch {notice('暂时无法继续，请稍后重试');}
      return;
    }
    if (action==='event-task-detail') {
      // 分页加载出来的历史卡片同样能打开详情：任务在快照里或按需翻页取回的都算数。
      const view=eventWorkspace.view();
      const task=eventWorkspace.taskById(view.activeGoalId,actionTarget.dataset.taskId,actionTarget.dataset.occurrenceId);
      if (task&&(task.status!=='cancelled'||historicalTask(task))) {
        selectedEventTaskId=task.id;selectedOccurrenceId=task.occurrence?.id;focusedEventRecommendation=null;
        taskListEntry={screen,goalId:view.activeGoalId,taskId:task.id,occurrenceId:actionTarget.dataset.occurrenceId,
          scrollTop:nativePage?app.scrollTop:window.scrollY,linkTop:actionTarget.getBoundingClientRect?.().top};
        screen='task';render();
        pageScroller.scrollTo({top:0,behavior:'instant'});
        app.querySelector('[data-action="event-task-back"]')?.focus({preventScroll:true});
      }
    } else if (action==='event-automatic-tasks') {screen='automatic';render();void loadMoreHistory();}
    else if (action==='event-task-history') {screen='history';render();void loadMoreHistory();}
    else if (action==='event-task-pending') {screen='home';taskListEntry=null;render();}
    else if (action==='event-task-history-more') {void loadMoreHistory();}
    else if (action==='event-suggestion') {
      const workspace=eventWorkspace,{id,version,choice,option}=actionTarget.dataset;
      try {
        const eventId=await workspace.actOnSuggestion(id,Number(version),choice,option);
        await workspace.sync({afterCurrent:true});
        const reason=workspace.occurrenceFailure(eventId);
        if (reason && workspace===eventWorkspace) notice(reason);
      } catch(error) {if (workspace===eventWorkspace) {notice(error.message);void workspace.sync();}}
    }
    else if (action==='event-occurrence-action') {
      const workspace=eventWorkspace,{taskId,occurrenceId,revision,choice}=actionTarget.dataset;
      if (choice==='completed') openEventTaskCompleteConfirm(taskId,occurrenceId,Number(revision));
      else {
        try {await submitOccurrence(workspace,taskId,occurrenceId,Number(revision),choice);}
        catch(error) {if (workspace===eventWorkspace) notice(error.message);}
      }
    }
    else if (action==='event-task-complete') {openEventTaskCompleteConfirm(actionTarget.dataset.taskId);}
    else if (action==='event-task-back') {returnToTaskList();}
    else if (action==='event-chat') {discardVoice();selectedEventTaskId=null;focusedEventRecommendation=null;taskListEntry=null;screen='agent';render();}
    else if (action==='event-recommendation-feedback') {
      if (eventWorkspace.prepareRecommendationFeedback(actionTarget.dataset.eventId)) {focusedEventRecommendation=null;screen='agent';render();}
    }
    else if (action==='event-health-connect') {void connectHealth();}
    else if (action==='event-okx-connect') {
      // 设置页显示的可能是「本人获推荐的目标」，不一定是当前选中的那个。
      const goalId=screen==='settings'?okxGoal()?.id:eventWorkspace.view().activeGoalId;
      void connectOkx(goalId);
    }
    else if (action==='agent-back') {
      discardVoice();
      selectedEventTaskId=null;focusedEventRecommendation=null;taskListEntry=null;
      if (!eventWorkspace.view().activeGoalId) eventWorkspace.leaveConversation();
      screen='home';render();
    }
    return;
  }
  if (action === 'agent-back') {screen='home';render();}
  if (action === 'connect-health') connectHealth();
  if (action === 'connect-finance') { saveFinance(connectFinanceDemo()); notice('已打开理财演示连接'); }
  if (action === 'finance-event') { saveFinance(addFinanceDemoRecord(finance)); notice('已记录一笔 +¥800 演示结余'); }
  if (action === 'clear-health-data') void clearHealthData();
});
app.addEventListener('submit', async event => {
  if (!['pair-form','agent-form','nickname-form'].includes(event.target.id)) return;
  event.preventDefault();
  if (event.target.id==='nickname-form') {
    // 换绑进行中时，页面上的表单还属于上一台 Host：这时保存昵称会把旧身份的草稿
    // 写进新身份，直接拦住。
    if (connectionBusy) {notice('Along 连接正在切换，请等它完成后再保存昵称');return;}
    const value=String(new FormData(event.target).get('nickname')||'');
    const clean=cleanNickname(value);
    const scope=event.target.dataset?.scope||currentProfileScope();
    if (scope!==currentProfileScope()) return;
    if (scope!==DEVICE_SCOPE) {
      const revision=readStored(nicknameRevisionKey(scope),undefined);
      localStorage.setItem(nicknameEditKey(scope),JSON.stringify({nickname:clean,revision}));
    }
    saveProfile(clean,scope);
    void syncNickname();
    nicknameDraft=null;
    nicknameDraftScope=null;
    notice(clean?'昵称已保存':'已清除昵称');
    render();
    return;
  }
  const formElement=event.target;
  const form=new FormData(formElement);
  if (connectionBusy) return;
  if (formElement.id==='pair-form') {
    connectionBusy=true;
    formElement.querySelector?.('button')?.setAttribute('disabled','');
    try {
      await connectionRestoration;
      const baseURL=String(form.get('baseURL')||'').trim().replace(/\/$/,'');
      const result=await agentCall({baseURL},'/pair',{code:String(form.get('code')||'').trim()});
      if (typeof result?.token!=='string'||!/^[a-f0-9]{64}$/i.test(result.token)) throw Error('Along 未返回有效配对凭证');
      const config={baseURL,token:result.token};
      if (result.eventProtocol!==1) throw Error(INCOMPATIBLE_HOST);
      const saved=validConfig({...config,...await saveNativeConnection(config)});
      if (!saved) throw Error('Along 未返回有效绑定');
      activateAgentConfig(saved,{rebind:true});
      await refreshAgentConnection();
      if (agentConnection.status==='ready') notice('已连接 Along，之后会自动恢复');
      else if (agentConnection.status==='error') notice('已配对 Along，但服务暂不可用，可以在设置里重试');
      else notice('已配对 Along，正在确认服务状态');
    } catch(error) { notice(error.message || 'Along 连接未更新'); }
    finally { connectionBusy=false;render(); }
    return;
  }

  if (agentBusy||!eventWorkspace) return;
  const message=String(form.get('message')).trim();
  if (!message) return;
  const workspace=eventWorkspace;
  // 用户先手动发送：本次录音立刻作废，迟到的转写不能再落到这条已发送的会话上。
  discardVoice();
  voiceDenied=null;
  waitingForSavedGoal=false;
  void enableAgentNotifications().then(()=>{
    if (eventWorkspace===workspace) {lastNotificationProjection='';return workspace.sync();}
  });
  agentBusy=true;
  agentBusyOwner=workspace;
  // 菜单跟着这次发送收起：发送在途与失败时都不再挂在输入框下方。
  imageMenuScope=null;
  renderEventUpdate();
  const image=chatImage;
  try {
    await workspace.submit(message,image);
    if (eventWorkspace!==workspace) return;
    // 上传期间若用户又换了一张图，只释放这一张：新的那张仍留在输入区。
    discardChatImage(image);
    formElement.reset();
    const input=app.querySelector('#agent-form textarea');
    if (input) input.value='';
    void workspace.sync();
  } catch(error) {
    // 上传或入队失败：图片与文字都留在输入区，用户可以重试或移除图片再发。
    if (eventWorkspace===workspace) notice(error.message||'消息尚未保存，请保留原文后重试');
  }
  finally {if (eventWorkspace===workspace&&agentBusyOwner===workspace) {agentBusy=false;agentBusyOwner=null;renderEventUpdate();}}
});
window.addEventListener('along-health-update',event=>{
  if (document.visibilityState==='hidden') return;
  let next;
  try {next=setSnapshot(state,event.detail,'healthkit');} catch {return;}
  nativeHealthStatus='available';
  saveHealth(next);
});
window.addEventListener('along-notification-open',event=>{
  const detail=event.detail;
  if (!detail?.userId||!detail.eventId) return;
  notificationGeneration++;
  lastNotificationProjection='';
  void openEventNotification(detail).catch(()=>{});
});
// 原生语音回调：{sessionId, state, text?, code?}。旧会话、迟到回调与重复终态都在这里被丢掉。
window.addEventListener('along-speech',event=>{handleVoiceEvent(event?.detail);});
sheet.addEventListener('cancel',()=>{goalDeleteConfirmation=null;taskCompletionConfirmation=null;});
sheet.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'close') {taskCompletionConfirmation=null;sheet.close();}
  if (action==='workspace-reset-cancel'||action==='workspace-reset-confirm') {
    const confirmation=resetConfirmation;
    resetConfirmation=null;sheet.close();
    if (action==='workspace-reset-confirm'&&confirmation) void confirmWorkspaceReset(confirmation.workspace,confirmation.version);
  }
  if (action==='goal-delete-cancel'||action==='goal-delete-confirm') {
    const confirmation=goalDeleteConfirmation;
    goalDeleteConfirmation=null;sheet.close();
    if (action==='goal-delete-confirm'&&confirmation) void confirmGoalDelete(confirmation);
  }
  if (action==='event-task-complete-cancel'||action==='event-task-complete-confirm') {
    const confirmation=taskCompletionConfirmation;
    taskCompletionConfirmation=null;
    sheet.close();
    if (action==='event-task-complete-confirm'&&confirmation) void completeEventTask(confirmation);
  }
  if (action === 'health-demo') {
    saveHealth(setSnapshot(state, {steps:6842, weightKg:64.2, workoutMinutes:75, workoutCount:2, sleepMinutes:437}, 'demo'));
    sheet.close();
  }
});
if (eventConnection()) connectEventWorkspace(eventConnection().userId);
if ('scrollRestoration' in history) history.scrollRestoration='manual';
render();
if (!nativePage) {
  requestAnimationFrame(()=>window.scrollTo({top:0,left:0,behavior:'instant'}));
  setTimeout(()=>window.scrollTo({top:0,left:0,behavior:'instant'}),120);
  setTimeout(()=>window.scrollTo({top:0,left:0,behavior:'instant'}),420);
}
async function restoreAlongConnection() {
  try {
    const saved=validConfig(await loadNativeConnection());
    if (saved) {
      activateAgentConfig(saved);
      render();
    }
  } catch {
    // A transient Keychain failure leaves the WKWebView connection available.
  }
}
const connectionRestoration=restoreAlongConnection();
const initialConnectionCheck=connectionRestoration.then(async()=>{
  const config=agentConfig;
  if (config.token) {
    if (eventConnection()) {
      connectEventWorkspace(eventConnection().userId);
      // The verified offline cache must be usable while the Host request is still pending.
      render();
    }
    await refreshAgentConnection();
  }
});
let lastNativeRefresh = 0;
let readingNative=false;
async function refreshFromNative(force=false) {
  if (!window.AlongHealthBridge?.refresh||readingNative||document.visibilityState==='hidden') return;
  if (!force&&Date.now()-lastNativeRefresh<15_000) return;
  readingNative=true;
  lastNativeRefresh=Date.now();
  const generation=sourceGeneration;
  try {
    const snapshot=await window.AlongHealthBridge.refresh();
    if (generation===sourceGeneration) window.dispatchEvent(new CustomEvent('along-health-update',{detail:snapshot}));
  } catch(error) {
    if (generation!==sourceGeneration) return;
    nativeHealthStatus=error?.code==='health_not_connected'?'unlinked':'unavailable';
    // 读取失败要当场看得见：设置页正开着却一直停在「检查中」，等于没告诉用户任何事。
    if (screen==='home'||screen==='settings') render();
  } finally { readingNative=false; }
}
void refreshFromNative();
function syncVisibleWorkspace(retryOnly=false) {
  if (eventWorkspace) refreshRecommendationValidity();
  if (agentConnection.status==='ready') {
    void eventWorkspace?.sync();
    void syncNickname(retryOnly);
  }
  else if (agentConnection.status==='error'&&!agentConnection.incompatible&&![401,403].includes(agentConnection.httpStatus)) {
    void refreshAgentConnection();
  }
}
function resumeNativeHealth() {
  lastNotificationCheck=0;
  syncVisibleWorkspace();
  refreshChangedMemory();
  void refreshFromNative();
}
window.addEventListener('pageshow',resumeNativeHealth);
window.addEventListener('focus', () => {refreshRecommendationValidity();void refreshFromNative();refreshChangedMemory();});
window.addEventListener('along-foreground',()=>{refreshRecommendationValidity();refreshChangedMemory();});
window.addEventListener('offline',()=>{memoryOffline=true;refreshChangedMemory();});
window.addEventListener('online',()=>{memoryOffline=false;void readMemoryDocument();});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resumeNativeHealth(); });
setInterval(()=>{
  if (document.visibilityState!=='hidden') {syncVisibleWorkspace(true);void readMemoryDocument();}
},3000);
