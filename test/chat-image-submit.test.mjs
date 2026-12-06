import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';
import {createEventWorkspace} from '../web/event-workspace.mjs';
import {pendingEvents} from '../web/agent-client.mjs';

// 带图发送（ATS-216）：先按候选 event_id 上传图片，拿到引用后才入队；上传失败时消息不入队。
// 图片字节只在上传请求里出现，不进 localStorage 的待发队列，也不进事件信封。

const config={userId:'u_image',baseURL:'https://localhost:4176',fingerprint:'a'.repeat(64),token:'b'.repeat(64)};
const image={mediaType:'image/jpeg',dataBase64:'AQID',bytes:3,width:4,height:3};

function setup(handler) {
  installDomStub();
  const calls=[];
  window.AlongAgentBridge={request:async input=>{calls.push(input);return handler(input,calls);}};
  return {calls,workspace:createEventWorkspace({config})};
}
const syncPage={workspace:{version:0,afterSeq:0},items:[]};

test('带图发送先上传再入队，事件只带引用，队列里没有图片字节',async()=>{
  const {calls,workspace}=setup(input=>{
    if (input.path==='/chat/images/stage') return {attachment_id:'img_server_1',expires_at:'2026-12-05T09:00:00Z'};
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    return syncPage;
  });
  const eventId=await workspace.submit('看看这张图',image);
  const stage=calls.find(call=>call.path==='/chat/images/stage');
  assert.ok(stage,'没有上传图片');
  assert.equal(stage.body.event_id,eventId);
  assert.equal(stage.body.media_type,'image/jpeg');
  assert.equal(stage.body.data_base64,'AQID');
  const queued=pendingEvents(config);
  assert.equal(queued.length,1);
  assert.equal(queued[0].event_id,eventId);
  assert.equal(queued[0].envelope.payload.attachment_id,'img_server_1');
  assert.equal(queued[0].envelope.payload.text,'看看这张图');
  assert.equal(JSON.stringify(queued[0].envelope).includes('AQID'),false,'图片字节不得进入待发队列');
  assert.equal(JSON.stringify(queued[0].envelope).includes('data_base64'),false);
  assert.equal(workspace.view().messages.find(m=>m.eventId===eventId)?.hasImage,true);
});

test('上传失败时消息不入队，并给出可读提示',async()=>{
  const {calls,workspace}=setup(input=>{
    if (input.path==='/chat/images/stage') throw Error('Along 服务暂不可用');
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    return syncPage;
  });
  await assert.rejects(workspace.submit('看看这张图',image),/暂不可用/);
  assert.equal(pendingEvents(config).length,0);
  assert.equal(calls.some(call=>call.path==='/events'),false,'上传失败不得继续入队事件');
});

test('上传回执缺引用时同样不入队，并且要让调用方知道这次没发出去',async()=>{
  const {calls,workspace}=setup(input=>{
    if (input.path==='/chat/images/stage') return {expires_at:'2026-12-05T09:00:00Z'};
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    return syncPage;
  });
  // 静默返回会让调用方当作发送成功：输入区被清空、图片被丢弃，用户的话和图一起没了。
  await assert.rejects(workspace.submit('看看这张图',image),/图片上传未完成/);
  assert.equal(pendingEvents(config).length,0);
  assert.equal(calls.some(call=>call.path==='/events'),false,'没有图片引用就不得入队事件');
});

test('纯文本发送不上传图片，行为与改动前一致',async()=>{
  const {calls,workspace}=setup(input=>{
    if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
    return syncPage;
  });
  const eventId=await workspace.submit('只发文字');
  assert.equal(calls.some(call=>call.path==='/chat/images/stage'),false);
  const queued=pendingEvents(config);
  assert.equal(queued.length,1);
  assert.equal(queued[0].envelope.payload.attachment_id,undefined);
  assert.equal(workspace.view().messages.find(m=>m.eventId===eventId)?.hasImage,undefined);
});

test('同步回来的历史消息带图片标记，不带引用与字节',async()=>{
  const message={id:'msg:u_image:e1',eventId:'e1',role:'user',direction:'inbound',seq:1,
    text:'看看这张图',audience:'conversation',occurredAt:'2026-12-05T08:00:00Z',createdAt:'2026-12-05T08:00:01Z'};
  const {workspace}=setup(input=>{
    if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
    return {workspace:{version:0,afterSeq:0},items:[{seq:1,userId:config.userId,kind:'message',messageId:message.id,
      payload:{message,has_image:true}}]};
  });
  await workspace.sync();
  const stored=workspace.view().messages.find(m=>m.eventId==='e1');
  assert.equal(stored.hasImage,true);
  assert.equal(JSON.stringify(stored).includes('img_'),false,'同步不得下发图片引用');
});
