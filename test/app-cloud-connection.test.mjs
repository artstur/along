import test from 'node:test';
import assert from 'node:assert/strict';
import {assembleEnvelope} from '../web/event-envelope.mjs';
import {installDomStub} from './dom-stub.mjs';

const HOST={baseURL:'https://along.example.com',token:'a'.repeat(64),bindingScopeId:'scope-cloud'};
const AGENT_KEY='along.agent.v1';
const EVENT_KEY='along.event-connection.v1';
const EVENT_STATUS={along:true,ready:true,eventProtocol:1,userId:'u_cloud'};
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
const picker=/select-runtime|选择 Agent 运行时/;

function start(storage,request,connection) {
  const dom=installDomStub({storage});
  document.visibilityState='visible';
  location.protocol='along:';
  window.AlongAgentBridge={request,...(connection?{connection}:{})};
  return dom;
}

test('the runtime picker is absent while the app opens and negotiates the cloud workspace',async()=>{
  let finishStatus;
  const dom=start({[AGENT_KEY]:JSON.stringify(HOST)},async ({path})=>{
    if (path==='/connection/status') return new Promise(resolve=>{finishStatus=resolve;});
    if (path==='/sync') return {items:[]};
    throw Error(path);
  });
  await import('../web/app.mjs?cloud-without-runtime-picker');
  assert.match(dom.app.innerHTML,/当前目标/);
  const home=picker.test(dom.app.innerHTML);
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/正在验证 Along 服务|正在检查连接/);
  const pendingChat=picker.test(dom.app.innerHTML);
  assert.ok(finishStatus);
  finishStatus(EVENT_STATUS);
  await settle();
  assert.match(dom.app.innerHTML,/说说你想做什么/);
  assert.deepEqual({home,pendingChat,eventChat:picker.test(dom.app.innerHTML)},
    {home:false,pendingChat:false,eventChat:false});
});

test('the retired Host protocol cannot run goals or tasks even with a saved runtime',async()=>{
  const requests=[];
  const dom=start({[AGENT_KEY]:JSON.stringify(HOST),'along.agent-runtime.v1':'kimi-code-swarm'},
    async input=>{
      requests.push(input);
      if (input.path==='/connection/status') return {along:true,ready:true,runtime:'kimi-code-swarm'};
      throw Error(input.path);
    });
  await import('../web/app.mjs?old-protocol');
  await settle();
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/Along 服务版本不兼容/);
  assert.doesNotMatch(dom.app.innerHTML,/id="agent-form"/);
  await dom.submit();
  await dom.click({action:'open-task',taskId:'primary'});
  await dom.tick(3000);
  assert.deepEqual(requests.map(({path,body})=>({path,body})),[{path:'/connection/status',body:{}}]);
  assert.equal(dom.storage.get(EVENT_KEY),null);
  assert.deepEqual(JSON.parse(dom.storage.get(AGENT_KEY)),HOST);
});

test('a cloud pair saves the native binding and switches from setup to event chat',async()=>{
  const requests=[];
  const dom=start({},async input=>{
    requests.push(input);
    if (input.path==='/pair') return {token:HOST.token,eventProtocol:1};
    if (input.path==='/connection/status') return EVENT_STATUS;
    if (input.path==='/sync') return {items:[]};
    throw Error(input.path);
  },async (action,value)=>{
    if (action==='load') return null;
    assert.deepEqual(value,{baseURL:HOST.baseURL,token:HOST.token});
    return HOST;
  });
  await import('../web/app.mjs?cloud-pair-event');
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/id="pair-form"/);
  await dom.submitForm('pair-form',{baseURL:HOST.baseURL,code:'12345678'});
  assert.deepEqual(JSON.parse(dom.storage.get(AGENT_KEY)),HOST);
  assert.deepEqual(JSON.parse(dom.storage.get(EVENT_KEY)),{
    bindingScopeId:HOST.bindingScopeId,userId:EVENT_STATUS.userId,bindingOrigin:'https://along.example.com:443',
  });
  assert.equal(requests[0].token,'','no bearer goes to the pairing endpoint');
  assert.ok(requests.some(input=>input.path==='/sync'&&input.token===HOST.token));
  assert.match(dom.app.innerHTML,/id="agent-form"/);
});

