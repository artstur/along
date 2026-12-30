import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:http';
import vm from 'node:vm';
import {createBridge, readBridgeToken} from '../host/along-bridge.mjs';
import {HostError} from '../host/host-error.mjs';
import {reconcileOkxSources} from '../host/source-access.mjs';

// Host↔Along Agent 回环接口（docs/stage-a-tech-design.md §2.4/§4.2）。Along Agent 侧契约（含归属 404 不泄露）由
// along-superagent 仓库的 tests/along-bridge.spec.ts 锁定；这里锁 Host 侧：桥接凭证只在本机进程之间走、
// 身份只来自服务端绑定的配对会话、回执按 Along Agent 原状态码透传、新旧单消费开关（BC-07-04/05、BC-09-03/04）。

const TOKEN='a'.repeat(64);
const USER_A='u_aaaa1111';
const DEVICE_A='d_aaaa1111';

// ---- 桥接客户端：真实 HTTP 替身 Along Agent ------------------------------------------------------------------------------

async function stubAlongAgent(handler) {
  const seen=[];
  const server=createServer(async (req,res)=>{
    let body='';
    for await (const chunk of req) body+=chunk;
    const outcome=await handler({seen,path:new URL(req.url,'http://x').pathname,method:req.method,headers:req.headers,body});
    if (outcome.seen!==undefined) seen.push(...outcome.seen);
    res.writeHead(outcome.status??200,{'content-type':'application/json'});
    res.end(JSON.stringify(outcome.body??{}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {seen,url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>server.close(resolve))};
}

test('readBridgeToken 只认 0600 hex 文件：缺失、不存在、内容不对都返回 null',()=>{
  assert.equal(readBridgeToken(),null,'未设置 ALONG_BRIDGE_TOKEN_FILE 时没有凭证');
  assert.equal(readBridgeToken('/along/no/such/file'),null);
  const directory=mkdtempSync(join(tmpdir(),'along-bridge-'));
  try {
    const file=join(directory,'bridge-token');
    writeFileSync(file,`${TOKEN}\n`);
    // M4 credential-hygiene 0600 校验：宽松权限等同未配置（fail-closed），配置凭证的 fixture 必须真的落在 0600。
    chmodSync(file,0o600);
    assert.equal(readBridgeToken(file),TOKEN,'末尾换行要裁掉');
    writeFileSync(file,'not-a-token');
    assert.equal(readBridgeToken(file),null,'内容不是 64 位 hex 就当没配');
  } finally { rmSync(directory,{recursive:true,force:true}); }
});

test('bridge 调用带 x-along-bridge、桥接 token 与绑定身份头，且不发第二份凭证',async()=>{
  const agent=await stubAlongAgent(({headers,body})=>{
    assert.equal(headers['x-along-bridge'],'1');
    assert.equal(headers['x-along-bridge-token'],TOKEN);
    assert.equal(headers['x-along-user'],USER_A);
    assert.equal(headers['x-along-device'],DEVICE_A);
    assert.equal(headers['x-along-context-token'],undefined,'专用情境凭证不随普通调用发');
    return {status:200,body:{echo:JSON.parse(body)}};
  });
  try {
    const bridge=createBridge({url:agent.url,token:TOKEN});
    const result=await bridge.call('/along-source/api/tasks',{value:{goal:'健康'},identity:{userId:USER_A,deviceId:DEVICE_A}});
    assert.deepEqual(result,{echo:{goal:'健康'}});
    assert.deepEqual(agent.seen,[]);
  } finally { await agent.close(); }
});

test('bridge.call 把上游非 2xx 一律答成上游故障（502），401 给出凭证提示',async()=>{
  const agent=await stubAlongAgent(({path})=>path==='/denied'?{status:401,body:{}}:{status:404,body:{}});
  try {
    const bridge=createBridge({url:agent.url,token:TOKEN});
    await assert.rejects(()=>bridge.call('/missing'),error=>error instanceof HostError&&error.status===502&&/404/.test(error.message),'无 error 字段时回退到状态码文案');
    await assert.rejects(()=>bridge.call('/denied'),error=>error instanceof HostError&&error.status===502&&/凭证/.test(error.message));
  } finally { await agent.close(); }
});

test('bridge.receipt 透传 200/400/409 回执，其余状态仍按上游故障抛 502',async()=>{
  const agent=await stubAlongAgent(({body})=>({status:JSON.parse(body).expect,body:{status:'rejected',reason:'not_found'}}));
  try {
    const bridge=createBridge({url:agent.url,token:TOKEN});
    for (const expect of [200,400,409]) {
      const {status,result}=await bridge.receipt('/along-source/api/events',{value:{expect}});
      assert.equal(status,expect);
      assert.deepEqual(result,{status:'rejected',reason:'not_found'});
    }
    for (const expect of [404,503]) {
      await assert.rejects(()=>bridge.receipt('/along-source/api/events',{value:{expect}}),error=>error.status===502);
    }
    const missing=await bridge.receipt('/along-source/api/results/seen',{value:{expect:404},allowNotFound:true});
    assert.equal(missing.status,404);
  } finally { await agent.close(); }
});

test('bridge.readyStrict：只有 200 且 body 为 {service:along-source,ready:true} 才算就绪',async()=>{
  const identity={userId:USER_A,deviceId:DEVICE_A};
  const ready=await stubAlongAgent(({path,headers})=>{
    assert.equal(path,'/along-source/api/goals/along-status-probe','就绪判定走既有契约路径');
    assert.equal(headers['x-along-user'],USER_A,'契约路径校验身份头，必须带绑定身份');
    assert.equal(headers['x-along-device'],DEVICE_A);
    return {status:200,body:{service:'along-source',ready:true}};
  });
  try {
    assert.equal(await createBridge({url:ready.url,token:TOKEN}).readyStrict({identity}),true);
  } finally { await ready.close(); }
  // 未就绪：503（Source 未注册/未启用）——判未就绪，不是上游故障。
  const notReady=await stubAlongAgent(()=>({status:503,body:{error:'along_source_not_ready'}}));
  try {
    await assert.rejects(()=>createBridge({url:notReady.url,token:TOKEN}).readyStrict({identity}),
      error=>error instanceof HostError&&error.status===503);
  } finally { await notReady.close(); }
  // 200 但 body 不是契约形状：仍判未就绪（恒 200 的旧探针正是这样分不清启动窗口）。
  const legacy=await stubAlongAgent(()=>({status:200,body:{ok:true}}));
  try {
    await assert.rejects(()=>createBridge({url:legacy.url,token:TOKEN}).readyStrict({identity}),
      error=>error instanceof HostError&&error.status===503);
  } finally { await legacy.close(); }
  // 404：归入**未就绪**（503），不再按「旧版没有契约路径」容忍成就绪。
  // 理由（审查 P2-5）：旧版探针恒答 200 {ready:true}，Host 侦测不到装错版本；
  // 容忍 404 等于把「装错版本」说成「已就绪」，而装错版本的投递泵仍会把待投递行
  // 终结为 filtered / source_not_installed。宁可说「还没准备好」。
  const old=await stubAlongAgent(()=>({status:404,body:{}}));
  try {
    await assert.rejects(()=>createBridge({url:old.url,token:TOKEN}).readyStrict({identity}),
      error=>error instanceof HostError&&error.status===503);
  } finally { await old.close(); }
  // 2xx 但不是 200（204 之类）：不带契约 body，不算就绪。
  const noContent=await stubAlongAgent(()=>({status:204,body:{}}));
  try {
    await assert.rejects(()=>createBridge({url:noContent.url,token:TOKEN}).readyStrict({identity}),
      error=>error instanceof HostError&&error.status===503);
  } finally { await noContent.close(); }
  // 401/403 是**配置问题**（凭证或身份头），给出提示而不是静默当未就绪。
  for (const status of [401,403]) {
    const denied=await stubAlongAgent(()=>({status,body:{error:'unauthorized'}}));
    try {
      await assert.rejects(()=>createBridge({url:denied.url,token:TOKEN}).readyStrict({identity}),
        error=>error instanceof HostError&&error.status===503&&/ALONG_BRIDGE_TOKEN_FILE/.test(error.message));
    } finally { await denied.close(); }
  }
  // 连不上 = 服务没起来。
  await assert.rejects(()=>createBridge({url:'http://127.0.0.1:1',token:TOKEN}).readyStrict({identity}),
    error=>error instanceof HostError&&error.status===503);
});

// ---- agent-host 新链路：VM 替身直跑（参照 recent-health-context.test.mjs 的切片写法）--------------------------

const hostSource=readFileSync(new URL('../host/agent-host.mjs',import.meta.url),'utf8');
const newLinkSource=hostSource.slice(
  hostSource.indexOf('const newLinkPaths'),
  hostSource.indexOf('const server=createServer'));

test('new events stay retryable while the paired identity cannot be registered upstream',async()=>{
  const link=newLinkContext({env:{ALONG_EVENT_INGEST:'on'},bridgeCall:()=>{throw new HostError('upstream unavailable',502);}});
  await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(()=>link.run('/events',{event_id:'evt-unregistered'}),error=>error.status===503);
  assert.equal(link.calls.some(call=>call.path.endsWith('/events')),false,'events must not be accepted before their owner can originate work');
});

function newLinkContext(overrides={}) {
  const calls=[];
  const record=(path,options)=>calls.push(JSON.parse(JSON.stringify({path,options})));
  const bridge={
    async call(path,options={}) {
      record(path,options);
      if (overrides.bridgeCall) return overrides.bridgeCall(path,options);
      if (path.includes('/along-source/api/pairing')) return {registered:true};
      return {};
    },
    async receipt(path,options={}) {
      record(path,options);
      return overrides.bridgeReceipt?overrides.bridgeReceipt(path,options):{status:200,result:{status:'accepted',event_id:'evt-1'}};
    },
  };
  const respondLog=[];
  // 整段切片按模块语义只执行一次（IIFE）：eventIngest 读取与启动注册在装配时发生，
  // handleAlongNewLink 再被逐请求调用——和生产里「模块加载一次 + 每请求进路由」一致。
  const handle=vm.runInNewContext(`(()=>{${newLinkSource}\nreturn handleAlongNewLink})()`,{
    process:{env:{...(overrides.env??{})}},
    dir:'/unused',
    localHost:true,
    // 每请求身份（M2）：绑定由 authorized 按请求自己的 token 在绑定表中命中返回；
    // overrides.identity 为 null 表示「没有绑定」（resolveBinding 按 403 拒绝）。
    authorized:()=>overrides.identity===null||overrides.isActive?.()===false?null:({user_id:USER_A,device_id:DEVICE_A,hash:'x'.repeat(64)}),
    URLSearchParams,
    pairings:[{hash:'x'.repeat(64),user_id:USER_A,device_id:DEVICE_A}],
    createApnsProvider:()=>null,
    taskNotifications:()=>({decorate:(_,page)=>page,advanceWorkspace:overrides.advanceWorkspace??(()=>{}),
      retireGoals:overrides.retireGoals??(()=>{})}),
    sourceEvents:{pump:()=>{}},setInterval:()=>({unref(){}}),reconcileOkxSources,
    HostError,
    respond:(res,status,data)=>{const outcome={status,data:JSON.parse(JSON.stringify(data))};respondLog.push(outcome);return outcome;},
    body:overrides.body??(async req=>req.input),
    upstream:fn=>fn(),
    bridge,
    bridgeToken:overrides.bridgeToken===undefined?TOKEN:overrides.bridgeToken,
    console:{warn:()=>{}},
  });
  return {calls,respondLog,handle,
    run:(path,input)=>handle({input},null,path)};
}

test('新端点在未配置桥接凭证时按 503 拒绝',async()=>{
  const link=newLinkContext({env:{ALONG_EVENT_INGEST:'on'},bridgeToken:null});
  await assert.rejects(()=>link.run('/sync',{}),error=>error.status===503&&/桥接凭证/.test(error.message));
  assert.deepEqual(link.calls,[]);
});

test('BC-07-04：请求体自称 user_id/device_id 直接按 rejected 拒绝，回执带原事件号',async()=>{
  const link=newLinkContext({env:{ALONG_EVENT_INGEST:'on'}});
  const outcome=await link.run('/events',{event_id:'evt-9',user_id:'u_bbbb2222',payload:{}});
  assert.deepEqual(outcome,{status:400,data:{status:'rejected',event_id:'evt-9',reason:'identity_in_body'}});
  const device=await link.run('/events',{event_id:'evt-10',device_id:'d_bbbb2222'});
  assert.equal(device.data.reason,'identity_in_body');
  const illegal=await link.run('/events',{user_id:'u_bbbb2222'});
  assert.deepEqual(illegal.data,{status:'rejected',reason:'identity_in_body'},'没有合法事件号就不回显');
  assert.equal(link.calls.filter(item=>item.path.includes('/events')).length,0,'自报身份的请求不进回环');
});

test('BC-07-05（Host 侧）：Along Agent 的归属拒绝按原状态码透传，不二次包装、不泄露对方字段',async()=>{
  const link=newLinkContext({env:{ALONG_EVENT_INGEST:'on'},
    bridgeReceipt:()=>({status:400,result:{status:'rejected',reason:'not_found'}})});
  const outcome=await link.run('/events',{event_id:'evt-3',goal_id:'g_bbb000000002',payload:{event_type:'along.user_message',text:'看别人的目标'}});
  assert.deepEqual(outcome,{status:400,data:{status:'rejected',reason:'not_found'}});
  assert.equal(JSON.stringify(outcome).includes('u_bbbb2222'),false);
  assert.equal(link.calls.some(item=>item.path==='/along-source/api/events'),true);
  const receipt=link.calls.find(item=>item.path==='/along-source/api/events');
  assert.deepEqual(receipt.options.identity,{userId:USER_A,deviceId:DEVICE_A},'身份头来自服务端绑定的配对会话');
  assert.equal(receipt.options.timeout,30_000,'/events 含 DSH 投递触发，用 30s 超时');
});

test('配对身份幂等注册：启动/首次调用都会把 {user_id,device_id} 交给 /along-source/api/pairing',async()=>{
  const fresh=newLinkContext({env:{ALONG_EVENT_INGEST:'on'},identity:null});
  // authorized 未命中（没有绑定）时新端点按 403 拒绝（配对身份缺失）。
  await assert.rejects(()=>fresh.run('/sync',{}),error=>error.status===403&&/重新配对/.test(error.message));
  const link=newLinkContext({env:{ALONG_EVENT_INGEST:'on'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(link.calls[0],{path:'/along-source/api/pairing',
    options:{value:{user_id:USER_A,device_id:DEVICE_A},identity:{userId:USER_A,deviceId:DEVICE_A},timeout:5_000}},
    '模块加载即注册既有绑定，且带绑定身份头（Along Agent 对 /along-source/api/* 一律要求 x-along-user/x-along-device）');
  // Along Agent 不可达时注册失败要静默重试：下一次新端点调用先补注册再转发。
  const retry=newLinkContext({env:{ALONG_EVENT_INGEST:'on'},
    bridgeCall:(path)=>{ if (path.includes('/pairing')&&retry.calls.filter(item=>item.path.includes('/pairing')).length===1) throw new HostError('Along 服务暂不可用：down',502); return {items:[]}; }});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(retry.calls.length,1,'启动注册失败不崩、不阻塞');
  const outcome=await retry.run('/sync',{after_seq:2,limit:10});
  assert.deepEqual(outcome,{status:200,data:{items:[]}});
  assert.equal(retry.calls.filter(item=>item.path.includes('/pairing')).length,2,'失败后下一次新端点调用会再试一次');
  assert.equal(retry.calls.at(-1).path,'/along-source/api/sync?user_id=u_aaaa1111&after_seq=2&limit=10&conversation_version=1&workspace_protocol=1');
  assert.equal(retry.calls.at(-1).options.method,'GET');
});

test('/sync 与 /sync/ack 把绑定身份带进回环调用，ack 序号非法按 400 拒绝',async()=>{
  const link=newLinkContext({env:{ALONG_EVENT_INGEST:'on'}});
  await link.run('/sync',{});
  assert.equal(link.calls.at(-1).path,'/along-source/api/sync?user_id=u_aaaa1111&after_seq=0&limit=50&conversation_version=1&workspace_protocol=1','缺省游标走 0/50');
  await assert.rejects(()=>link.run('/sync/ack',{seqs:[1,'x']}),/同步确认序号无效/);
  await assert.rejects(()=>link.run('/sync/ack',{seqs:[]}),/同步确认序号无效/);
  const count=link.calls.length;
  for (const seqs of [[2**53],Array(501).fill(1)]) {
    await assert.rejects(()=>link.run('/sync/ack',{seqs}),error=>error.status===400);
  }
  await assert.rejects(()=>link.run('/sync',{after_seq:2**53}),error=>error.status===400);
  assert.equal(link.calls.length,count);
  await link.run('/sync/ack',{seqs:Array(500).fill(1)});
  await link.run('/sync/ack',{seqs:[3,4]});
  assert.deepEqual(link.calls.at(-1),{path:'/along-source/api/sync/ack',
    options:{value:{seqs:[3,4]},identity:{userId:USER_A,deviceId:DEVICE_A}}});
});

test('history paging rejects malformed goal ids and oversized or non-string cursors before calling upstream',async()=>{
  const link=newLinkContext({});
  for (const page of [{goal_id:'x'.repeat(97)},{goal_id:'bad/id'},{goal_id:'g_ok',cursor:'c'.repeat(1025)},{goal_id:'g_ok',cursor:42}]) {
    await assert.rejects(()=>link.run('/sync',{tasks_page:page}),error=>error.status===400);
  }
  assert.equal(link.calls.some(call=>call.path==='/along-source/api/tasks'),false,'非法历史任务参数不得发往上游');
  assert.equal((await link.run('/sync',{tasks_page:{goal_id:'g_ok',cursor:'c'.repeat(1024)}})).status,200);
  assert.match(link.calls.at(-1).path,/cursor=c{1024}$/);
});

test('history paging preserves business errors without exposing upstream details',async()=>{
  const input={tasks_page:{goal_id:'g_history'}};
  for (const status of [400,404,409]) {
    const link=newLinkContext({bridgeReceipt:()=>({status,result:{error:'internal detail'}})});
    const response=await link.run('/sync',input);
    assert.equal(response.status,status);
    assert.doesNotMatch(JSON.stringify(response.data),/internal detail/);
    assert.equal(link.calls.at(-1).options.allowNotFound,true);
  }
});

test('late event and sync acknowledgements stop at the revoked binding',async()=>{
  for (const path of ['/events','/sync/ack']) {
    let active=true;
    const link=newLinkContext({isActive:()=>active,
      bridgeCall:route=>{if (route.endsWith('/sync/ack')) active=false;return {acked:1};},
      bridgeReceipt:()=>{active=false;return {status:200,result:{status:'accepted'}};}});
    await assert.rejects(()=>link.run(path,path==='/events'?{event_id:'late'}:{seqs:[1]}),error=>error.status===403);
    assert.deepEqual(link.respondLog,[]);
  }
});

test('reset and delete stop if pairing is revoked while receiving the request',async()=>{
  for (const path of ['/workspace/reset','/goals/delete']) {
    let active=true;
    const link=newLinkContext({isActive:()=>active,body:async req=>{active=false;return req.input;}});
    await assert.rejects(()=>link.run(path,{request_id:'op',workspace_version:0}),error=>error.status===403);
    assert.equal(link.calls.some(call=>call.path.endsWith(path)),false);
  }
});

test('mismatched reset receipts cannot clear notification state',async()=>{
  const request={request_id:'reset-one',workspace_version:0};
  const workspace={version:1,afterSeq:12};
  for (const result of [{request_id:'other',workspace},{request_id:'reset-one',workspace:{...workspace,version:2}},
    {request_id:'reset-one',workspace:{...workspace,afterSeq:0}},{request_id:'reset-one',workspace:{...workspace,afterSeq:2**53}}]) {
    let advanced=false;
    const link=newLinkContext({bridgeReceipt:()=>({status:200,result}),advanceWorkspace:()=>{advanced=true;}});
    await assert.rejects(()=>link.run('/workspace/reset',request),error=>error.status===502);
    assert.equal(advanced,false);
  }
});

test('reset proxies the bound identity and advances only the matching notification state',async()=>{
  const workspace={version:1,afterSeq:12};
  const request={request_id:'reset-one',workspace_version:0};
  let seen;
  const link=newLinkContext({
    bridgeReceipt:()=>({status:200,result:{request_id:request.request_id,workspace}}),
    advanceWorkspace:(who,afterSeq)=>{seen={who:{...who},afterSeq};},
  });
  assert.equal((await link.run('/workspace/reset',{...request,user_id:'u_forged'})).status,400);
  assert.equal(link.calls.some(call=>call.path.endsWith('/workspace/reset')),false);
  assert.deepEqual(await link.run('/workspace/reset',request),{status:200,data:{request_id:request.request_id,workspace}});
  const who={userId:USER_A,deviceId:DEVICE_A};
  assert.deepEqual(link.calls.at(-1),{path:'/along-source/api/workspace/reset',options:{value:request,identity:who,allowNotFound:true}});
  assert.deepEqual(seen,{who,afterSeq:12});
});

test('delete proxies the selected goal with the bound identity and retires only the goal from its receipt',async()=>{
  const request={request_id:'delete-one',goal_id:'g_delete',workspace_version:0};
  const who={userId:USER_A,deviceId:DEVICE_A};
  const retired=[];
  const link=newLinkContext({
    bridgeReceipt:()=>({status:200,result:request}),
    retireGoals:(who,goals)=>retired.push(JSON.parse(JSON.stringify({who,goals}))),
  });
  assert.equal((await link.run('/goals/delete',{...request,user_id:'u_forged'})).status,400);
  assert.equal(link.calls.some(call=>call.path.endsWith('/goals/delete')),false);
  assert.deepEqual(await link.run('/goals/delete',request),{status:200,data:request});
  assert.deepEqual(link.calls.at(-1),{path:'/along-source/api/goals/delete',options:{value:request,identity:who,allowNotFound:true}});
  assert.deepEqual(retired,[{who,goals:['g_delete']}]);
});

// 配对逻辑收敛进 host/pairing.mjs 后可直接 import 断言，不再需要 VM 源码切片。

test('新链路路由行必须 await：未 await 的异步处理函数会把设计内错误变成未处理拒绝、打崩进程',()=>{
  // P0 回归锚（agent-host.mjs 路由区）：handleAlongNewLink 是 async，路由行若写成
  // `return handleAlongNewLink(...)`，缺凭证→503、ack 非法→400、上游故障→502 都到不了外层
  // try/catch，进程直接退出；必须 `return await` 才能按设计语义应答手机。
  assert.match(hostSource,/return await handleAlongNewLink\(req,res,path\)/);
  assert.doesNotMatch(hostSource,/return handleAlongNewLink\(req,res,path\);/);
});

// 4xx 可以没有 JSON 体（res.end()、Express 默认的 HTML 404）：状态码必须透传，
// 不能因为解析失败改写成 502 —— receipt() 的 400/409/allowNotFound 白名单正是为这些状态准备的。
test('a body-less 4xx keeps its status instead of becoming 502',async()=>{
  const {createBridge}=await import('../host/along-bridge.mjs');
  const original=globalThis.fetch;
  const stub=(status,body)=>{globalThis.fetch=async()=>({status,ok:status>=200&&status<300,json:async()=>{if(body===undefined)throw new SyntaxError('Unexpected end of JSON input');return body;}});};
  try {
    const bridge=createBridge({url:'http://127.0.0.1:3082',token:'a'.repeat(64)});
    stub(409,undefined);
    assert.deepEqual(await bridge.receipt('/along-source/api/events',{value:{}}),{status:409,result:undefined},'409 原样透传');
    stub(404,undefined);
    assert.deepEqual(await bridge.receipt('/along-source/api/requests/status',{value:{},allowNotFound:true}),{status:404,result:undefined},'allowNotFound 的 404 原样透传');
    stub(400,undefined);
    assert.deepEqual(await bridge.receipt('/along-source/api/events',{value:{}}),{status:400,result:undefined},'400 原样透传');
    // 2xx 的空体仍然是协议违例。
    stub(200,undefined);
    await assert.rejects(bridge.receipt('/along-source/api/events',{value:{}}),e=>e.status===502);
    // 非白名单状态仍然按上游故障答复。
    stub(500,undefined);
    await assert.rejects(bridge.receipt('/along-source/api/events',{value:{}}),e=>e.status===502);
  } finally { globalThis.fetch=original; }
});
