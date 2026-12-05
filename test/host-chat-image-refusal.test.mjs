import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {request as tlsRequest} from 'node:https';
import {createServer} from 'node:http';
import net from 'node:net';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

// 聊天图片上传被 Along Agent 拒绝时，手机必须拿到**能照着做**的提示（ATS-222 第 3 轮定向复核）。
//
// Agent 侧对每一类拒绝给的是稳定码（along-superagent `src/along/chat-image.ts` 的
// ChatImageRefusal，注释写明「the loopback API answers them verbatim and never leaks
// internal detail」）：invalid_request / invalid_base64 / image_too_large /
// unsupported_media_type / image_format_mismatch / image_dimensions_invalid /
// stage_capacity_reached。每一类需要的下一步都不同——超限要换图或裁剪，暂存位满要等，
// 格式不符要换图。Host 不能把它们都答成同一句「图片上传未完成」。

const HOST_FILE=fileURLToPath(new URL('../host/agent-host.mjs',import.meta.url));
const BRIDGE_TOKEN='c'.repeat(64);

function freePort() {
  return new Promise(resolve=>{
    const server=net.createServer();
    server.listen(0,'127.0.0.1',()=>{const port=server.address().port; server.close(()=>resolve(port));});
  });
}

function phoneCall(port,path,{method='GET',body,headers={}}={}) {
  const attempt=()=>new Promise((resolve,reject)=>{
    const payload=body===undefined?null:JSON.stringify(body);
    const req=tlsRequest({host:'127.0.0.1',port,path,method,rejectUnauthorized:false,agent:false,
      headers:{...(payload?{'content-type':'application/json','content-length':Buffer.byteLength(payload)}:{}),...headers}},
    res=>{
      let text=''; res.on('data',chunk=>text+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,text,json:text?JSON.parse(text):null}));
    });
    req.setTimeout(10_000,()=>req.destroy(new Error(`phoneCall 超时：${method} ${path}`)));
    req.on('error',reject);
    if (payload) req.write(payload);
    req.end();
  });
  return attempt().catch(error=>{
    if (['ECONNRESET','ECONNREFUSED','EPIPE'].includes(error.code)) return attempt();
    throw error;
  });
}

