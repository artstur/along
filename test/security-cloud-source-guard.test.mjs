import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSourceJournal} from '../host/source-event-bridge.mjs';
import {createDeviceSourceGateway,DeviceSourceError} from '../host/device-source-gateway.mjs';
import {okxDataDigest} from '../host/okx-history.mjs';
import {history,fill,END} from './fixtures/okx-history.mjs';

// The cloud layout accepts normalized history under the existing device grant.
// Invalid payloads and corrupted records must still fail closed.
const NOW=Date.parse(END)+1000;
const SCOPE={userId:'u_deadbeef',deviceId:'d_deadbeef',goalId:'g_guard'};
const SUMMARY={tradingEquityUsd:125.5,assetCount:2,positionCount:1};
const USERS_JSON=JSON.stringify([{userId:'u_deadbeef',label:'配对测试用户'}])+'\n';  // pairing.mjs:21 的 userId 形态
// host/device-source-gateway.mjs:8-9 的错误文案与状态映射（验收标准点名的 400/503）
const STATUS={invalid_request:400,storage_unavailable:503};
const ERROR_TEXT={invalid_request:'设备数据请求无效。',storage_unavailable:'设备数据缓存暂不可用。'};

function fixture(t,{cloud=false}={}){
  const dir=mkdtempSync(join(tmpdir(),'along-cloud-source-guard-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const journal=createSourceJournal({dir:join(dir,'journal'),now:()=>NOW});
  // 生产布局：gateway 根 = <状态目录>/device-sources，父目录即状态目录
  const cache=join(dir,'device-sources');
  if(cloud)writeFileSync(join(dir,'users.json'),USERS_JSON,{mode:0o600});
  const make=()=>createDeviceSourceGateway({dir:cache,journal,now:()=>NOW});
  const gateway=make();
  const handle=(input,extra={})=>gateway.handle({...SCOPE,input:{provider:'okx',...input},...extra});
  let opens=0;
  const open=async(requestId='open_'+(++opens),expectedGrantId=undefined)=>handle({action:'open',requestId,expectedGrantId:expectedGrantId===undefined?(await handle({action:'context'})).currentGrantId:expectedGrantId});
  const publish=(grantId,extra={},context={})=>handle({action:'publish',grantId,eventId:'event_1',sequence:1,observedAt:new Date(NOW).toISOString(),permission:'read_only',summary:{...SUMMARY},...extra},context);
  const storedBytes=()=>{const name=readdirSync(cache).find(name=>name.endsWith('.json'));return name===undefined?null:readFileSync(join(cache,name),'utf8');};
  return {dir,cache,journal,gateway,make,handle,open,publish,storedBytes};
}

async function error(promise,code){
  await assert.rejects(promise,e=>{
    assert.ok(e instanceof DeviceSourceError,'错误是 DeviceSourceError');
    assert.equal(e.code,code,`错误码应为 ${code}（实测 ${e?.code}）`);
    assert.equal(e.status,STATUS[code],`HTTP 状态应为 ${STATUS[code]}（验收点名的 ${code}）`);
    assert.equal(e.message,ERROR_TEXT[code],'用户文案为既有固定文案');
    assert.doesNotMatch(e.message,/u_deadbeef|g_guard|\.json|BTC-LEAKMARK/,'错误信息不含用户/目标标识、文件路径或明细内容');
    return true;
  });
}

test('cloud rejects malformed and credential-bearing history before persisting or publishing a ready fact',async t=>{
  const f=fixture(t,{cloud:true}),{grantId}=await f.open();
  const before=f.storedBytes();
  const credentials=history({fills:[fill({apiKey:'fixture-credential'})]});
  for(const value of [null,{},[],42,'unexpected',credentials]){
    await error(f.publish(grantId,{history:value}),'invalid_request');
    assert.equal((await f.handle({action:'status'})).state,'pending');
    assert.equal(f.storedBytes(),before);
  }
  assert.equal(f.journal.outbox(SCOPE.userId).filter(event=>event.state==='ready').length,0);
});

test('cloud keeps summary-only clients compatible across restart',async t=>{
  const f=fixture(t,{cloud:true}),{grantId}=await f.open();
  assert.deepEqual(await f.publish(grantId),{event_id:'event_1',status:'accepted'});
  assert.equal((await f.handle({action:'status'})).state,'connected','连接照常到 connected');
  const stored=JSON.parse(f.storedBytes());
  assert.equal(Object.hasOwn(stored,'history'),false,'落盘记录无 history 键');
  assert.equal(Object.hasOwn(stored.metadata,'capabilities'),false,'metadata 无 capabilities 键');
  assert.deepEqual(stored.summary,SUMMARY,'三字段摘要照常持久化');
  assert.deepEqual(Object.keys(stored.summary).sort(),['assetCount','positionCount','tradingEquityUsd']);
  assert.equal(stored.metadata.digest,okxDataDigest(SUMMARY,undefined),'digest 恰为无 history 的摘要绑定');
  assert.equal(stored.metadata.state,'ready');assert.equal(stored.admission,'accepted');
  const snapshot=await f.gateway.sourceSnapshot(SCOPE);
  assert.deepEqual(snapshot.summary,SUMMARY);assert.equal(Object.hasOwn(snapshot,'history'),false);
  assert.equal(Object.hasOwn(snapshot.metadata,'capabilities'),false);
  assert.ok((await f.handle({action:'status'})).summary,'status 视图照常带摘要');
  assert.equal(f.journal.outbox(SCOPE.userId).filter(x=>x.state==='ready').length,1,'照常产生一个 ready 源事实');
  const reopened=f.make();
  assert.deepEqual((await reopened.sourceSnapshot(SCOPE)).summary,SUMMARY);
  assert.equal((await reopened.handle({...SCOPE,input:{provider:'okx',action:'status'}})).state,'connected');
});

test('cloud scopes persisted history to its device grant and reads it back after restart',async t=>{
  const f=fixture(t,{cloud:true}),{grantId}=await f.open();
  const detail=history();
  assert.deepEqual(await f.publish(grantId,{history:detail}),{event_id:'event_1',status:'accepted'});
  assert.deepEqual(await f.publish(grantId,{history:detail}),{event_id:'event_1',status:'duplicate'});
  const reopened=f.make();
  const stored=JSON.parse(f.storedBytes());
  assert.deepEqual(stored.metadata.capabilities,['trading_account_summary','trading_history']);
  assert.equal(stored.metadata.digest,okxDataDigest(SUMMARY,detail));
  assert.deepEqual((await reopened.sourceSnapshot(SCOPE)).history,detail);
  assert.equal(await reopened.sourceSnapshot({...SCOPE,deviceId:'d_other'}),null);
  assert.equal(await reopened.sourceSnapshot({...SCOPE,userId:'u_other'}),null);
  assert.equal((await f.publish(grantId,{history:detail},{deviceId:'d_other'})).status,'stale');
  assert.equal(Object.hasOwn(await f.handle({action:'status'}),'history'),false);
});

test('Mac Host can still collect and read both summaries and history',async t=>{
  const f=fixture(t);
  const first=await f.open();
  assert.deepEqual(await f.publish(first.grantId,{eventId:'plain_1'}),{event_id:'plain_1',status:'accepted'},'不带 history 的 publish 照常 accepted');
  const plain=JSON.parse(f.storedBytes());
  assert.equal(Object.hasOwn(plain,'history'),false);assert.equal(Object.hasOwn(plain.metadata,'capabilities'),false);
  const second=await f.open('open_hist');
  assert.deepEqual(await f.publish(second.grantId,{eventId:'hist_1',history:history()}),{event_id:'hist_1',status:'accepted'},'带 history 的 publish 照常 accepted（现状）');
  const stored=JSON.parse(f.storedBytes());
  assert.deepEqual(stored.history,history(),'history 原样持久化');
  assert.deepEqual(stored.metadata.capabilities,['trading_account_summary','trading_history'],'capabilities 照常含 trading_history');
  assert.equal(stored.metadata.digest,okxDataDigest(SUMMARY,history()),'digest 照常绑定 summary+history');
  assert.deepEqual((await f.gateway.sourceSnapshot(SCOPE)).history,history(),'快照照常返回 history');
  assert.equal(Object.hasOwn(await f.handle({action:'status'}),'history'),false,'status 视图照常无 history 键');
  const reopened=f.make();                             // 重启（仍无 users.json）后照常读
  assert.deepEqual((await reopened.sourceSnapshot(SCOPE)).history,history());
});

test('cloud rejects malformed or tampered history on disk',async t=>{
  const f=fixture(t,{cloud:true}),{grantId}=await f.open();
  await f.publish(grantId,{history:history()});
  const file=join(f.cache,readdirSync(f.cache).find(name=>name.endsWith('.json'))),good=f.storedBytes();
  const tamper=patch=>{writeFileSync(file,patch);chmodSync(file,0o600);};   // 保持 0600，保证拒收只来自 history 校验
  tamper(JSON.stringify({...JSON.parse(good),history:{version:1}}));
  await error(f.handle({action:'status'}),'storage_unavailable');
  await error(f.gateway.sourceSnapshot(SCOPE),'storage_unavailable');
  tamper(good);
  assert.deepEqual((await f.gateway.sourceSnapshot(SCOPE)).history,history(),'还原后照常读');
  tamper(JSON.stringify({...JSON.parse(good),history:history({fills:[fill({fee:'-0.2'})]})}));
  await error(f.gateway.sourceSnapshot(SCOPE),'storage_unavailable');
  tamper(JSON.stringify({...JSON.parse(good),history:null}));
  await error(f.handle({action:'status'}),'storage_unavailable');
});
