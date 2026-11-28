import {KEY, loadState, setSnapshot, summaryHasData} from './health.mjs?v=115';
import {ACTIVE_GOAL_KEY, FINANCE_KEY, ensureHealthGoal, withoutDefaultHealthGoal, loadFinance, connectFinanceDemo, addFinanceDemoRecord, healthView, financeView} from './workspace.mjs?v=115';
import {createEventWorkspace, recurringPlan, chatTimeline, captureChatAnchor, anchoredScrollTop} from './event-workspace.mjs?v=115';
import {recommendationCard} from './recommendations.mjs?v=115';
import {dataSourceProvider} from './data-sources.mjs?v=115';
import {taskResultBodyRelevant} from './task-results.mjs?v=115';
import {taskResultCard,captureResultReading,restoreResultReading} from './task-result-view.mjs?v=115';
import {AGENT_KEY, GOALS_KEY, CONVERSATIONS_KEY, readStored, agentCall, loadNativeConnection, saveNativeConnection} from './agent-client.mjs?v=115';
import {ADAPTIVE_LAYOUTS_KEY, goalDomain, isCustomGoalKey, safeAdaptiveLayout} from './adaptive-ui.mjs?v=115';
import {NICKNAME_MAX,cleanNickname,readProfile,writeProfile,scopeKey,DEVICE_SCOPE,isLegacyScope,hostOfScope,bindingFingerprint,profileNickname as profileNicknameFor,adoptProfile as adoptProfileFor,setNickname} from './user-profile.mjs?v=115';
const TICKET_KEY = 'along.goal-ticket.v1';
const PLANNING_STATE_KEY='along.contextual-planning.v1';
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
// 设置页里正在输入、尚未保存的昵称。null 表示没在编辑，页面显示已保存的值。
// 草稿要带上它属于哪一对身份：换绑到另一台 Host（或另一个 UID）之后，
// 上一对身份的草稿不能跟着飘过去，也不能被误存进新身份。
let nicknameDraft = null;
let nicknameDraftScope = null;
let agentBusy = false;
let agentBusyOwner = null;
let connectionBusy = false;
const storedAgentConfig=readStored(AGENT_KEY,{});
let agentConfig=nativePage&&isRetiredLocalConnection(storedAgentConfig)?{}:storedAgentConfig;
let agentConnection = {status:agentConfig.token?'checking':'unconfigured',error:''};
let eventWorkspace=null,eventWorkspaceBinding=null;
const okxStates=new Map();
const okxPending=new Map();
// 待回读的 OKX 目标：设置页重开时标记一次，原生状态回读后就清掉。
const okxStale=new Set();
let focusedEventRecommendation=null;
let selectedEventTaskId=null;
// 任务详情是从哪里进来的：动态任务列表还是历史任务列表——返回时回到同一处。
let eventTaskDetailOrigin='home';
let pendingRecommendationOpen=null;
let localSelection=null,waitingForSavedGoal=false;
let lastNotificationProjection='',lastNotificationCheck=0;
let renderedRecommendationValidity='';
const EVENT_CONNECTION_KEY='along.event-connection.v1';
// 绑定标识（docs/iphone-ca-profile-design.md §2.2）：优先用原生给的 bindingScopeId；
// 原生还没回填时退回配对 token —— 它同样稳定（换叶证书不变）、同样随换端变化，
// 而且不是新暴露的凭证（token 本来就存在 AGENT_KEY 里）。
// 叶指纹不再参与归属判定：换 CA 叶证书不该被当成换用户。
function bindingKeyOf(config) {
  return config?.bindingScopeId||config?.token||'';
}
// 「同一绑定」与「真换端」的判定（docs/iphone-ca-profile-design.md §2.2）。
//
// 升级到 CA 形态时，旧 App 的本地连接只有 {baseURL, fingerprint, token}，没有 bindingScopeId；
// 升级当次原生回填了 bindingScopeId，于是「绑定键」从 token 变成 bindingScopeId。
// 那是同一台设备、同一个 origin、同一个配对 token 的口径升级，不是换用户也不是换端——
// 如果把它当成换端，每日委托授权会被静默撤销且无法自动恢复（数据丢失型回归）。
//
// 因此分两层看：
//   - 身份身份层（origin + token）：换 origin 或换 token 才是真换端；
//   - 归属键层（bindingScopeId）：口径升级时旧记录没有它，需要一次性映射。
// 同一绑定的口径升级（origin 与 token 都没变）保留授权与提醒时间；
// 真实换端仍然隔离（见 activateAgentConfig 的 replaceBinding）。
function sameBindingIdentity(previous,config) {
  if (!previous?.token||!config?.token) return false;
  if (previous.token!==config.token) return false;
  const previousOrigin=originOf(previous.baseURL);
  const configOrigin=originOf(config.baseURL);
  // 两边都解析不出 origin 时不能判成同一绑定：那会把两个不同的 host 当成同一台设备，
  // 既不撤销委托也不隔离工作区。解析不出来一律按「不是同一绑定」处理。
  if (!previousOrigin||!configOrigin) return false;
  return previousOrigin===configOrigin;
}
// 规范化 origin（scheme/host/有效端口），与原生 bindingScopeId 的派生口径一致。
//
// 非 https 的地址不能折叠成同一个空串：那会让 http://a.example.com 与
// http://b.example.com 被判成「同一绑定」，从而既不撤销委托也不隔离工作区。
// 解析不了就返回 null，并让 sameBindingIdentity 判为「不是同一绑定」——
// 宁可误判成换端（安全侧），也不能误判成同一绑定。
function originOf(baseURL) {
  if (typeof baseURL!=='string'||!baseURL.trim()) return null;
  try {
    const url=new URL(baseURL);
    if (url.protocol!=='https:') return null;
    const port=url.port||'443';
    return `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
  } catch { return null; }
}
function isRetiredLocalConnection(config) {
  if (config?.trustPolicy==='legacy-local-pin-v1') return true;
  const origin=originOf(config?.baseURL);
  // Old WebView caches predate trustPolicy.
  return /^https:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)[\d.]+:/.test(origin)||
    /^https:\/\/(?:[^:]+\.)?(?:local|localhost|home\.arpa):/.test(origin);
}
function eventConnection(config=agentConfig) {
  const saved=readStored(EVENT_CONNECTION_KEY,null);
  if (!saved?.userId) return null;
  if (saved.bindingOrigin&&saved.bindingOrigin!==originOf(config?.baseURL)) return null;
  if (saved.bindingScopeId) return saved.bindingScopeId===bindingKeyOf(config)?saved:null;
  // 迁移期的临时双读（docs/iphone-ca-profile-design.md §2.2）：旧记录只有叶指纹，
  // 没有 bindingScopeId。叶指纹不能继续当归属身份，但同一次配对留下的本地记录
  // 需要一次性映射到当前绑定作用域，否则用户会看到本机目标与事件工作区「凭空消失」。
  // 映射只在指纹与当前连接完全一致时生效，写入后统一是 v2 结构。
  if (!saved.fingerprint||!config?.fingerprint||saved.fingerprint!==config.fingerprint||!config.token) return null;
  const bindingOrigin=originOf(config?.baseURL);
  if (!bindingOrigin) return null;
  const migrated={bindingScopeId:bindingKeyOf(config),userId:saved.userId,bindingOrigin};
  localStorage.setItem(EVENT_CONNECTION_KEY,JSON.stringify(migrated));
  return migrated;
}
// Only origin-bearing token-era records can migrate without native ownership evidence.
// A token alone cannot identify the original Host after an interrupted endpoint change.
function migrateEventConnection(previous,config) {
  if (!sameBindingIdentity(previous,config)||!config.bindingScopeId) return;
  const saved=readStored(EVENT_CONNECTION_KEY,null);
  if (!saved?.userId||saved.bindingScopeId!==previous.token||
      saved.bindingOrigin!==originOf(previous.baseURL)) return;
  localStorage.setItem(EVENT_CONNECTION_KEY,JSON.stringify({...saved,bindingScopeId:config.bindingScopeId}));
}
async function restoreLegacyEventConnection(config) {
  const saved=readStored(EVENT_CONNECTION_KEY,null);
  if (!saved?.userId||!config.bindingScopeId||saved.bindingScopeId!==config.token||
      !originOf(config.baseURL)||saved.bindingOrigin&&saved.bindingOrigin!==originOf(config.baseURL)) return;
  // Build78 discarded the origin when it wrote the token-era event binding. The
  // protected native outbox remembers the user previously verified for the full binding.
  // This reads ownership only; it cannot configure HealthKit, upload or modify that outbox.
  const owner=await window.AlongAgentBridge?.connection?.('workspace');
  if (agentConfig!==config||JSON.stringify(readStored(EVENT_CONNECTION_KEY,null))!==JSON.stringify(saved)||
      owner?.userId!==saved.userId||owner?.bindingScopeId!==config.bindingScopeId||
      originOf(owner?.baseURL)!==originOf(config.baseURL)) return;
  localStorage.setItem(EVENT_CONNECTION_KEY,JSON.stringify({bindingScopeId:config.bindingScopeId,userId:saved.userId,
    bindingOrigin:originOf(config.baseURL)}));
}
function disconnectEventWorkspace() {
  eventWorkspace?.dispose();
  eventWorkspace=null;
  eventWorkspaceBinding=null;
  okxStates.clear();okxPending.clear();okxStale.clear();
  focusedEventRecommendation=null;selectedEventTaskId=null;pendingRecommendationOpen=null;eventTaskDetailOrigin='home';
  waitingForSavedGoal=false;
  lastNotificationProjection='';lastNotificationCheck=0;
}
function connectEventWorkspace(userId) {
  const binding={bindingScopeId:bindingKeyOf(agentConfig),userId,bindingOrigin:originOf(agentConfig.baseURL)};
  const previous=eventConnection();
  localStorage.setItem(EVENT_CONNECTION_KEY,JSON.stringify(binding));
  // 身份确认了：把还挂在设备上的昵称认领到它。认领只改昵称归属，UID 与配对关系不动。
  adoptProfile(userId);
  const bindingKey=JSON.stringify([agentConfig.baseURL,bindingKeyOf(agentConfig),agentConfig.token,userId]);
  if (!eventWorkspace||previous?.userId!==userId||eventWorkspaceBinding?.key!==bindingKey) {
    disconnectEventWorkspace();
    const binding={key:bindingKey};
    const workspace=createEventWorkspace({config:{...agentConfig,userId},onChange:()=>{
      if (eventWorkspace===workspace) renderEventUpdate();
    },
      onNotifications:window.AlongAgentBridge?.notification?value=>syncEventNotifications(value,binding):undefined});
    eventWorkspace=workspace;
    eventWorkspaceBinding=binding;
    const health=healthStateForWorkspace(state);
    if (health!==state) persistHealthState(health);
    const view=eventWorkspace.view();
    waitingForSavedGoal=!view.activeGoalId&&!view.composing;
    if (!waitingForSavedGoal&&localSelection?.initial) localSelection=null;
    if (!localSelection&&waitingForSavedGoal) {
      const choices=localGoalEntries();
      const local=choices.find(item=>item.key===storedActiveGoal)??choices[0];
      if (local) localSelection={key:local.key,initial:true};
    }
    screen=screen==='settings'?'settings':localSelection||view.activeGoalId?'home':'agent';
  }
  void Promise.resolve(window.AlongHealthBridge?.healthEvents?.()).catch(()=>{});
}
const goalCustom = readStored(GOALS_KEY, {health:null, finance:null, custom:null});
const conversations = readStored(CONVERSATIONS_KEY, {});
const storedLayouts = readStored(ADAPTIVE_LAYOUTS_KEY, {});
const goalLayouts = Object.fromEntries(Object.entries(storedLayouts).map(([key,value])=>[key,safeAdaptiveLayout(value,goalDomain(key))]));
let nativeHealthStatus=window.AlongHealthBridge?.refresh?'checking':'available';
let sourceGeneration=0;

function activateAgentConfig(config,{rebind=false}={}) {
  const sameBinding=sameBindingIdentity(agentConfig,config);
  if (!rebind&&sameBinding) migrateEventConnection(agentConfig,config);
  if (!rebind&&sameBinding&&agentConfig.baseURL===config.baseURL&&bindingKeyOf(agentConfig)===bindingKeyOf(config)) return;
  localStorage.setItem(AGENT_KEY,JSON.stringify(config));
  if (rebind||agentConfig.token&&!sameBinding) {
    disconnectEventWorkspace();
    localSelection=null;
    localStorage.removeItem(EVENT_CONNECTION_KEY);
    notificationGeneration++;
    agentBusy=false;
    agentBusyOwner=null;
  }
  agentConfig=config;
  adoptCurrentScope();
  agentConnection={status:'checking',error:'',httpStatus:null};
}

function syncAgentViewportHeight() {
  const height=window.visualViewport?.height || window.innerHeight;
  document.documentElement.style.setProperty('--agent-viewport-height',`${Math.round(height)}px`);
  resetDocumentScroll();
}
// 软键盘弹出时 iOS 会滚动文档去露出输入框。原生壳的页面主体是 position:fixed 的，
// 这一滚会把整个界面（含底部输入区）顶到可视区上方，发送键就落在可视区外点不到。
// 输入区本来就在按可视区收缩后的界面底部，把文档滚回顶部就能让它留在屏内。
// 只在原生壳里复位：网页端的文档滚动就是正常浏览，拦掉会让人没法往下看。
function resetDocumentScroll() {
  if (nativePage && window.scrollY) window.scrollTo(0,0);
}
syncAgentViewportHeight();
window.visualViewport?.addEventListener('resize',syncAgentViewportHeight);
window.addEventListener('resize',syncAgentViewportHeight);
if (nativePage) window.addEventListener('scroll',resetDocumentScroll,{passive:true});
if (!eventConnection()||restoringExperiment) persistHealthState(state);

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
// 仓库外的 Agent 服务给出的字段不保证是字符串：不能直接对它调用 .slice()，
// 那会在 render() 里抛 TypeError，整个界面停在旧页面上再也动不了。
const shortText = (value,max=8) => typeof value==='string'&&value?value.slice(0,max):'—';
// 旧版本宿主写下的记录里可能没有时间戳：Intl 格式化无效日期会抛 RangeError，
// 整个 render() 挂掉，界面停在旧页面上再也动不了。
const formatStamp = (value,options) => {
  // 宿主用 0 表示「起始时间未知」（Number(entry.createdAt)||0），
  // 那不是 1970 年：显示一个看起来很正常的时间，比显示「未知」更糟。
  if (value==null || value===0 || typeof value==='boolean') return '—';
  const date=new Date(value);
  return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',options).format(date):'—';
};
const formatDate = value => formatStamp(value,{month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'});
const formatTime = value => formatStamp(value,{hour:'2-digit', minute:'2-digit'});
function notice(message) {
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3200);
}
// The OS queue can include a dated action explicitly requested on the paired Mac.
let reminderRead=null;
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
  if (screen==='agent'||screen==='settings') render();
  try {
    const status=await agentCall(config,'/connection/status',{});
    if (agentConfig!==config||seq!==agentProbeSeq) return;
    if (status?.eventProtocol!==1) {
      agentConnection={status:'error',incompatible:true,error:INCOMPATIBLE_HOST};
      render();
      return;
    }
    if (status.along!==true||status.ready!==true||typeof status.userId!=='string'||!status.userId)
      throw Error('Along 服务尚未就绪');
    connectEventWorkspace(status.userId);
    agentConnection={status:'ready',error:'',httpStatus:null};
    render();
    void eventWorkspace.sync();
  } catch(error) {
    if (agentConfig!==config||seq!==agentProbeSeq) return;
    agentConnection={status:'error',error:error.message||'连接检查失败',httpStatus:typeof error.status==='number'?error.status:null};
    if (eventWorkspace) renderEventUpdate();
    else render();
  }
}
function healthStateForWorkspace(next) {
  if ((eventWorkspace||eventConnection())&&!localGoalEntries().some(entry=>entry.key==='health')) return withoutDefaultHealthGoal(next);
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
// 昵称属于「已核验的 Host + UID」这一对身份：同一台 Host 换用户（UID 变了）
// 或换一台 Host（哪怕回传同一个 UID）都看不到对方的昵称。
// Host 用 origin 归一：地址或端口不同就是另一台 Host。
function currentProfileScope() {
  const bound=eventConnection();
  const userId=bound?.userId||null;
  // Host 也要算进归属：新协议用核验过的 origin；旧协议 Host 不回传 UID，
  // 但「连的是哪台 Host」是确定的，同样按 Host 分桶，不能让所有 Host 共用本机桶。
  const host=bound?.bindingOrigin||originOf(agentConfig.baseURL)||'';
  // 连都没连上（连 Host 都不知道）：先记在本机桶，等配对确认身份后再认领。
  if (!host) return DEVICE_SCOPE;
  return scopeKey(host,userId||'');
}
function storedProfile() { return readProfile(localStorage.getItem(PROFILE_KEY)); }
function profileNickname() { return profileNicknameFor(storedProfile(),currentProfileScope()); }
// 保存昵称到指定作用域（默认当前作用域）。
// 旧协议作用域（Host 有、UID 空）要记下这次绑定：只有同一个绑定升级协议时才认领，
// 换配对码重新配对（凭据变了）时新身份独立显示。
function saveProfile(nickname,scope=currentProfileScope()) {
  const owner=isLegacyScope(scope)?bindingFingerprint(agentConfig):'';
  const record=setNickname(storedProfile(),scope,nickname,{legacyOwner:owner});
  // 一条昵称都没留下时把存储删掉，别留一个空壳记录。
  if (record&&Object.keys(record.nicknames||{}).length) localStorage.setItem(PROFILE_KEY,writeProfile(record));
  else localStorage.removeItem(PROFILE_KEY);
  return record;
}
// 身份确认后，把还挂在设备上的昵称认领到该身份：昵称跟着走，UID 不变。
function adoptProfile(userId) {
  if (!userId) return;
  const host=eventConnection()?.bindingOrigin||originOf(agentConfig.baseURL)||'';
  if (!host) return;
  adoptScope(scopeKey(host,userId));
}
// 把本机桶里还没认领的昵称认领到当前作用域。
// 旧协议 Host 不回传 UID，但「连的是哪台 Host」是确定的：作用域就是那台 Host，
// 不给 UID。这时本机桶里的昵称也要认领过去，否则用户会以为刚设的昵称没了。
function adoptCurrentScope() {
  const scope=currentProfileScope();
  if (scope===DEVICE_SCOPE) return;
  adoptScope(scope);
}
function adoptScope(scope) {
  const before=storedProfile();
  const record=adoptProfileFor(before,scope,{binding:bindingFingerprint(agentConfig)});
  // 没有可认领的昵称时什么都不写：不能凭空造出一条空的本机记录。
  if (record&&writeProfile(record)!==writeProfile(before)) localStorage.setItem(PROFILE_KEY,writeProfile(record));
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
function demoModel(key=activeGoal) {
  return key==='finance'?financeView(finance,goalCustom.finance):healthView(localHealthViewState(),goalCustom.health);
}
function home() {
  const local=localGoalEntries();
  const selected=local.find(item=>item.key===localSelection?.key);
  const picker=`<div class="goal-switch"><label for="goal-select">当前目标</label><div class="goal-switch-actions"><div class="select-wrap"><select id="goal-select" aria-label="切换目标"><option value="health" ${!selected&&activeGoal==='health'?'selected':''}>健康 · 每周运动</option><option value="finance" ${!selected&&activeGoal==='finance'?'selected':''}>理财 · 应急储备</option>${local.length?`<optgroup label="本机已存目标">${local.map(item=>`<option value="local:${esc(item.key)}" ${selected===item?'selected':''}>${esc(item.title)}</option>`).join('')}</optgroup>`:''}</select><span aria-hidden="true">⌄</span></div><button class="goal-add-button" data-action="new-goal">新建</button></div></div>`;
  if (selected) return localRecordPage(localSelection,selected.title,picker,'');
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
  return `<form id="pair-form"><input name="baseURL" type="url" aria-label="Along 服务地址" placeholder="Along 服务地址" value="${esc(agentConfig.baseURL||'')}" required><input name="code" aria-label="一次性连接码" placeholder="一次性连接码" inputmode="numeric" required><button class="button" ${connectionBusy?'disabled':''}>${agentConfig.token?'重新配对':'连接 Along'}</button></form>`;
}
function connectionSetup(error) {
  return `<details class="agent-setup" data-agent-connection><summary>${error?`连接需处理 · ${esc(error)}`:'Along 连接'}</summary>${pairForm()}</details>`;
}
// 设置页的三个功能都用同一批既有流程：健康与 OKX 走原生桥接的既有授权，
// 配对走既有的 /pair 与 Keychain 凭据。设置页只做状态汇总与入口，不新造连接逻辑。
function healthSourceStatus() {
  if (nativeHealthStatus==='checking') return {label:'检查中',kind:'none',detail:'正在确认本机健康读取权限。'};
  if (nativeHealthStatus==='unlinked') return {label:'未连接',kind:'none',detail:'本机没有可用的健康数据授权，可以重新连接。'};
  if (nativeHealthStatus==='unavailable') return {label:'读取失败',kind:'none',detail:'暂时读不到本机健康数据，可以重试。'};
  if (state.source==='demo') return {label:'演示数据',kind:'demo',detail:'当前是演示数据，没有连接真实健康数据。'};
  if (state.source==='healthkit') {
    const types=state.snapshot?.selectedTypes?.length??0;
    // 选了类型却读不到任何数值：这台机现在拿不到健康记录（没样本、权限被撤、
    // 或读取失败）。这时不能说「已连接」——那会让用户以为数据已经接上了。
    // 空读数按 health.mjs 的口径不算「用户没有数据」，所以要看真实读数而不是状态位。
    if (!summaryHasData(state.snapshot)) return {label:'无可读取记录',kind:'none',detail:`已选 ${types} 项，但本机读不到数值。请检查系统健康权限或「健康」App 里是否有记录。`};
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
  if (status.error) return {label:'连接失败',kind:'none',detail:`${where}连接状态暂不可用，可以重试。`};
  if (status.state==='connected') return {label:'已连接',kind:'real',detail:`${where}只读 · ${status.syncState==='received'?'云端已收到摘要':'等待同步到云端'}`};
  // 本机已经停了采集、但撤回还排着队等 Host 收尾：这跟「从没连过」不是一回事，
  // 不能混成同一句话（原生 PhoneSourceCoordinator 的 syncState 就是这么分的）。
  if (status.syncState==='pending') return {label:'已停止采集',kind:'none',detail:`${where}本机已停止采集，撤回仍待 Host 接收。`};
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
  if (!agentConfig.token) return {label:'未配对',kind:'none',detail:'还没有连接 Along 服务。'};
  if (agentConnection.status==='ready') return {label:'已连接',kind:'real',detail:`${agentConfig.baseURL||''}`};
  if (agentConnection.status==='error') {
    const code=agentConnection.httpStatus;
    const reason=agentConnection.error||'连接检查失败';
    if (agentConnection.incompatible) return {label:'已配对',kind:'none',detail:reason};
    if (code===401||code===403) return {label:'已配对',kind:'none',detail:`凭据已失效，需要重新配对：${reason}`};
    if (typeof code==='number'&&code>=500) return {label:'已配对',kind:'none',detail:`服务暂不可用（Agent 未就绪）：${reason}`};
    // 拿不到状态码：请求多半没到 Host（网络不通、地址不对、服务没起）。
    // 原生给的传输错误文案本身会说清是哪一种，这里不再替它猜。
    return {label:'已配对',kind:'none',detail:`服务暂不可用，暂时联系不上 Along 服务：${reason}`};
  }
  return {label:'检查中',kind:'none',detail:'正在验证 Along 服务。'};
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
function sourceCard(symbol,name,status,action) {
  return `<div class="connection-card"><div class="connection-symbol" aria-hidden="true">${symbol}</div><div class="connection-copy"><div class="connection-name"><strong>${esc(name)}</strong><span class="source-tag ${esc(status.kind)}">${esc(status.label)}</span></div><p>${esc(status.detail)}</p></div><button class="agent-action connection-agent-action" data-action="${esc(action.id)}" ${action.disabled?'disabled':''}>${esc(action.label)}</button></div>`;
}
function settingsPage() {
  const nickname=profileNickname();
  // 正在输入的昵称先记在草稿里：后台同步会重画整页，不能把用户打到一半的字抹掉。
  // 草稿只在它所属的作用域里有效：换绑之后回到别的身份，就该看到那边已存的（或空的）值。
  const scope=currentProfileScope();
  const draft=nicknameDraftScope===scope?(nicknameDraft??nickname):nickname;
  const userId=currentUserId();
  const health=healthSourceStatus();
  const healthAction=eventWorkspace?'event-health-connect':'connect-health';
  const healthButton=health.kind==='real'?{id:healthAction,label:'管理'}
    :(health.label==='读取失败'||health.label==='无可读取记录')?{id:'settings-retry-health',label:'重试'}
    :{id:healthAction,label:'连接'};
  const okx=okxGoal();
  if (okx) queueOkxStatus(okx.id);
  const serverLabel=serverStatusView();
  return `<div class="app-shell">${topbar('设置')}
  <main class="content settings-content">
    ${backButton('settings-back','返回')}
    <h1>设置</h1>
    <section class="settings-section" aria-label="昵称">
      <div class="section-heading"><h2>昵称</h2><span>Along 怎么称呼你</span></div>
      <form id="nickname-form" class="settings-form" data-scope="${esc(scope)}">
        <input name="nickname" type="text" maxlength="${NICKNAME_MAX}" aria-label="昵称" placeholder="你的昵称" value="${esc(draft)}">
        <button class="button" ${connectionBusy?'disabled':''}>保存</button>
      </form>
      <p class="settings-note">${userId?`当前身份 ${esc(userId)} · 改昵称不会改变身份或配对关系。`:'还没有配对 Along。昵称先保存在本机，配对后归到该身份下。'}</p>
    </section>
    <section class="settings-section" aria-label="数据源">
      <div class="section-heading"><h2>数据源</h2><span>授权与连接状态</span></div>
      ${sourceCard('♥','Apple Health',health,healthButton)}
      ${okx?sourceCard('O','OKX',okxSourceStatus(okx),{id:'event-okx-connect',label:okxStates.get(okx.id)?.state==='connected'?'管理连接':'连接'}):''}
    </section>
    <section class="settings-section" aria-label="Along 服务">
      <div class="section-heading"><h2>Along 服务</h2><span>配对与连接</span></div>
      <div class="connection-card"><div class="connection-symbol" aria-hidden="true">⌘</div><div class="connection-copy"><div class="connection-name"><strong>Along 服务</strong><span class="source-tag ${esc(serverLabel.kind)}">${esc(serverLabel.label)}</span></div><p>${esc(serverLabel.detail)}</p></div>${agentConfig.token?`<button class="agent-action connection-agent-action" data-action="settings-retry-connection" ${connectionBusy?'disabled':''}>重试连接</button>`:''}</div>
      ${agentConfig.token?`<details class="agent-setup" data-agent-connection open><summary>重新配对</summary>${pairForm()}</details>`
        :`<details class="agent-setup" data-agent-connection open><summary>连接 Along</summary>${pairForm()}</details>`}
    </section>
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
async function syncEventNotifications(value,binding) {
  if (binding!==eventWorkspaceBinding) return;
  const projection=JSON.stringify(value);
  if (projection===lastNotificationProjection && Date.now()-lastNotificationCheck<30_000) return;
  const generation=notificationGeneration;
  const response=await window.AlongAgentBridge.notification('eventTaskSync',value);
  if (binding!==eventWorkspaceBinding) return;
  lastNotificationProjection=projection;lastNotificationCheck=Date.now();
  if (response?.route&&generation===notificationGeneration) await openEventNotification(response.route,true);
}
async function openEventNotification(route,synced=false) {
  if (!eventWorkspace||route?.userId!==eventWorkspace.view().userId) return;
  const recommendationMessage=eventWorkspace.view().messages.find(m=>m.goalId===route.goalId&&m.notificationEventId===route.eventId);
  if (['recommendation_ready','task_result'].includes(route.kind)&&!recommendationMessage) {
    pendingRecommendationOpen={route,binding:eventWorkspaceBinding};
    if (!synced) void eventWorkspace.sync();
    return;
  }
  const goal=eventWorkspace.view().goals[route.goalId];
  if (!goal) return;
  if (!synced&&route.taskId&&!goal.tasks.some(t=>t.id===route.taskId)) {
    void eventWorkspace.sync();return;
  }
  const linkedTaskId=route.taskId??recommendationMessage?.taskId;
  // 通知指向的任务可能在按需翻页取回的那部分里：快照与分页缓存都算数。
  const task=eventWorkspace.taskById(goal.id,linkedTaskId);
  const recommendation=Boolean(recommendationMessage?.recommendation);
  // A result can never cross a task boundary merely because the goal matches.
  const matchesResult=!recommendation||recommendationMessage.taskId===task?.id;
  if (recommendation&&!matchesResult||recommendationMessage?.taskId&&route.taskId&&recommendationMessage.taskId!==route.taskId) return;
  if (pendingRecommendationOpen?.route.eventId===route.eventId) pendingRecommendationOpen=null;
  localSelection=null;waitingForSavedGoal=false;
  eventWorkspace.select(goal.id);
  focusedEventRecommendation=recommendation&&matchesResult?recommendationMessage.eventId:null;
  selectedEventTaskId=task?.id??null;
  eventTaskDetailOrigin='home';
  screen=task&&goal.status==='active'?'task':'home';render();
  if (task) {
    const target=document.getElementById(recommendation&&matchesResult?'event-message-'+route.eventId:'event-task-'+task.id);
    target?.focus?.({preventScroll:true});target?.scrollIntoView?.({block:'center'});
  }
  await window.AlongAgentBridge.notification('eventTaskOpened',{eventId:route.eventId,userId:route.userId,
    goalId:goal.id,taskId:task?.id??null});
}
function localGoalEntries() {
  const keys=new Set(['health','finance',...Object.keys(goalCustom).filter(isCustomGoalKey),...Object.keys(goalLayouts).filter(isCustomGoalKey)]);
  const entries=[];
  for (const key of keys) {
    const saved=goalCustom[key];
    const title=[saved?.title,goalLayouts[key]?.title,saved?.task].find(text=>typeof text==='string'&&text.trim());
    if (title) entries.push({key,title});
  }
  return entries;
}
function localTasks(key) {
  if (goalLayouts[key]) return goalLayouts[key].tasks;
  const old=goalCustom[key];
  // Some early task accepts saved only the task and its reason, without a named goal.
  if (typeof old?.task==='string'&&old.task.trim()&&
      (isCustomGoalKey(key)||typeof old.title!=='string'||!old.title.trim())) {
    return [{id:'primary',title:old.task,detail:old.reason||''}];
  }
  if (key==='health'||key==='finance') {
    const {primary,secondary}=demoModel(key);
    return [{...primary,id:'primary'},...secondary.map((task,index)=>({...task,id:`follow-up-${index}`}))];
  }
  return [];
}
function localRecordPage(choice,title,picker,connection) {
  const {key,taskId,reminderTitle,reminderAt,dailyTopic}=choice;
  const allowedTopic=!dailyTopic||state.source==='healthkit'&&nativeHealthStatus==='available'&&state.snapshot?.selectedTypes?.includes(dailyTopic)&&(!Array.isArray(goalCustom[key]?.healthTypes)||goalCustom[key].healthTypes.includes(dailyTopic));
  const reminderBody=allowedTopic?choice.reminderBody:null;
  const tasks=localTasks(key);
  const task=taskId?tasks.find(item=>item.id===taskId):null;
  const receipt=reminderTitle?`<p>${esc(reminderTitle)}${reminderAt&&Number.isFinite(Date.parse(reminderAt))?` · ${esc(formatDate(reminderAt))}`:''}</p>${reminderBody?`<p>${esc(reminderBody)}</p>`:''}`:'';
  const card=task?`${backButton('local-task-back','返回本机目标')}<section class="goal-card"><p class="goal-note">${esc(title)}</p><h1>${esc(task.title)}</h1><p>${esc(task.detail)}</p>${receipt}${task.scheduledFor||task.when?`<p class="goal-note">${esc(task.scheduledFor?formatDate(task.scheduledFor):task.when)}</p>`:''}</section>`
    :`${backButton('local-exit','返回 Along 目标')}<section class="goal-card"><h1>${esc(title)}</h1>${goalLayouts[key]?.summary?`<p class="goal-note">${esc(goalLayouts[key].summary)}</p>`:''}
      ${receipt||(taskId?'<p>原提醒关联的任务已调整</p>':'')}</section>
      ${Array.isArray(conversations[key])&&conversations[key].length?`<details class="agent-setup"><summary>本机对话记录</summary>${conversations[key].filter(item=>typeof item?.text==='string').map(item=>`<p class="agent-message ${item.role==='user'?'user':'assistant'}">${esc(item.text)}</p>`).join('')}</details>`:''}
      <section class="task-section"><div class="section-heading"><h2>本机任务</h2></div><div class="task-list">${tasks.map(t=>`<button class="generated-task generated-task-button" data-action="local-task" data-task-id="${esc(t.id)}"><strong>${esc(t.title)}</strong><p>${esc(t.detail)}</p></button>`).join('')||'<p class="agent-empty">这个目标没有已保存的任务。</p>'}</div></section>`;
  return `<div class="app-shell">${topbar()}<main class="content">${picker}${connection}${card}</main></div>`;
}
function taskReminderLine(task) {
  const plan=task.reminderPlan;
  const executionOnly=task.trigger?.actor==='agent'&&task.trigger.notifyBefore===false;
  const next=task.scheduledAt?esc(eventTaskStamp(task.scheduledAt,plan?.timezone)):'';
  if (!plan) return next?`<p>${next}</p>`:'';
  if (task.status!=='open') return '';
  if (plan.state==='needs_time') return `<p>${executionOnly?'执行时间待补':'提醒时间待补'} · ${esc(plan.question)}</p>`;
  if (plan.state==='off') return plan.reason==='opt_out'?'<p>已关闭提醒</p>':'';
  const frequency=plan.repeat==='weekly'?'每周'+'一二三四五六日'[plan.weekday-1]:plan.repeat==='daily'?'每天':'一次';
  const future=Date.parse(task.scheduledAt)>Date.now();
  const clock=esc(new Date(plan.wallTime??task.scheduledAt).toLocaleTimeString('zh-CN',{
    hour:'2-digit',minute:'2-digit',hourCycle:'h23',...(plan.timezone?{timeZone:plan.timezone,timeZoneName:'short'}:{})}));
  const timing=future?`下次 ${next} · ${frequency}`:plan.repeat==='once'?`计划于 ${next}`:`${frequency} ${clock}`;
  if (executionOnly) return `<p>执行安排 · ${timing}</p><p>结果保存在任务详情</p>`;
  return `<p>${plan.source==='agent'?'Agent 安排':'你指定的提醒'} · ${timing}</p><p>${esc(plan.explanation)}</p>`;
}
function eventTaskStamp(value,timezone) {
  const zone=timezone?{timeZone:timezone}:{};
  const year=new Intl.DateTimeFormat('en-US',{year:'numeric',...zone});
  const date=new Date(value);
  const stamp=formatStamp(value,{...(year.format(date)!==year.format(new Date())?{year:'numeric'}:{}),
    month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',...zone});
  const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone;
  return timezone&&timezone!==localZone?`${stamp}（${timezone==='Asia/Shanghai'?'北京时间':timezone}）`:stamp;
}
function eventTaskTime(task) {
  if(task.status==='done'&&task.execution?.records?.[0]?.executedAt)return eventTaskStamp(task.execution.records[0].executedAt,task.reminderPlan?.timezone);
  if(task.trigger&&task.trigger.kind!=='time')return task.trigger.label;
  if (!task.scheduledAt) return '待安排';
  const plan=task.reminderPlan;
  if (plan?.state==='scheduled'&&['daily','weekly'].includes(plan.repeat)&&Date.parse(task.scheduledAt)<=Date.now()) {
    const day=plan.repeat==='daily'?'每天':'每周'+'一二三四五六日'[plan.weekday-1];
    return day+' '+new Date(plan.wallTime??task.scheduledAt).toLocaleTimeString('zh-CN',{
      hour:'2-digit',minute:'2-digit',hourCycle:'h23',...(plan.timezone?{timeZone:plan.timezone,timeZoneName:'short'}:{})});
  }
  return eventTaskStamp(task.scheduledAt,task.reminderPlan?.timezone);
}
function isEventTimedTask(task) {
  return task.status==='open'&&(!task.trigger||task.trigger.kind==='time')&&Boolean(task.scheduledAt)&&task.reminderPlan?.state==='scheduled';
}
function eventTaskCard(task,pending=new Set()) {
  // 完成键只出现在 open 任务上；已入队待发的完成反馈期间不再重复提供（服务端按事件号幂等）。
  const complete=task.status==='open'&&!pending.has(task.id)
    ?`<button class="task-detail-link" data-action="event-task-complete" data-task-id="${esc(task.id)}">完成</button>`:'';
  return `<article class="task-row event-task-card" id="event-task-${esc(task.id)}"><div><strong>${esc(task.content)}</strong><p>执行时间 · ${esc(eventTaskTime(task))}</p><div class="event-task-footer">${isEventTimedTask(task)?'<span class="task-schedule-tag">定时任务</span>':''}</div></div><div class="event-task-meta"><span class="task-row-status">${task.status==='done'?'已完成':'待完成'}</span><div class="event-task-links">${complete}<button class="task-detail-link" data-action="event-task-detail" data-task-id="${esc(task.id)}">查看详情<span class="task-detail-chevron" aria-hidden="true">›</span></button></div></div></article>`;
}
// 历史任务入口复用同一份目标快照里的任务，只列 status==='done'；快照之外更早的任务按需翻页取回。
function eventTaskHistory(goal,pending) {
  const done=eventWorkspace?eventWorkspace.historyTasks():goal.tasks.filter(task=>task.status==='done');
  const more=eventWorkspace?!eventWorkspace.historyExhausted():false;
  return `${backButton('event-task-history-back','返回动态任务')}<section class="task-section"><div class="section-heading"><h2>历史任务</h2></div><div class="task-list">${done.map(task=>eventTaskCard(task,pending)).join('')||'<p class="agent-empty">还没有已完成的任务。</p>'}</div>${more?'<div class="history-more"><button class="minor-action" data-action="event-task-history-more">加载更早的任务</button></div>':''}</section>`;
}
// 历史任务翻页：目标快照只带最近 200 条任务，一直翻到找到快照之外的任务或翻到尽头。
async function loadMoreHistory() {
  if (!eventWorkspace) return;
  const workspace=eventWorkspace;
  try {
    for (let page=0;page<10;page++) {
      const result=await workspace.loadHistoryPage();
      if (result.added>0||result.exhausted) break;
    }
  } catch(error) {
    if (eventWorkspace===workspace) notice(error?.message||'历史任务加载失败');
  }
}
// 完成确认层：取消不发任何请求，卡片状态原样保留（服务端只认确认后发出的 task.completed）。
// 周期任务完成的是「本次」：服务端续排并保持 open，文案必须与实际行为一致。
function openEventTaskCompleteConfirm(taskId) {
  if (!eventWorkspace||!taskId) return;
  const view=eventWorkspace.view();
  const task=view.goals[view.activeGoalId]?.tasks.find(item=>item.id===taskId&&item.status==='open');
  if (!task) return;
  const copy=recurringPlan(task)
    ?'确认后完成本次安排，任务会继续按原计划续排，仍在动态任务里。'
    :'确认后任务会移入历史任务。';
  show(`<div class="sheet-head"><h2>确认完成</h2><button class="icon-button" data-action="close" aria-label="关闭">×</button></div><p class="sheet-copy">确认「${esc(task.content)}」已完成？${copy}</p><div class="sheet-actions"><button class="button sheet-main-button" data-action="event-task-complete-confirm" data-task-id="${esc(task.id)}">确认完成</button><button class="button secondary" data-action="event-task-complete-cancel">取消</button></div>`);
}
async function completeEventTask(taskId) {
  if (!eventWorkspace||!taskId) return;
  const workspace=eventWorkspace;
  try {
    await workspace.completeTask(taskId);
    if (eventWorkspace!==workspace) return;
    // 与既有发送路径同型：先投递队列，再拉一次同步，状态以服务端快照为准。
    await workspace.sync();
  } catch(error) {
    if (eventWorkspace===workspace) notice(error?.message||'完成反馈未提交，请稍后重试');
  }
}
function eventTaskDetail(goal,messages) {
  // 分页加载出来的历史任务不在目标快照里：先看快照，再看按需翻页取回的那部分。
  const task=eventWorkspace?eventWorkspace.taskById(goal.id,selectedEventTaskId):goal.tasks.find(t=>t.id===selectedEventTaskId&&t.status!=='cancelled');
  if (!task) return `${backButton('event-task-back',eventTaskDetailOrigin==='history'?'返回历史任务':'返回动态任务')}<section class="goal-card"><h1>任务已更新</h1><p>请返回查看最新安排。</p></section>`;
  const candidates=messages.filter(m=>m.goalId===goal.id&&m.taskId===task.id&&(m.recommendation||taskResultBodyRelevant(m,goal,task)));
  const result=candidates.find(m=>m.eventId===focusedEventRecommendation)??candidates.at(-1);
  const execution=task.execution;
  const history=execution?.records??[];
  return `${backButton('event-task-back',eventTaskDetailOrigin==='history'?'返回历史任务':'返回动态任务')}<section class="goal-card" tabindex="-1" id="event-task-${esc(task.id)}"><p class="goal-note">${esc(goal.title)}</p><h1>${esc(task.content)}</h1><p>执行时间 · ${esc(eventTaskTime(task))}</p>${isEventTimedTask(task)?'<span class="task-schedule-tag">定时任务</span>':''}${taskReminderLine(task)}</section>${result?`<section class="task-section" id="event-message-${esc(result.notificationEventId??result.eventId)}">${result.recommendation?recommendationCard(result.recommendation,{eventId:result.eventId}):taskResultCard(result)}</section>`:''}<section class="task-section"><div class="section-heading"><h2>已记录 ${execution?.count??0} 次执行</h2></div>${history.length?`<ol class="task-execution-list">${history.map(record=>`<li><strong>${esc(record.summary??(record.kind==='research'?'已整理推荐方案':record.kind==='calculation'?'已完成计算':'已确认完成'))}</strong><p>${esc(eventTaskStamp(record.executedAt,task.reminderPlan?.timezone))}</p></li>`).join('')}</ol>`:'<p class="goal-note">暂无可核实的执行记录</p>'}</section>`;
}
function recommendationValidity(view) {
  const now=Date.now();
  return view.messages.filter(m=>m.goalId===view.activeGoalId&&m.recommendation).map(m=>
    `${m.eventId}:${Date.parse(m.recommendation.validUntil)<=now}:${m.recommendation.sources.map(s=>Date.parse(s.expiresAt)<=now).join(',')}`).join('|');
}
function refreshRecommendationValidity() {
  if (eventWorkspace&&recommendationValidity(eventWorkspace.view())!==renderedRecommendationValidity) renderEventUpdate();
}
function eventGoalSummary(goal,openTasks) {
  if (goal.summary) return goal.summary;
  const briefTasks=openTasks.map(task=>task.content.trim()).filter(text=>text.length<=36&&!/[\r\n]/.test(text));
  const examples=[...new Set(briefTasks)].slice(0,2).map(text=>`「${text}」`);
  return examples.length?`目前从${examples.join('和')}着手。`:'';
}
function eventWorkspacePage() {
  const view=eventWorkspace.view();
  renderedRecommendationValidity=recommendationValidity(view);
  const goals=Object.values(view.goals).filter(goal=>goal.status==='active');
  const goal=view.goals[view.activeGoalId];
  const chat=screen==='agent'||Boolean(goal&&goal.status!=='active');
  const localChoices=localGoalEntries();
  const selectedLocal=localChoices.find(item=>item.key===localSelection?.key);
  if (!selectedLocal) localSelection=null;
  const options=goals.map(item=>`<option value="${esc(item.id)}" ${!localSelection&&item.id===view.activeGoalId?'selected':''}>${esc(item.title)}</option>`).join('');
  const scopedMessages=view.scopedMessages;
  const messages=view.visibleMessages;
  const connection=connectionSetup(view.error||agentConnection.error);
  const pendingCompletions=eventWorkspace.pendingTaskCompletions();
  // 服务端已受理的完成事实：这一项已经不是「待完成」，不再留在当前列表里
  // （服务端补发快照后它在快照里就是 done，两处口径一致）。
  const acceptedCompletions=eventWorkspace.acceptedTaskCompletions();
  const openTasks=goal?.tasks.filter(task=>task.status==='open'&&!acceptedCompletions.has(task.id))??[];
  const goalSummary=goal?eventGoalSummary(goal,openTasks):'';
  const goalPicker=`<div class="goal-switch"><label for="event-goal-select">当前目标</label><div class="goal-switch-actions"><div class="select-wrap"><select id="event-goal-select" aria-label="切换目标"><option value="" ${!localSelection&&!view.activeGoalId?'selected':''}>新目标</option>${options}${localChoices.length?`<optgroup label="本机已存目标">${localChoices.map(l=>`<option value="local:${esc(l.key)}" ${localSelection?.key===l.key?'selected':''}>${esc(l.title)}</option>`).join('')}</optgroup>`:''}</select></div><button class="goal-add-button" data-action="new-goal">新建</button></div></div>`;
  if (selectedLocal) return localRecordPage(localSelection,selectedLocal.title,goalPicker,connection);
  // 时间分割线按整条可见消息列表算：首条有时间的消息前一条，之后看间隔和跨日。
  const timeline=chatTimeline(messages);
  const history=messages.map((message,index)=>`${timeline[index]?`<time class="agent-time-divider" datetime="${esc(new Date(timeline[index].at).toISOString())}">${esc(timeline[index].label)}</time>`:''}<div ${message.notificationEventId?`id="event-message-${esc(message.notificationEventId)}"`: ''} class="agent-message ${message.role==='user'?'user':'assistant'}" data-event-id="${esc(message.eventId)}"><p>${esc(message.text)}</p>${message.status==='pending'?'<p class="agent-disclaimer">待同步</p>':message.status==='rejected'||message.status==='failed'?'<p class="agent-disclaimer">发送未完成，请通过聊天重新说明。</p>':''}</div>`).join('');
  // 等待态由缓存派生（见 event-workspace.mjs 的 awaitingReply），同步与重渲染不会把它冲掉。
  // 等待行只显示三个动态点：状态文字留在 DOM 里但退出视觉布局，读屏仍能播报「Agent 正在回复…」。
  const waiting=view.awaiting?`<div class="agent-message assistant pending" role="status"><div class="agent-thinking"><span aria-hidden="true"><i></i><i></i><i></i></span><p class="agent-thinking-status">Agent 正在回复…</p></div></div>`:'';
  const content=chat?`${backButton('agent-back','返回目标')}<div class="agent-title"><h1>${esc(goal?.title||'说说你想做什么')}</h1></div>${connection}<div class="agent-messages" role="log" aria-live="polite">${history}${waiting||(history?'':'<p class="agent-empty">说说你的想法，Along 会和你一起理清下一步。</p>')}</div>`
    :goal&&screen==='task'?eventTaskDetail(goal,scopedMessages)
    :goal&&screen==='history'?eventTaskHistory(goal,pendingCompletions)
    :goal?`${connection}<section class="goal-card"><h1>${esc(goal.title)}</h1>${goalSummary?`<p class="event-goal-summary">${esc(goalSummary)}</p>`:''}${goal.metric?`<p class="goal-note">${esc(goal.metric.target)} ${esc(goal.metric.unit)} · ${esc(goal.metric.period)}</p>`:''}<div class="card-actions"><button class="agent-action" data-action="event-chat">聊聊这个目标</button></div></section><section class="task-section"><div class="section-heading"><h2>动态任务</h2><button class="section-link" data-action="event-task-history">历史任务</button></div><div class="task-list">${openTasks.map(task=>eventTaskCard(task,pendingCompletions)).join('')||'<p class="agent-empty">通过聊天安排下一步。</p>'}</div></section>${eventDataSources(goal)}`:connection;
  return `<div class="app-shell ${chat?'agent-shell':''}">${topbar()}<main class="content ${chat?'agent-page':goal&&screen==='task'?'event-task-detail':''}"><div class="${chat?'agent-scroll':''}">${goalPicker}${content}</div>${chat?`<div class="agent-composer-dock"><form id="agent-form" class="agent-composer"><textarea name="message" rows="1" placeholder="说说你的想法" maxlength="800" data-draft-scope="${esc(view.draftScope)}" required>${esc(eventWorkspace.draft())}</textarea><button class="agent-send" aria-label="发送" ${agentBusy?'disabled':''}>↑</button></form><p class="agent-disclaimer">Along · 一起，慢慢向前</p></div>`:''}</main></div>`;}
function renderEventUpdate() {
  if (!eventWorkspace) return;
  if (waitingForSavedGoal&&eventWorkspace.view().activeGoalId) {
    if (!localSelection||localSelection.initial) {localSelection=null;screen='home';}
    waitingForSavedGoal=false;
  }
  // Preserve live input only within the same draft scope. A sync can archive the goal and
  // move the composer to a fresh conversation; that scope must use its own persisted draft.
  const input=app.querySelector('#agent-form textarea');
  const sameScope=input?.dataset.draftScope===eventWorkspace.view().draftScope;
  const draft=input?.value,selection=input?.selectionStart;
  const focused=document.activeElement===input;
  const scroller=app.querySelector('.agent-scroll');
  const scrollTop=scroller?.scrollTop??0;
  const follow=scroller&&(scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<80);
  // 读者在看历史时，重渲染可能在他上方插入内容（历史回放补时间就会加分割线）。
  // 先记下他正在看的那条气泡，重渲染后按它复位，而不是按同一个 scrollTop。
  const anchor=follow?null:captureChatAnchor(scroller);
  const reading=captureResultReading(app,{activeElement:document.activeElement,scrollY:nativePage?app.scrollTop:window.scrollY});
  render();
  restoreResultReading(app,reading,{scrollTo:options=>pageScroller.scrollTo(options)});
  const next=app.querySelector('#agent-form textarea');
  if (sameScope&&next&&typeof draft==='string') {next.value=draft;if (focused) {next.focus();next.setSelectionRange?.(selection,selection);}}
  const nextScroller=app.querySelector('.agent-scroll');
  if (nextScroller) {
    const top=follow?lastMessageScrollTop(nextScroller):(anchoredScrollTop(nextScroller,anchor)??scrollTop);
    nextScroller.scrollTo({top,behavior:'instant'});
  }
  const pending=pendingRecommendationOpen;
  if (pending?.binding===eventWorkspaceBinding&&eventWorkspace.view().messages.some(m=>m.goalId===pending.route.goalId&&m.notificationEventId===pending.route.eventId)) {
    pendingRecommendationOpen=null;void openEventNotification(pending.route,true);
  }
}
function render() {
  // Event sync redraws the workspace. Keep unsent connection fields only in the
  // currently open panel so a sync cannot close it while someone is pairing.
  const panel=connectionBusy?null:app.querySelector('[data-agent-connection][open]');
  const fields=panel?.querySelectorAll('input');
  const focused=document.activeElement;
  // 昵称输入框：后台同步会重画整页，正在输入的昵称不能被抹掉，
  // 也不能因此把焦点从输入框里拽走。
  const nicknameInput=app.querySelector('#nickname-form [name="nickname"]');
  const nicknameFocused=nicknameInput===focused;
  app.innerHTML = screen === 'settings' ? settingsPage() : eventWorkspace ? eventWorkspacePage() : screen === 'agent' ? connectionPage() : home();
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
}
window.__alongNavigateBack = () => {
  const button=app.querySelector('.back-button[data-action]');
  if (!button) return false;
  button.click();
  return true;
};

function connectInfo() {
  show(`<div class="sheet-head"><h2>连接 Apple Health</h2><button class="icon-button" data-action="close" aria-label="关闭">×</button></div><p class="sheet-copy">只有 iPhone App 可以读取 Apple Health。你可逐项选择、预览摘要，再决定是否导入本机 Along。</p><div class="permission-list"><span>步数</span><span>健身</span><span>体重</span><span>睡眠</span></div><button class="button sheet-main-button" data-action="health-demo">先体验演示数据</button><p class="sheet-footnote">演示数据不会显示为真实连接。</p>`);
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
  // 旧评估缓存可能包含当时的真实摘要。
  for (const key of new Set(['health',...Object.keys(goalCustom).filter(isCustomGoalKey)])) {
    const suffix=key==='health'?'':`:${key}`;
    if (readStored(TICKET_KEY+suffix,null)?.source==='healthkit') localStorage.removeItem(TICKET_KEY+suffix);
    localStorage.removeItem(PLANNING_STATE_KEY+suffix);
    if (real) void Promise.resolve(window.AlongAgentBridge?.notification?.('clearLocalHealthReminders',{goalKey:key})).catch(()=>{});
  }
  nativeHealthStatus=window.AlongHealthBridge?.refresh?'unlinked':'available';
  saveHealth({...state,source:null,snapshot:null});
  notice(real ? (stopped ? '已清除本机健康摘要，并停止读取 Apple Health' : '已清除本机健康摘要；请到系统设置里撤销 Apple Health 权限') : '已退出健康演示数据');
}

function beginNewGoal() {
  if (eventWorkspace) {
    localSelection=null;focusedEventRecommendation=null;waitingForSavedGoal=false;eventWorkspace.select(null);
  }
  screen='agent';
  render();
}

app.addEventListener('change', event => {
  if (eventWorkspace&&event.target.id==='event-goal-select') {
    const value=event.target.value;
    waitingForSavedGoal=false;
    if (value.startsWith('local:')) {
      const key=value.slice(6);
      if (localGoalEntries().some(l=>l.key===key)) {localSelection={key};screen='home';render();}
    } else {
      localSelection=null;selectedEventTaskId=null;focusedEventRecommendation=null;eventTaskDetailOrigin='home';eventWorkspace.select(value||null);screen=value?'home':'agent';render();
    }
    return;
  }
  if (event.target.id !== 'goal-select') return;
  const value=event.target.value;
  localSelection=value.startsWith('local:')?{key:value.slice(6)}:null;
  if (!localSelection) activeGoal=value==='finance'?'finance':'health';
  localStorage.setItem(ACTIVE_GOAL_KEY,localSelection?.key||activeGoal);
  render();
});
app.addEventListener('input', event => {
  if (event.target.matches?.('#nickname-form [name="nickname"]')) {
    nicknameDraft=event.target.value;
    nicknameDraftScope=currentProfileScope();
    return;
  }
  if (!event.target.matches('#agent-form textarea')) return;
  if (eventWorkspace) {waitingForSavedGoal=false;eventWorkspace.setDraft(event.target.value);}
  event.target.style.height='auto';
  event.target.style.height=`${Math.min(event.target.scrollHeight,120)}px`;
});
app.addEventListener('click', event => {
  const actionTarget=event.target.closest('[data-action]');
  const action = actionTarget?.dataset.action;
  if (!action) return;
  // 设置页在两种链路下都能进，所以它的动作放在事件工作区分支之前。
  // 已经在设置页时不改返回目标：否则返回键会把用户留在设置页里。
  if (action==='open-settings') {
    if (screen!=='settings') settingsFrom=screen;
    screen='settings';
    // 重开设置页要回读一次原生状态：Host 可能已经收过摘要，原生也可能已排队撤回，
    // 页面不能拿上一次缓存的「等待同步」继续骗用户。
    const okx=okxGoal();
    if (okx) {okxStale.add(okx.id);queueOkxStatus(okx.id);}
    render();
    return;
  }
  if (action==='settings-back') {screen=settingsFrom||'home';render();return;}
  if (action==='settings-retry-connection') {void refreshAgentConnection().then(()=>render());return;}
  if (action==='settings-retry-health') {void refreshFromNative(true).then(()=>render());return;}
  if (action==='new-goal') {beginNewGoal();return;}
  if (action==='local-exit') {
    localSelection=null;waitingForSavedGoal=false;
    if (eventWorkspace&&!eventWorkspace.view().activeGoalId) eventWorkspace.select(null);
    screen=eventWorkspace&&!eventWorkspace.view().activeGoalId?'agent':'home';render();return;
  }
  if (action==='local-task-back'&&localSelection) {localSelection={key:localSelection.key};render();return;}
  if (action==='local-task'&&localSelection&&localTasks(localSelection.key).some(t=>t.id===actionTarget.dataset.taskId)) {
    localSelection={key:localSelection.key,taskId:actionTarget.dataset.taskId};render();return;
  }
  if (eventWorkspace) {
    if (action==='event-task-detail') {
      // 分页加载出来的历史卡片同样能打开详情：任务在快照里或按需翻页取回的都算数。
      const view=eventWorkspace.view();
      const task=eventWorkspace.taskById(view.activeGoalId,actionTarget.dataset.taskId);
      if (task&&task.status!=='cancelled') {
        selectedEventTaskId=task.id;focusedEventRecommendation=null;
        eventTaskDetailOrigin=screen==='history'?'history':'home';
        screen='task';render();
      }
    } else if (action==='event-task-history') {screen='history';render();void loadMoreHistory();}
    else if (action==='event-task-history-more') {void loadMoreHistory();}
    else if (action==='event-task-history-back') {screen='home';eventTaskDetailOrigin='home';render();}
    else if (action==='event-task-complete') {openEventTaskCompleteConfirm(actionTarget.dataset.taskId);}
    else if (action==='event-task-back') {
      selectedEventTaskId=null;focusedEventRecommendation=null;
      screen=eventTaskDetailOrigin==='history'?'history':'home';eventTaskDetailOrigin='home';render();
    }
    else if (action==='event-chat') {selectedEventTaskId=null;focusedEventRecommendation=null;eventTaskDetailOrigin='home';screen='agent';render();}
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
      selectedEventTaskId=null;focusedEventRecommendation=null;eventTaskDetailOrigin='home';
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
    // 昵称只是显示名：写它不动 UID，也不动配对关系与凭据。
    // 作用域取表单自己的：表单是哪一对身份渲染的，就写回哪一对。
    saveProfile(clean,event.target.dataset?.scope||currentProfileScope());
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
      if (result.eventProtocol!==1) {
        const status=await agentCall(config,'/connection/status',{});
        if (status?.along!==true||status.eventProtocol!==1) throw Error(INCOMPATIBLE_HOST);
      }
      const saved=await saveNativeConnection(config);
      activateAgentConfig({...config,...saved},{rebind:true});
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
  waitingForSavedGoal=false;
  void enableAgentNotifications().then(()=>{
    if (eventWorkspace===workspace) {lastNotificationProjection='';return workspace.sync();}
  });
  agentBusy=true;
  agentBusyOwner=workspace;
  try {
    await workspace.submit(message);
    if (eventWorkspace!==workspace) return;
    formElement.reset();
    const input=app.querySelector('#agent-form textarea');
    if (input) input.value='';
    void workspace.sync();
  } catch(error) {if (eventWorkspace===workspace) notice(error.message||'消息尚未保存，请保留原文后重试');}
  finally {if (eventWorkspace===workspace&&agentBusyOwner===workspace) {agentBusy=false;agentBusyOwner=null;renderEventUpdate();}}
});
function localHealthViewState() {
  if (state.source!=='healthkit'||!Array.isArray(goalCustom.health?.healthTypes)) return state;
  if (!goalCustom.health.healthTypes.length) return {...state,source:null,snapshot:null};
  return {...state,snapshot:{...state.snapshot,selectedTypes:state.snapshot.selectedTypes?.filter(type=>goalCustom.health.healthTypes.includes(type))||[]}};
}
window.addEventListener('along-health-update',event=>{
  if (document.visibilityState==='hidden') return;
  let next;
  try {next=setSnapshot(state,event.detail,'healthkit');} catch {return;}
  nativeHealthStatus='available';
  saveHealth(next);
});
function openSavedLocalNotification(detail) {
  const goalKey=detail.goalKey;
  const planTask=detail.dailyTopic&&typeof detail.planTaskId==='string'&&localTasks(goalKey).some(t=>t.id===detail.planTaskId)?detail.planTaskId:null;
  localSelection={key:goalKey,taskId:detail.kind==='task'?(planTask??(typeof detail.taskId==='string'?detail.taskId:null)):null,
    dailyTopic:['sleep','workout'].includes(detail.dailyTopic)?detail.dailyTopic:null,reminderAt:detail.reminderAt,
    reminderTitle:typeof detail.reminderTitle==='string'?detail.reminderTitle:null,reminderBody:typeof detail.reminderBody==='string'?detail.reminderBody:null};
  waitingForSavedGoal=false;
  screen='home';
  render();
}

let notificationGeneration=0;
function receiveAlongNotification(detail) {
  notificationGeneration++;
  if (!detail || typeof detail!=='object') return;
  if (detail.userId || detail.eventId) {
    if (detail.userId && detail.eventId) {
      lastNotificationProjection='';
      void openEventNotification(detail).catch(()=>{});
    }
    return;
  }
  if (!['goal','task'].includes(detail.kind) ||
      (detail.goalKey!=='health'&&detail.goalKey!=='finance'&&!isCustomGoalKey(detail.goalKey))) return;
  if (localGoalEntries().some(item=>item.key===detail.goalKey)) openSavedLocalNotification(detail);
  // An obsolete tap is consumed too, so the native queue cannot replay it on the next launch.
  if (typeof detail.legacyOpenId==='string') {
    void Promise.resolve(window.AlongAgentBridge?.notification?.('legacyNotificationOpened',{id:detail.legacyOpenId})).catch(()=>{});
  }
}
window.addEventListener('along-notification-open',event=>receiveAlongNotification(event.detail));
sheet.addEventListener('click', event => {
  const action = event.target.closest('[data-action]')?.dataset.action;
  if (action === 'close') sheet.close();
  if (action === 'event-task-complete-cancel') sheet.close();
  if (action === 'event-task-complete-confirm') {
    const taskId = event.target.closest('[data-action]')?.dataset.taskId;
    sheet.close();
    void completeEventTask(taskId);
  }
  if (action === 'health-demo') {
    saveHealth(setSnapshot(state, {steps:6842, weightKg:64.2, workoutMinutes:75, workoutCount:2, sleepMinutes:437}, 'demo'));
    sheet.close();
  }
});
if (localGoalEntries().some(item=>item.key===storedActiveGoal)) localSelection={key:storedActiveGoal,initial:true};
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
    const saved=await loadNativeConnection();
    // 系统信任形态下没有叶指纹（docs/iphone-ca-profile-design.md §2.2）；
    // 归属靠 bindingScopeId，凭证靠 token。
    if (saved?.baseURL&&saved?.token&&(saved.bindingScopeId||saved.fingerprint)&&
        !(nativePage&&isRetiredLocalConnection(saved))) {
      const previous=agentConfig;
      activateAgentConfig(saved);
      // A real endpoint change removes its event binding above. Unknown scopes and
      // users remain isolated even if the network is unavailable.
      if (sameBindingIdentity(previous,agentConfig)) await restoreLegacyEventConnection(agentConfig);
      render();
    } else if (agentConfig.token) {
      await saveNativeConnection(agentConfig);
    }
    // 旧版昵称（只有 UID、没有 Host 维度）在这里认领一次：用本机存下来的、已经
    // 核验过的身份，不用等 Host 应答——Host 暂时连不上时昵称也得看得见。
    const bound=eventConnection();
    if (bound?.userId) adoptProfile(bound.userId);
  } catch {
    // A transient Keychain failure leaves the WKWebView connection available.
  }
}
const connectionRestoration=restoreAlongConnection();
void connectionRestoration.then(async()=>{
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
if (window.AlongAgentBridge?.notification) {
  const generation=notificationGeneration;
  void Promise.resolve(window.AlongAgentBridge.notification('pendingLegacyNotification')).then(reply=>{
    if (reply?.route&&generation===notificationGeneration) receiveAlongNotification(reply.route);
  }).catch(()=>{});
}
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
function resumeNativeHealth() {
  lastNotificationCheck=0;
  if (eventWorkspace) {refreshRecommendationValidity();void eventWorkspace.sync();}
  void refreshFromNative();
}
window.addEventListener('pageshow',resumeNativeHealth);
window.addEventListener('focus', () => void refreshFromNative());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resumeNativeHealth(); });
setInterval(()=>{
  if (document.visibilityState!=='hidden'&&eventWorkspace) {refreshRecommendationValidity();void eventWorkspace.sync();}
},3000);