// 桩 Along Agent：图片暂存按 stageResponder 应答，其余给最小集。
async function stubAlongAgent(stageResponder) {
  const server=createServer(async(req,res)=>{
    let raw=''; for await (const chunk of req) raw+=chunk;
    const url=new URL(req.url,'http://x');
    let status=200,body={};
    if (url.pathname==='/along-source/api/chat/images/stage') ({status,body}=stageResponder(raw?JSON.parse(raw):{}));
    else if (url.pathname==='/along-source/api/goals/along-status-probe') body={service:'along-source',ready:true,chatImages:1};
    res.writeHead(status,{'content-type':'application/json'});
    res.end(JSON.stringify(body));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {port:server.address().port,close:()=>new Promise(resolve=>server.close(resolve))};
}

async function spawnHost(t,{dir,agentPort}) {
  const port=await freePort();
  const child=spawn(process.execPath,[HOST_FILE],{env:{
    ...process.env,
    ALONG_AGENT_STATE_DIR:dir,
    ALONG_AGENT_HOST:'127.0.0.1',
    ALONG_AGENT_PORT:String(port),
    ALONG_SUPERAGENT_URL:`http://127.0.0.1:${agentPort}`,
    ALONG_BRIDGE_TOKEN_FILE:join(dir,'bridge-token'),
  },stdio:['ignore','pipe','pipe']});
  const output=[];
  child.stdout.on('data',data=>output.push(String(data)));
  child.stderr.on('data',data=>output.push(String(data)));
  const deadline=Date.now()+20_000;
  let ready=false;
  while (Date.now()<deadline) {
    try { if ((await phoneCall(port,'/health')).status===200) {ready=true; break;} } catch { /* 还没起来 */ }
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  const text=()=>output.join('');
  if (!ready && child.exitCode===null && !child.killed) child.kill('SIGKILL');
  assert.match(text(),/一次性配对码: \d{8}/,`Host 要打印本地一次性配对码：${text().slice(0,400)}`);
  const code=/一次性配对码: (\d{8})/.exec(text())[1];
  let stopped=false;
  const stop=()=>new Promise(resolve=>{
    if (stopped||child.exitCode!==null||child.signalCode!==null) {stopped=true; return resolve();}
    stopped=true;
    child.once('exit',()=>resolve());
    child.kill('SIGINT');
    setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},3_000).unref?.();
  });
  t.after(stop);
  const pair=await phoneCall(port,'/pair',{method:'POST',body:{code}});
  assert.equal(pair.status,200,`本地配对应成功：${pair.text}`);
  return {port,token:pair.json.token};
}

// 每一条拒绝码对应的下一步必须能从提示里读出来。
const EXPECTED=[
  ['image_too_large','换一张或裁剪'],
  ['image_dimensions_invalid','换一张或裁剪'],
  ['unsupported_media_type','格式'],
  ['image_format_mismatch','换一张'],
  ['invalid_base64','重新选择'],
  ['invalid_request','重新选择'],
  ['stage_capacity_reached','稍后'],
];

test('图片上传被 Agent 拒绝时，手机拿到的是能照着做的提示而不是同一句通用文案',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'along-chat-image-refusal-'));
  writeFileSync(join(dir,'bridge-token'),BRIDGE_TOKEN,{mode:0o600});
  let refusal='image_too_large';
  const agent=await stubAlongAgent(()=>({status:400,body:{error:refusal}}));
  t.after(async()=>{await agent.close();rmSync(dir,{recursive:true,force:true});});
  const host=await spawnHost(t,{dir,agentPort:agent.port});
  const seen=new Set();
  for (const [code,needle] of EXPECTED) {
    refusal=code;
    const response=await phoneCall(host.port,'/chat/images/stage',{method:'POST',
      headers:{authorization:`Bearer ${host.token}`},
      body:{event_id:'evt-probe-1',workspace_version:0,media_type:'image/jpeg',data_base64:'AQID'}});
    assert.equal(response.status,400,`${code} 应按 400 透传`);
    const message=response.json?.error??'';
    assert.ok(message.includes(needle),`${code} 的提示要说出下一步（期望含「${needle}」），实际：${message}`);
    seen.add(message);
  }
  assert.ok(seen.size>=EXPECTED.length-1,'不同拒绝码不能都答成同一句');
  // 不认识的码仍给通用兜底，不把 Agent 的原文直接漏给手机。
  refusal='some_future_code';
  const fallback=await phoneCall(host.port,'/chat/images/stage',{method:'POST',
    headers:{authorization:`Bearer ${host.token}`},
    body:{event_id:'evt-probe-2',workspace_version:0,media_type:'image/jpeg',data_base64:'AQID'}});
  assert.equal(fallback.status,400);
  assert.equal(fallback.json?.error,'图片上传未完成','未知拒绝码走通用兜底');
  assert.equal(fallback.text.includes('some_future_code'),false,'不得把 Agent 的原始码漏给手机');
});

test('409 仍按工作区/图片已更换口径答复，不受拒绝码映射影响',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'along-chat-image-conflict-'));
  writeFileSync(join(dir,'bridge-token'),BRIDGE_TOKEN,{mode:0o600});
  const agent=await stubAlongAgent(()=>({status:409,body:{error:'conflict'}}));
  t.after(async()=>{await agent.close();rmSync(dir,{recursive:true,force:true});});
  const host=await spawnHost(t,{dir,agentPort:agent.port});
  const response=await phoneCall(host.port,'/chat/images/stage',{method:'POST',
    headers:{authorization:`Bearer ${host.token}`},
    body:{event_id:'evt-probe-3',workspace_version:0,media_type:'image/jpeg',data_base64:'AQID'}});
  assert.equal(response.status,409);
  assert.match(response.json?.error??'',/重新发送/);
});