test('re-pairing to a service with the retired protocol preserves the current binding',async()=>{
  const oldest={baseURL:'https://old.example.com',token:'d'.repeat(64)};
  const saves=[],statusTokens=[];
  const dom=start({[AGENT_KEY]:JSON.stringify(HOST)},async ({path,token})=>{
    if (path==='/pair') return {token:oldest.token};
    if (path==='/connection/status') {
      statusTokens.push(token);return EVENT_STATUS;
    }
    if (path==='/sync') return {items:[]};
    throw Error(path);
  },async (action,value)=>{
    if (action==='load') return HOST;
    saves.push(value);
    return value;
  });
  await import('../web/app.mjs?event-repair-retired-host');
  await settle();
  await dom.click({action:'open-settings'});
  await dom.submitForm('pair-form',{baseURL:oldest.baseURL,code:'12345678'});
  assert.deepEqual(saves,[]);
  assert.deepEqual(statusTokens,[HOST.token]);
  assert.deepEqual(JSON.parse(dom.storage.get(AGENT_KEY)),HOST);
  assert.equal(JSON.parse(dom.storage.get(EVENT_KEY)).userId,'u_cloud');
  assert.match(document.querySelector('#toast').textContent,/Along 服务版本不兼容/);
});

test('failed re-pairing keeps the original workspace, and an old sync cannot overwrite a successful re-pair',async()=>{
  const next={baseURL:'https://next.example.com',token:'b'.repeat(64),bindingScopeId:'scope-next'};
  let stage='code',finishOldSync;
  const calls=[];
  const dom=start({[AGENT_KEY]:JSON.stringify(HOST)},async input=>{
    calls.push(input);
    switch (input.path) {
      case '/pair':
        if (stage==='code') throw Error('连接码无效');
        return {token:next.token,eventProtocol:1};
      case '/connection/status':
        return {...EVENT_STATUS,userId:input.token===HOST.token?'u_cloud':'u_next'};
      case '/sync':
        if (input.token===HOST.token&&stage==='save') return new Promise(resolve=>{finishOldSync=resolve;});
        return {items:[]};
      default:
        throw Error(input.path);
    }
  },async (action,value)=>{
    if (action==='load') return HOST;
    if (stage==='save') throw Error('Keychain 写入失败');
    return {...value,bindingScopeId:next.bindingScopeId};
  });
  await import('../web/app.mjs?event-repair-failures');
  await settle();
  await dom.click({action:'open-settings'});
  const pair=()=>dom.submitForm('pair-form',{baseURL:next.baseURL,code:'12345678'});
  const saved=key=>JSON.parse(dom.storage.get(key));
  await pair();
  assert.deepEqual(saved(AGENT_KEY),HOST);
  assert.equal(saved(EVENT_KEY).userId,'u_cloud');
  stage='save';
  await pair();
  assert.deepEqual(saved(AGENT_KEY),HOST);
  assert.equal(saved(EVENT_KEY).userId,'u_cloud');
  await dom.tick(3000);
  assert.ok(finishOldSync);
  stage='success';
  await pair();
  finishOldSync({items:[{seq:1,userId:'u_cloud',kind:'message',payload:{
    conversation_id:'original',message:{id:'m_old',eventId:'old',direction:'outbound',role:'assistant',text:'旧连接迟到答复',seq:1},
  }}]});
  await settle();
  await dom.click({action:'settings-back'});
  assert.deepEqual(saved(AGENT_KEY),next);
  assert.equal(saved(EVENT_KEY).userId,'u_next');
  assert.ok(calls.some(call=>call.path==='/sync'&&call.token===next.token));
  assert.ok(!calls.some(call=>call.path==='/sync/ack'&&call.token===HOST.token));
  assert.doesNotMatch(dom.app.innerHTML,/旧连接迟到答复/);
});

