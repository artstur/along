import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {createBridge} from '../host/along-bridge.mjs';

// 聊天图片上传入口（ATS-216）在 Host 侧的三条边界：只有这条路径放宽请求体、代理到 Agent 的对应契约路径、
// 就绪能力 chatImages 只有在 Agent 明确声明时才透传（回退先撤能力，选图入口随之消失）。

const TOKEN='a'.repeat(64);
const identity={userId:'u_aaaa1111',deviceId:'d_aaaa1111'};
const hostSource=readFileSync(new URL('../host/agent-host.mjs',import.meta.url),'utf8');

test('Host 只在聊天图片路径放宽请求体，并代理到 Agent 的契约路径',()=>{
  const start=hostSource.indexOf("path==='/chat/images/stage'");
  assert.ok(start>0,'找不到聊天图片上传入口');
  const route=hostSource.slice(start,hostSource.indexOf("path==='/connection/status'",start));
  assert.match(route,/readJsonBody\(req,Math\.ceil\(1\.5\*1024\*1024\)\)/,'图片路径用 1.5 MiB 上限');
  assert.match(route,/bridge\.receipt\('\/along-source\/api\/chat\/images\/stage'/,'代理到 Agent 契约路径');
  assert.match(route,/identity:who/,'身份只能来自服务端绑定的配对会话');
  assert.equal(route.match(/requireCurrentBinding\(req,who\)/g)?.length,2,'上传前后都要复查绑定');
  // 普通事件入口的上限不变：图片字节不因此能混进事件。
  assert.match(hostSource,/async function body\(req\) \{ return readJsonBody\(req,32_000\); \}/);
});

test('就绪能力 chatImages 只在 Agent 声明时透传，撤掉能力即不再上报',async()=>{
  async function probe(body) {
    const server=createServer((req,res)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(body));});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try { return await createBridge({url:`http://127.0.0.1:${server.address().port}`,token:TOKEN}).readyStrict({identity,capabilities:true}); }
    finally { await new Promise(resolve=>server.close(resolve)); }
  }
  assert.deepEqual(await probe({service:'along-source',ready:true,workspaceReset:1,workspaceVersion:0,goalDelete:1,chatImages:1}),
    {workspaceReset:1,workspaceVersion:0,goalDelete:1,chatImages:1});
  assert.deepEqual(await probe({service:'along-source',ready:true,workspaceReset:1,workspaceVersion:0,goalDelete:1}),
    {workspaceReset:1,workspaceVersion:0,goalDelete:1});
});

test('连接状态把 chatImages 交给前端，未声明时前端不出现选图入口',()=>{
  const start=hostSource.indexOf("path==='/connection/status'");
  const route=hostSource.slice(start,hostSource.indexOf('if (req.method===\'POST\'&&newLinkPaths.has(path))',start));
  assert.match(route,/chatImages:capabilities\.chatImages/);
  const app=readFileSync(new URL('../web/app.mjs',import.meta.url),'utf8');
  // 入口现在是按钮（点开宫格菜单），能力门禁的写法不变。
  assert.match(app,/agentConnection\.chatImages===1\?`<button type="button" class="agent-image-pick"/,'选图入口受能力开关控制');
});
