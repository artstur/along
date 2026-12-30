import {createServer as createHttpsServer} from 'node:https';
import {createServer as createHttpServer} from 'node:http';
import {isIPv4} from 'node:net';
import {randomBytes, randomInt, createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {mkdirSync, readdirSync, readFileSync, existsSync, chmodSync, lstatSync, unlinkSync} from 'node:fs';
import {stateDir,loadUsers,savePairings,findPairing,consumeUserCode,failLimitFromEnv,newBoundId,CODE_TTL_MS,
  BINDING_TTL_MS,BINDING_RENEW_AHEAD_MS,readPairings,withPairingsLock} from './pairing.mjs';
import {readJsonBody} from './request-body.mjs';
import {HostError, upstream, statusForError} from './host-error.mjs';
import {createApnsProvider} from './apns.mjs';
import {taskNotifications} from './task-notifications.mjs';
import {createSourceJournal,createHostSourceEventBridge} from './source-event-bridge.mjs';
import {createDeviceSourceGateway} from './device-source-gateway.mjs';
import {createDeviceSourceRoute,deviceAwareSourceConnection} from './device-source-routes.mjs';
import {reconcileOkxSources} from './source-access.mjs';
import {createBridge, readBridgeToken} from './along-bridge.mjs';
import {loadCloudTlsMaterial} from './tls-material.mjs';

const dir = stateDir();
mkdirSync(dir, {recursive:true, mode:0o700});
// 顶层目录权限自愈（G-18），与三个子目录的既有自愈同款：部署者漏跑 Runbook 的 chmod 700 时启动即收紧。
chmodSync(dir,0o700);
const proxySocket=process.env.ALONG_AGENT_PROXY_SOCKET;
const tlsMode=process.env.ALONG_TLS_MODE??'local';
if (!['ca','local'].includes(tlsMode)) throw Error('ALONG_TLS_MODE 必须是 ca 或 local');
const multiUser=loadUsers(dir)!==null;
if ((tlsMode==='ca'||proxySocket)&&!multiUser) throw Error('云端 Along Host 需要状态目录中的 users.json');
if (proxySocket&&!isAbsolute(proxySocket)) throw Error('代理入口需要绝对 Unix socket 路径');
const createServer=proxySocket?createHttpServer:createHttpsServer;
// OKX 密钥库启动守卫（G-9）：云端多用户形态不允许携带 Mac 时代的可解密 OKX vault——vault 文件名
// 是 64 位十六进制摘要。仅有 master.key 时无旧凭证文件。
if (multiUser) {
  let vaultFiles=[];
  try { vaultFiles=readdirSync(join(dir,'okx-connections')); }
  catch (error) { if (error.code!=='ENOENT') throw error; }
  if (vaultFiles.some(name=>/^[0-9a-f]{64}\.json$/.test(name))) {
    throw Error('云端多用户形态不允许携带 OKX 密钥库，请清空 /data/okx-connections/ 后重启 Along 服务');
  }
}
const sourceJournal=createSourceJournal({dir:join(dir,'source-events')});
const deviceSources=createDeviceSourceGateway({dir:join(dir,'device-sources'),journal:sourceJournal});
const sourceConnections=deviceAwareSourceConnection({gateway:deviceSources,binding:currentBinding});
const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
// 证书参数（docs/cloud-deploy-multi-user.md §4 M4）：ALONG_TLS_DAYS/ALONG_TLS_CN 只在生成时生效，
// 默认 30 天 + CN=Along Local Agent 保持本地行为；云端 compose 设 3650 天 + 域名 CN（§3.1）。
// 证书与状态卷同生命周期，重启不换：改参数换证书须删卷内 cert/key 后重启（§6.4 步骤 10）。
// 非正整数的 ALONG_TLS_DAYS 回落 30 天不抛错：到期时间会打进启动横幅，冒烟时一眼可见。
const tlsDays=(()=>{const value=Number(process.env.ALONG_TLS_DAYS);return Number.isInteger(value)&&value>=1?value:30;})();
const tlsCN=process.env.ALONG_TLS_CN||'Along Local Agent';
// 云端直连需要预签发的 CA 叶证书。Unix socket 由 nginx 终结 TLS。
const cloudTls=tlsMode==='ca'&&!proxySocket?loadCloudTlsMaterial({stateDir:dir,host:tlsCN}):null;
let tlsKey,tlsCert,fingerprint,certExpiry;
if (cloudTls) {
  tlsKey=cloudTls.key;tlsCert=cloudTls.cert;
  fingerprint=cloudTls.fingerprint;
  certExpiry=cloudTls.notAfter;
} else if (!proxySocket) {
  if (!existsSync(key) || !existsSync(cert)) {
    execFileSync('openssl', ['req','-x509','-newkey','rsa:3072','-nodes','-keyout',key,'-out',cert,'-days',String(tlsDays),'-subj',`/CN=${tlsCN}`]);
    chmodSync(key,0o600);
  }
  const certDER = execFileSync('openssl',['x509','-in',cert,'-outform','DER']);
  fingerprint = createHash('sha256').update(certDER).digest('hex').toUpperCase();
  // 横幅打印到期时间（M4，§3.7）：从证书文件读取，反映实际在用的证书而不是本次 env。
  certExpiry = execFileSync('openssl',['x509','-in',cert,'-noout','-enddate']).toString().trim().replace(/^notAfter=/,'');
  tlsKey=readFileSync(key);tlsCert=readFileSync(cert);
}
const code=multiUser?null:String(randomInt(10000000,99999999));
const codeExpiry=Date.now()+CODE_TTL_MS;
let localPairFailures=0;
const pairFailLimit=failLimitFromEnv();
// 源 IP 归一化（G-3/G-4/G-14/G-15）：/pair 失败桶、每 IP 连接上限与审计日志都以归一化后的连接 IP
// 为键（IPv4 映射地址剥掉 ::ffff: 前缀）。语义前提（SD-H16）：外部 IPv4 经 Docker DNAT 保留源 IP；
// Runbook 域名只配 A 记录不配 AAAA——IPv6 经 docker-proxy 会退化为网关地址，使按来源分桶与单 IP
// 连接上限双双失效；冒烟断言两个外部来源的审计 IP 不同（docs/cloud-security-hardening.md §3.1-(3)/§6）。
function normalizeSource(address) {
  return typeof address==='string'&&address?address.replace(/^::ffff:/,''):'unknown';
}
// /pair 审计（G-15）：只在多用户形态落一行，含来源 IP 与 ISO 时间，不含码与 token（§3.7 红线）。
// 拒绝类按来源限速（SD-H12）：同一来源 60s 至多一行、内存表上限 256 源（FIFO 淘汰）——高频刷预检
// 或打满窗口不会把 10m×3 轮转里的真实审计挤出去。计入失败窗口的未命中（unknown）不受限速：写入
// 速率天然被每来源失败窗口封顶；成功行天然受配对码约束。本地单用户形态不加日志（Mac 行为不变）。
const PAIR_REJECT_LOG_INTERVAL=60_000,PAIR_REJECT_LOG_SOURCES=256;
const pairRejectLogAt=new Map();
function pairAuditRejection(reason,source) {
  if (reason!=='unknown') {
    const last=pairRejectLogAt.get(source);
    if (last!==undefined&&Date.now()-last<PAIR_REJECT_LOG_INTERVAL) return;
    if (!pairRejectLogAt.has(source)&&pairRejectLogAt.size>=PAIR_REJECT_LOG_SOURCES) {
      pairRejectLogAt.delete(pairRejectLogAt.keys().next().value);
    }
    pairRejectLogAt.set(source,Date.now());
  }
  console.log(`配对失败 原因=${reason} 来源=${source}（${new Date().toISOString()}）`);
}
// 绑定表 pairings.json（数组，每用户一条）。
// M2 起没有模块级 identity/tokenHash 单例：身份一律每请求从绑定表解析（见下方 resolveBinding/
// stillPaired/currentBinding），后台泵按绑定表逐用户处理。
// G-5/SD-H4/SD-H15：绑定表取消启动时一次性缓存——authorized 在每个请求入口、两个后台泵在每轮、
// /pair 在写入后都经 refreshPairings 从盘上重读（readPairings 纯读：缺失/损坏按空表 fail-closed，
// 全部 401，重新发码配对自愈；不做内存兜底）。CLI --revoke 与滑动过期由此在下一个请求/泵轮即生效。
let pairings = readPairings(dir);
// 本地单用户形态的 /pair 沿用启动时加载的本机 user_id（Mac 行为不变，D1 单用户身份不漂移：
// 绑定表不可读/被误删后重新配对仍是同一个本机身份）；多用户形态以盘上事实来源为准（SD-H15，
// 误删 → 重新配对即恢复）。本地每次运行至多一次成功配对（启动码成功后即失效），快照即完整语义。
const localBindingUserId=multiUser?null:(pairings[0]?.user_id??null);
// 「绑定有效」判定（G-5，评审补齐的定义）：存在 + 未过期。鉴权与两个后台泵共用同一判定
// （refreshPairings 的过滤）；过期/续期只在多用户形态生效（SD-H3，Mac 行为不变）；无 expiresAt
// 的既有绑定永不过期（grandfathered，管理员可 --revoke 后重配）。
function bindingActive(entry,now=Date.now()) {
  return !multiUser||!Number.isFinite(entry.expiresAt)||entry.expiresAt>now;
}
function refreshPairings(now=Date.now()) {
  pairings=readPairings(dir).filter(entry=>bindingActive(entry,now));
}
refreshPairings();
// 滑动续期（G-5）：成功请求在剩余寿命不足 7 天时把 expiresAt 续到 now+30d（活跃用户约每 23 天才
// 写一次，无写放大）。写盘与 /pair、CLI --revoke 共用同一把跨进程锁（锁内重读 → 改 → 原子替换，
// SD-H4）；锁被占、绑定已消失或已过期就静默放弃——expiresAt 仍在窗口内，下一次成功请求再试，
// 续期失败不阻塞请求。
function renewBindingIfNeeded(binding,now=Date.now()) {
  if (!multiUser||!Number.isFinite(binding?.expiresAt)||binding.expiresAt-now>=BINDING_RENEW_AHEAD_MS) return;
  withPairingsLock(dir,()=>{
    const entries=readPairings(dir);
    if (!entries.some(item=>item.hash===binding.hash&&Number.isFinite(item.expiresAt)&&item.expiresAt>now)) return;
    savePairings(dir,entries.map(item=>item.hash===binding.hash?{...item,expiresAt:now+BINDING_TTL_MS}:item));
  }).catch(()=>{});
}
const port = Number(process.env.ALONG_AGENT_PORT) || 4176;
const lanHost = process.env.ALONG_AGENT_HOST || networkInterfaces().en0?.find(item=>item.family==='IPv4'&&!item.internal)?.address || '127.0.0.1';
const superAgentURL = (process.env.ALONG_SUPERAGENT_URL || 'http://127.0.0.1:3082').replace(/\/$/,'');
const bridgeToken=readBridgeToken();
const bridge=createBridge({url:superAgentURL,token:bridgeToken});
const deviceSourceRoute=createDeviceSourceRoute({gateway:deviceSources,stillBound:who=>{refreshPairings();return stillPaired(who);},
  readGoal:(who,goalId)=>upstream(()=>bridge.call(`/along-source/api/goals/${encodeURIComponent(goalId)}`,{method:'GET',identity:who})),
  removeMacCredentials:(who,goalId)=>{
    const vault=join(dir,'okx-connections');
    const key=createHash('sha256').update(JSON.stringify([who.userId,goalId])).digest('hex');
    try {
      if (!lstatSync(vault).isDirectory()) throw new HostError('旧 OKX 凭证目录无效',503);
      unlinkSync(join(vault,key+'.json'));
    } catch (error) { if (error.code!=='ENOENT') throw error; }
  },
  pump:who=>sourceEvents.pump(who),
});

function respond(res,status,data) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).end(JSON.stringify(data)); }
async function body(req) { return readJsonBody(req,32_000); }
// 按绑定表鉴权（M1/G-5）：每个请求入口先从盘上重读绑定表（吊销/过期即时生效），命中返回该请求
// 自己的绑定 {hash,user_id,device_id[,expiresAt]}，未命中或已过期 null（401 文案不变）。
function authorized(req) {
  const token=req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) return null;
  refreshPairings();
  return findPairing(pairings,token);
}
const newLinkPaths = new Set(['/sources/location', '/events', '/sync', '/sync/ack', '/profile', '/memory/document', '/requests/status', '/requests/resume', '/results/status', '/results/seen', '/workspace/reset', '/goals/delete', '/notifications/device', '/notifications/scheduled']);
function requireBridgeCredential() {
  if (!bridgeToken) throw new HostError('未配置桥接凭证：设置 ALONG_BRIDGE_TOKEN_FILE 后重启 Along 服务',503);
}
// 聊天图片被 Along Agent 拒绝时的用户可读提示（ATS-216）。
//
// Agent 侧对每一类拒绝给的是**稳定码**（along-superagent `src/along/chat-image.ts` 的
// ChatImageRefusal，注释写明「the loopback API answers them verbatim and never leaks
// internal detail」）。每一类需要的下一步都不同：超限/超尺寸要换图或裁剪，暂存位满要等，
// 格式与声明不符要换图。原来这里把它们连同 409 之外的任何 4xx 一起答成同一句
// 「图片上传未完成」——用户既不知道该换图还是该重试，也拿不到「稍后再试」这种可操作口径。
//
// 只认这张表里的稳定码；表外的码（Agent 以后新增的）一律走通用兜底，不把原文漏给手机。
const CHAT_IMAGE_REFUSALS={
  invalid_request:'图片上传请求无效，请重新选择图片后再发送',
  invalid_base64:'图片数据不完整，请重新选择图片后再发送',
  image_too_large:'图片超过 1 MiB 上限，请换一张或裁剪后重试',
  unsupported_media_type:'这张图片的格式暂不支持，请换一张',
  image_format_mismatch:'图片实际格式与声明不符，请换一张',
  image_dimensions_invalid:'图片尺寸超过 2048 px 或读不出尺寸，请换一张或裁剪后重试',
  stage_capacity_reached:'待发送的图片已达上限，请稍后再试',
};
function chatImageRefusal(code) {
  return typeof code==='string'&&Object.hasOwn(CHAT_IMAGE_REFUSALS,code)?CHAT_IMAGE_REFUSALS[code]:'图片上传未完成';
}
// ---- 每请求身份（docs/cloud-deploy-multi-user.md §3.2 M2）----
// 身份一律来自请求自己的 token 在绑定表中的命中（authorized），不再有模块级单例。
// 一致性复查 = 该绑定（user+device）仍然在表中：同一用户重新配对会整条替换绑定，
// 旧绑定的守卫随即失效；其他用户的绑定不受影响。
function stillPaired(who) {
  return Boolean(who)&&pairings.some(entry=>entry.user_id===who.userId&&entry.device_id===who.deviceId);
}
function currentBinding(userId) {
  const entry=pairings.find(item=>item.user_id===userId);
  return entry?{userId:entry.user_id,deviceId:entry.device_id}:null;
}
function resolveBinding(req) {
  const entry=authorized(req);
  if (!entry) throw new HostError('配对身份缺失，请重新配对',403);
  return {userId:entry.user_id,deviceId:entry.device_id};
}
// CLI 撤销会直接改盘。在异步读取后重新鉴权，避免把旧快照返回给已解绑设备。
function requireCurrentBinding(req,who) {
  const current=authorized(req);
  if (current?.user_id!==who.userId||current.device_id!==who.deviceId) throw new HostError('配对已变更',403);
}
// 自报身份检查（BC-07-04 接口侧防线）：user_id/device_id 只能由服务端绑定的配对会话提供，请求体自称一律不收。
function claimedIdentityField(input) {
  if (input===null||typeof input!=='object'||Array.isArray(input)) return null;
  return 'user_id' in input ? 'user_id' : ('device_id' in input ? 'device_id' : null);
}
// 配对身份注册进 Along Agent（幂等可重试，§2.4.1，按用户各自登记）：Along Agent 幂等 upsert user 行
// 并把 user_id 加入 sources.along.allowed；Along Agent 暂不可达时下一次新端点调用会再试。
const registeredUsers=new Set();
async function ensurePairingRegistered(who) {
  if (!who||registeredUsers.has(who.userId)||!bridgeToken) return;
  try {
    // Along Agent 契约要求全部 /along-source/api/* 用头传绑定身份（缺头 403 invalid_identity），
    // 注册调用与其他回环调用一样带上 identity，body 与头来自同一个绑定对象。
    await bridge.call('/along-source/api/pairing',{value:{user_id:who.userId,device_id:who.deviceId},identity:who,timeout:5_000});
    // 注册期间绑定被替换（重新配对）就不标记：新绑定会由 /pair 或下一次调用重新注册。
    if (stillPaired(who)) registeredUsers.add(who.userId);
  } catch (error) { console.warn('Along 未能把配对身份注册到 Along Source（稍后自动重试）：',error.message); }
}
// 启动即登记既有绑定（每用户各一条；多用户形态下每个绑定都单独注册）。
for (const entry of pairings) ensurePairingRegistered({userId:entry.user_id,deviceId:entry.device_id});
function readSyncPage(who,afterSeq,limit,options) {
  return upstream(()=>bridge.call(`/along-source/api/sync?user_id=${encodeURIComponent(who.userId)}&after_seq=${afterSeq}&limit=${limit}&conversation_version=1&workspace_protocol=1${options?.dynamic_tasks===1?'&dynamic_tasks=1':''}${options?.notification_plan===1?'&notification_plan=1':''}`,{method:'GET',identity:who}));
}
// 通知登记按用户各一份实例（M2）：notification-device.<userId>.json 互不覆盖；
// 后台泵按绑定表逐用户派发。
const notificationServices=new Map();
function notificationService(userId) {
  let service=notificationServices.get(userId);
  if (!service) {
    service=taskNotifications({dir,userId,binding:()=>currentBinding(userId),
      readPage:(who,cursor,limit)=>readSyncPage(who,cursor,limit),send:createApnsProvider()});
    notificationServices.set(userId,service);
  }
  return service;
}
const registeringUsers=new Set();
async function dispatchNotifications() {
  if (!bridgeToken) return;
  // 派发前重读绑定表：过期绑定（「绑定有效」判定不过）不再接收 APNs 派发（G-5）。
  refreshPairings();
  for (const entry of [...pairings]) {
    const who={userId:entry.user_id,deviceId:entry.device_id};
    const service=notificationService(who.userId);
    if (!service.active(who)) continue;
    if (!registeredUsers.has(who.userId)) {
      if (registeringUsers.has(who.userId)) continue;
      registeringUsers.add(who.userId);
      try { await ensurePairingRegistered(who); } finally { registeringUsers.delete(who.userId); }
    }
    if (registeredUsers.has(who.userId)) await service.dispatch();
  }
}
setInterval(dispatchNotifications,3000).unref();
// 新端点全部 POST（iOS 桥 agentRequest 固定 POST，不改桥语义）：/events 事件接收（回执按 Along Agent 原状态码
// 透传：200 accepted/duplicate、400 rejected、409 conflict），/sync 同步拉取，/sync/ack 确认。
async function handleAlongNewLink(req,res,path) {
  requireBridgeCredential();
  const who=resolveBinding(req);
  const input=await body(req);
  if (claimedIdentityField(input)) {
    const legalEventId=typeof input?.event_id==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(input.event_id);
    return respond(res,400,path==='/events'
      ?{status:'rejected',...(legalEventId?{event_id:input.event_id}:{}),reason:'identity_in_body'}
      :{error:'身份字段只能由配对会话提供'});
  }
  requireCurrentBinding(req,who);
  if (path==='/notifications/scheduled') return respond(res,200,notificationService(who.userId).scheduled(who,input));
  if (path==='/notifications/device') return respond(res,200,notificationService(who.userId).register(who,input));
  await ensurePairingRegistered(who);
  if (!registeredUsers.has(who.userId)) throw new HostError('配对身份尚未登记到 Along，请稍后重试',503);
  requireCurrentBinding(req,who);
  if (path==='/sources/location') {
    const {status,result}=await upstream(()=>bridge.receipt('/along-source/api/location-events',{value:input,identity:who}));
    requireCurrentBinding(req,who);
    return respond(res,status,result);
  }
  if (path==='/profile'||path==='/memory/document') {
    const {status,result}=await upstream(()=>bridge.receipt('/along-source/api'+path,{value:input,identity:who}));
    requireCurrentBinding(req,who);
    return respond(res,status,result);
  }
  if (path==='/workspace/reset') {
    const {status,result}=await upstream(()=>bridge.receipt('/along-source/api/workspace/reset',{value:input,identity:who,allowNotFound:true}));
    requireCurrentBinding(req,who);
    if (status===200) {
      const workspace=result?.workspace;
      if (typeof input?.request_id!=='string'||result?.request_id!==input.request_id||
          !Number.isSafeInteger(input.workspace_version)||workspace?.version!==input.workspace_version+1||
          !Number.isSafeInteger(workspace.afterSeq)||workspace.afterSeq<1) throw new HostError('重置回执不匹配',502);
      notificationService(who.userId).advanceWorkspace(who,workspace.afterSeq);
      void sourceEvents.pump(who);
      return respond(res,status,result);
    }
    return respond(res,status,{error:status===409?'工作区已更新，请同步后重新确认':status===404?'工作区已不可用':'重置请求无效'});
  }
  if (path==='/goals/delete') {
    const {status,result}=await upstream(()=>bridge.receipt('/along-source/api/goals/delete',{value:input,identity:who,allowNotFound:true}));
    requireCurrentBinding(req,who);
    if (status===200) {
      if (result?.goal_id!==input?.goal_id||result?.request_id!==input?.request_id||
          result?.workspace_version!==input?.workspace_version) throw new HostError('删除回执不匹配',502);
      notificationService(who.userId).retireGoals(who,[result.goal_id]);
      return respond(res,status,result);
    }
    return respond(res,status,{error:status===409?'工作区已更新，请同步后重新确认':status===404?'目标已不可用':'删除请求未完成'});
  }
  if (['/requests/status','/requests/resume','/results/status','/results/seen'].includes(path)) {
    const {status,result}=await upstream(()=>bridge.receipt('/along-source/api'+path,{value:input,identity:who,allowNotFound:true}));
    requireCurrentBinding(req,who);
    // Older Agents also answer unknown routes with an unversioned 'not_found'.
    // Keep offline reading receipts queued until an actual continuity owner rejects them.
    const response=status===404&&result?.version!==1?{error:'continuity_unavailable'}:result;
    return respond(res,status,response);
  }
  if (path==='/events') {
    const eventType=input?.payload?.event_type??input?.event_type;
    if(typeof eventType==='string'&&(eventType.startsWith('along.source_')||eventType==='along.location_observed')) {
      return respond(res,400,{status:'rejected',event_id:input?.event_id,reason:'native_source_route_required'});
    }
    // /events 在 Along Agent 侧含 DSH 投递触发，15s 不够 → 30s（§2.4.3）。
    const {status,result}=await upstream(()=>bridge.receipt('/along-source/api/events',{value:input,identity:who,timeout:30_000}));
    requireCurrentBinding(req,who);
    return respond(res,status,result);
  }
  if (path==='/sync') {
    if (Number.isInteger(input?.after_seq)&&!Number.isSafeInteger(input.after_seq)) throw new HostError('同步游标无效',400);
    const afterSeq=Number.isInteger(input?.after_seq)&&input.after_seq>=0?input.after_seq:0;
    const limit=Number.isInteger(input?.limit)?Math.min(Math.max(input.limit,1),200):50;
    const result=await readSyncPage(who,afterSeq,limit,input);
    requireCurrentBinding(req,who);
    if (result.workspace?.version>0&&input?.workspace_protocol!==1) throw new HostError('请更新 Along App 后继续同步',426);
    await reconcileOkxSources(result,who,{
      isCurrent:()=>stillPaired(who),
      status:goalId=>sourceConnections.handle({userId:who.userId,goalId,input:{action:'status'}}),
      readGoal:goalId=>upstream(()=>bridge.call(`/along-source/api/goals/${encodeURIComponent(goalId)}`,{method:'GET',identity:who})),
      disconnect:(goalId,revokeIf)=>sourceConnections.handle({userId:who.userId,goalId,input:{action:'disconnect'},stillAuthorized:()=>stillPaired(who),revokeIf}),
    });
    requireCurrentBinding(req,who);
    // 历史任务按需翻页：目标快照有界（最多 200 条任务），更早的已完成任务在这里按页取回。
    // 手机到 Host 的路径白名单不新增端点，这一页只随 /sync 的请求与应答一起走。
    if (input?.tasks_page!==undefined) {
      const request=input.tasks_page;
      if (typeof request!=='object'||request===null||Array.isArray(request)) throw new HostError('历史任务请求无效',400);
      const goalId=typeof request.goal_id==='string'?request.goal_id:'';
      if (!goalId) throw new HostError('缺少目标',400);
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(goalId)) throw new HostError('目标无效',400);
      if (result.workspace?.version>0&&input.workspace_version!==result.workspace.version)
        throw new HostError('工作区已更新，请同步后重试',409);
      const status=request.status===undefined||request.status===null?'':String(request.status);
      if (status!==''&&!['open','done','cancelled'].includes(status)) throw new HostError('任务状态无效',400);
      const pageLimit=Number.isInteger(request.limit)?Math.min(Math.max(request.limit,1),200):50;
      // 游标是 Agent 侧 JSON.stringify([at,id])，不是 ID 正则；限制长度与 Agent 侧 1024 上限一致，
      // 避免超长查询串在回环处触发 431 再被翻译成 502。
      if (request.cursor!==undefined&&request.cursor!==null&&(typeof request.cursor!=='string'||request.cursor.length>1024)) throw new HostError('历史任务游标无效',400);
      const cursor=typeof request.cursor==='string'&&request.cursor.length>0?request.cursor:'';
      const query=new URLSearchParams({user_id:who.userId,goal_id:goalId,limit:String(pageLimit)});
      if (result.workspace) query.set('workspace_version',String(result.workspace.version));
      if (status) query.set('status',status);
      if (request.occurrence_id!==undefined || request.task_id!==undefined) {
        if (![request.task_id,request.occurrence_id].every(v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(v))) throw new HostError('期次请求无效',400);
        query.set('occurrence_id',request.occurrence_id);query.set('task_id',request.task_id);
      }
      if (request.actor==='agent') query.set('actor','agent');
      if (request.history===true) query.set('history','1');
      if (cursor) query.set('cursor',cursor);
      const page=await upstream(()=>bridge.receipt(`/along-source/api/tasks?${query.toString()}`,{method:'GET',identity:who,allowNotFound:true}));
      requireCurrentBinding(req,who);
      if (page.status!==200) return respond(res,page.status,{error:page.status===409?'工作区已更新，请同步后重试':
        page.status===404?'目标或任务已不可用':'历史任务请求无效'});
      result.tasks_page=page.result;
    }
    return respond(res,200,notificationService(who.userId).decorate(who,result,input));
  }
  if (path==='/sync/ack') {
    if (!Array.isArray(input?.seqs)||input.seqs.length===0||input.seqs.length>500||!input.seqs.every(seq=>Number.isSafeInteger(seq)&&seq>=1)) throw new HostError('同步确认序号无效',400);
    const result=await upstream(()=>bridge.call('/along-source/api/sync/ack',{value:{seqs:input.seqs},identity:who}));
    requireCurrentBinding(req,who);
    return respond(res,200,result);
  }
  return respond(res,404,{error:'未找到接口'});
}
const server=createServer(proxySocket?{}:{key:tlsKey,cert:tlsCert},async(req,res)=>{
  try {
    const path=new URL(req.url,'https://along.local').pathname;
    if (req.method==='GET' && path==='/health') return respond(res,200,{service:'along-agent-host',ready:true});
    if (req.method==='POST' && path==='/pair') {
      // Only the nginx/Host Unix socket transport trusts this header. nginx replaces
      // the incoming value with its TCP peer address before forwarding.
      const source=proxySocket?req.headers['x-along-client-ip']:normalizeSource(req.socket.remoteAddress);
      if (proxySocket&&!isIPv4(source)) return respond(res,400,{error:'代理来源无效'});
      // 准入预检（G-14，读体之前）：合法客户端只有 iOS 原生与管理员 curl，两者都固定
      // application/json 且不发 Origin/Referer（同仓库先例 host/server.mjs:16）。跨站 text/plain
      // 简单请求从此进不了验码逻辑；两种预检都不计入失败窗口。
      if (!String(req.headers['content-type']??'').startsWith('application/json')) {
        if (multiUser) pairAuditRejection('格式无效',source);
        return respond(res,400,{error:'配对请求格式无效'});
      }
      if (req.headers.origin||req.headers.referer) {
        if (multiUser) pairAuditRejection('来源无效',source);
        return respond(res,403,{error:'配对请求来源无效'});
      }
      const input=await body(req);
      let userId;
      if (multiUser) {
        // 失败窗口按来源分桶（G-4）：满窗统一拒绝（码未消费）、未命中计入该来源桶、成功只清
        // 该来源自己的桶；发码不清窗（G-12）。reason 供审计区分（G-15）。
        const matched=await consumeUserCode(dir,input?.code,pairFailLimit,undefined,source);
        if (matched.ok) userId=matched.userId;
        else pairAuditRejection(matched.reason,source);
      } else if (localPairFailures<5&&Date.now()<=codeExpiry&&input?.code===code) {
        userId=localBindingUserId||newBoundId('u_');
      } else {
        localPairFailures=Math.min(localPairFailures+1,5);
      }
      if (!userId) return respond(res,403,{error:'配对码无效或已过期'});
      const token=randomBytes(32).toString('hex');
      // 绑定条目（G-5）：多用户形态带 30 天滑动过期；本地单用户不带（行为不变，SD-H3）。
      const entry={hash:createHash('sha256').update(token).digest('hex'),user_id:userId,device_id:newBoundId('d_'),
        ...(multiUser?{expiresAt:Date.now()+BINDING_TTL_MS}:{})};
      // 多用户：按用户 upsert（同一用户换手机覆盖自己的旧绑定、user_id 不变，别人不受影响）；
      // 本地单用户：整表保留一条，user_id 沿用（D1 单用户，§2.4.1）。写侧与 CLI --revoke、滑动
      // 续期共用同一把跨进程锁，锁内重读 → 改 → 原子替换（SD-H4）。
      try {
        if (multiUser) await withPairingsLock(dir,()=>{
          savePairings(dir,[...readPairings(dir).filter(item=>item.user_id!==userId),entry]);
        });
        else savePairings(dir,[entry]);
      } catch (error) {
        if (error instanceof HostError) throw error;
        throw new HostError('保存配对绑定失败，请稍后重试',503);
      }
      refreshPairings();
      if (!multiUser) localPairFailures=5;
      // 该用户的登记状态复位并立即向 Along Agent 重注册（新 device_id 覆盖旧记录，fire-and-forget）。
      registeredUsers.delete(entry.user_id);
      ensurePairingRegistered({userId:entry.user_id,deviceId:entry.device_id});
      // 审计（G-15）：成功一行，天然受配对码约束（15 分钟 TTL、管理员发放）。
      if (multiUser) console.log(`配对成功 user=${userId} 来源=${source}（${new Date().toISOString()}）`);
      return respond(res,200,{token,eventProtocol:1});
    }
    // 每请求身份只来自请求自己的 token 在绑定表中的命中。
    const binding=authorized(req);
    if (!binding) return respond(res,401,{error:'请先配对 Along 服务'});
    // 滑动续期（G-5）：剩余不足 7 天时把过期时间续到 now+30d，只在多用户形态生效。
    renewBindingIfNeeded(binding);
    const who={userId:binding.user_id,deviceId:binding.device_id};
    if(req.method==='POST'&&path==='/sources/device') {
      requireBridgeCredential();
      await ensurePairingRegistered(who);
      requireCurrentBinding(req,who);
      if(!registeredUsers.has(who.userId))throw new HostError('配对身份尚未登记到 Along，请稍后重试',503);
      // Private normalized history is bounded separately; ordinary browser routes keep32KiB.
      const input=await readJsonBody(req,Math.ceil(2.2*1024*1024));
      requireCurrentBinding(req,who);
      const result=await deviceSourceRoute(input,who);
      requireCurrentBinding(req,who);
      return respond(res,result.status,result.value);
    }
    // 聊天图片上传（ATS-216）：只有这一条路径放宽请求体，图片字节不进事件队列、不进 localStorage。
    // 上限 1.5 MiB 覆盖「1 MiB 图片的 Base64 + 小 JSON 信封」，且低于两份边缘 nginx 配置现有的 3 MiB。
    if (req.method==='POST'&&path==='/chat/images/stage') {
      requireBridgeCredential();
      await ensurePairingRegistered(who);
      if (!registeredUsers.has(who.userId)) throw new HostError('配对身份尚未登记到 Along，请稍后重试',503);
      const input=await readJsonBody(req,Math.ceil(1.5*1024*1024));
      if (claimedIdentityField(input)) return respond(res,400,{error:'身份字段只能由配对会话提供'});
      requireCurrentBinding(req,who);
      const {status,result}=await upstream(()=>bridge.receipt('/along-source/api/chat/images/stage',{value:input,identity:who,timeout:30_000}));
      requireCurrentBinding(req,who);
      // 上传回执只确认图片暂存；消息是否受理仍由 /events 的事件回执决定。
      return respond(res,status,status===200?result:{error:status===409?'图片已更换或工作区已更新，请重新发送':chatImageRefusal(result?.error)});
    }
    if (req.method==='POST'&&path==='/connection/status') {
      requireBridgeCredential();
      await ensurePairingRegistered(who);
      if (!registeredUsers.has(who.userId)) throw new HostError('配对身份尚未登记到 Along，请稍后重试',503);
      const capabilities=await upstream(()=>bridge.readyStrict({identity:who,capabilities:true}));
      requireCurrentBinding(req,who);
      if (capabilities.workspaceVersion>0&&req.headers['x-along-workspace-protocol']!=='1')
        throw new HostError('请更新 Along App 后继续同步',426);
      return respond(res,200,{along:true,ready:true,eventProtocol:1,userId:who.userId,
        workspaceReset:capabilities.workspaceReset,goalDelete:capabilities.goalDelete,chatImages:capabilities.chatImages});
    }
    if (req.method==='POST'&&newLinkPaths.has(path)) return await handleAlongNewLink(req,res,path);
    return respond(res,404,{error:'未找到接口'});
  } catch(error) {
    // 只有 HostError 的文案是给用户看的；其它异常（EACCES、TypeError 等宿主自身故障）
    // 的 message 会带内部路径与解析器原文，不能回给手机。
    respond(res,statusForError(error),{error:error instanceof HostError?error.message:'请求无法处理，请稍后重试'});
  }
});
// 连接级防护（G-3）：两种形态一致生效（2 用户 + 容器健康检查 + 管理员 curl 的合法并发远低于上限）。
// headersTimeout/requestTimeout 只限制接收请求的时间，60s 覆盖 /sources/device 的 2.2MB 上传。证书算法不变（rsa:3072，SD-H8）——
// 并发握手数被 maxConnections 与下面的单 IP 上限钉死（超限连接在握手开始前销毁），RSA-3072 握手
// CPU 不是瓶颈。残余风险：攻击者与合法用户同 IP（同 NAT）时仍可挤占——带外缓解见设计 §6。
server.headersTimeout=15_000;
server.requestTimeout=60_000;
server.maxConnections=64;
// 每 IP 并发连接上限：'connection' 在 TLS 握手前触发（https.Server 对未完成 TLS 握手的连接也触发），
// 按归一化 remoteAddress 计数，单 IP 并发超过 24 即销毁新连接（在握手开始前），'close' 时递减。
const PER_IP_CONNECTIONS=24;
const connectionsBySource=new Map();
if (!proxySocket) server.on('connection',socket=>{
  const source=normalizeSource(socket.remoteAddress);
  const count=(connectionsBySource.get(source)??0)+1;
  if (count>PER_IP_CONNECTIONS) { socket.destroy(); return; }
  connectionsBySource.set(source,count);
  socket.once('close',()=>{
    const remaining=(connectionsBySource.get(source)??1)-1;
    if (remaining<=0) connectionsBySource.delete(source); else connectionsBySource.set(source,remaining);
  });
});
let lastSourceWarning=0;
const sourceEvents=createHostSourceEventBridge({journal:sourceJournal,connection:sourceConnections,bridge,endpoint:superAgentURL,
  stillBound:who=>bridgeToken&&registeredUsers.has(who?.userId)&&stillPaired(who),
  onError:()=>{if(Date.now()-lastSourceWarning>60_000){lastSourceWarning=Date.now();console.warn('Along 源状态同步暂不可用，将保留待发状态稍后重试');}},
});
// 后台泵逐用户（M2）：按绑定表给每个绑定各跑一轮，用户之间互不阻塞、互不代取。
// 每轮重读绑定表：过期绑定（「绑定有效」判定不过）被跳过，不再派发泵事件（G-5）。
const sourceEventTimer=setInterval(()=>{
  refreshPairings();
  for (const entry of pairings) sourceEvents.pump({userId:entry.user_id,deviceId:entry.device_id});
},3000);sourceEventTimer.unref();
function announce() {
  if (proxySocket) {
    console.log('Along Host 已通过私有 Unix socket 连接 nginx');
    return;
  }
  console.log(`Along 服务: https://${lanHost}:${port}`);
  console.log(`证书指纹 SHA-256: ${fingerprint}`);
  console.log(`证书到期: ${certExpiry}`);
  // 云端形态：叶证书由离线 CA 签发，手机按系统信任评估连入，不再靠打印叶指纹让用户手抄。
  if (cloudTls) console.log(`云端 CA 叶证书版本: ${cloudTls.serial}（系统信任评估，不回退旧 pin）`);
  // 通用码只在本地单用户形态打印；多用户形态发码走 host/pair-code.mjs（码不落容器日志，§3.7）。
  if (code) console.log(`一次性配对码: ${code} (15 分钟有效)`);
  console.log('仅用于可信任的同一 Wi-Fi；退出请按 Ctrl+C。');
}
if (proxySocket) {
  // Compose owns one Host for this private volume. Remove the stale socket from
  // an unclean container shutdown. Never unlink a regular file or symlink.
  if (lstatSync(proxySocket,{throwIfNoEntry:false})?.isSocket()) unlinkSync(proxySocket);
  server.listen({path:proxySocket,readableAll:true,writableAll:true},announce);
  process.on('SIGTERM',()=>server.close(()=>process.exit(0)));
} else {
  server.listen(port,lanHost,announce);
}
server.on('close',()=>{clearInterval(sourceEventTimer);sourceEvents.close();});
process.on('SIGINT',()=>server.close(()=>process.exit(0)));