test('the app ignores retired local goals and conversations without mutating their data',async()=>{
  const key='custom:stored';
  const storage={
    'along.goal-custom.v1':JSON.stringify({[key]:{title:'本机已存目标甲',task:'本机任务甲'}}),
    'along.goal-conversations.v1':JSON.stringify({[key]:[{role:'user',text:'本机原话'}]}),
  };
  const calls=[];
  const dom=start(storage,async ({path})=>{calls.push(path);throw Error(path);});
  await import('../web/app.mjs?retired-local-goals');
  await dom.click({action:'new-goal'});
  assert.match(dom.app.innerHTML,/id="pair-form"/);
  assert.doesNotMatch(dom.app.innerHTML,/本机已存目标甲|本机任务甲|本机原话|accept-goal|edit-goal/);
  assert.deepEqual(calls,[]);
  for (const [slot,value] of Object.entries(storage)) assert.equal(dom.storage.get(slot),value);
});

for (const [label,status] of [['current',EVENT_STATUS],['retired',{along:true,ready:true}]]) {
  test(`the cold workspace waits for ${label} status before sending its durable event`,async()=>{
    const pendingKey=`along.events.pending.v1:${EVENT_STATUS.userId}`;
    const assembled=assembleEnvelope({event_id:'original-event',event_type:'along.user_message',timezone:'UTC',
      occurred_at:'2026-11-29T01:00:00Z',payload:{event_type:'along.user_message',text:'离线期间的原话'}});
    assert.equal(assembled.ok,true);
    const pending=JSON.stringify([{event_id:'original-event',envelope:assembled.envelope}]);
    const storage={[AGENT_KEY]:JSON.stringify(HOST),[EVENT_KEY]:JSON.stringify({
      bindingScopeId:HOST.bindingScopeId,bindingOrigin:'https://along.example.com:443',userId:EVENT_STATUS.userId,
    }),[pendingKey]:pending,[`along.event-workspace.v1:${EVENT_STATUS.userId}`]:JSON.stringify({
      version:1,userId:EVENT_STATUS.userId,cursor:0,activeGoalId:null,conversationId:'original-event',composing:true,goals:{},drafts:{},
      messages:{'original-event':{eventId:'original-event',role:'user',conversationId:'original-event',text:'离线期间的原话',status:'pending'}},
    })};
    let resolveStatus;
    const requests=[];
    const dom=start(storage,async input=>{
      requests.push(input);
      if(input.path==='/connection/status') return new Promise(resolve=>{resolveStatus=resolve;});
      if(input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
      if(input.path==='/sync') return {items:[]};
      throw Error(input.path);
    });
    await import(`../web/app.mjs?cold-protocol=${label}`);
    await settle();
    await dom.tick(3000);await settle();
    assert.deepEqual(requests.map(input=>input.path),['/connection/status']);
    assert.equal(dom.storage.get(pendingKey),pending);
    assert.match(dom.app.innerHTML,/离线期间的原话[\s\S]*待同步/);
    assert.doesNotMatch(dom.app.innerHTML,/Agent 正在回复/);
    resolveStatus(status);await settle();
    await dom.tick(3000);await settle();
    const delivered=requests.filter(input=>input.path==='/events');
    if(label==='current') {
      assert.deepEqual(delivered.map(input=>input.body),[assembled.envelope]);
      assert.equal(dom.storage.get(pendingKey),'[]');
    } else {
      assert.deepEqual(requests.map(input=>input.path),['/connection/status']);
      assert.equal(dom.storage.get(pendingKey),pending);
    }
  });
}
