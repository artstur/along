import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-local-test',token:'b'.repeat(64)};
const settle=()=>new Promise(resolve=>setTimeout(resolve,30));

function installEventBridge(state={syncItems:[]}) {
  const requests=[];
  window.AlongAgentBridge={request:async input=>{
    requests.push(input);
    if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:'u_app_b'};
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync')return {items:state.syncItems.filter(item=>item.seq>input.body.after_seq)};
    if(input.path==='/sync/ack')return {acked:input.body.seqs.length};
    throw Error(`Unexpected old endpoint: ${input.path}`);
  }};
  return requests;
}

// 原生语音桥替身：只记录网页发来的动作，结果由测试用 along-speech 事件送回。
function installSpeechBridge() {
  const calls=[];
  window.AlongSpeechBridge={
    start:sessionId=>calls.push({action:'start',sessionId}),
    stop:sessionId=>calls.push({action:'stop',sessionId}),
    cancel:sessionId=>calls.push({action:'cancel',sessionId}),
    openSettings:()=>calls.push({action:'openSettings'}),
  };
  return calls;
}

function boundSeed() {
  return {'along.agent.v1':JSON.stringify(config),'along.event-connection.v1':JSON.stringify({
    userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176',
  })};
}
function savedEventWorkspace() {
  const goal={id:'g_saved',domain:'custom',status:'active',revision:1,title:'已设定的目标',metric:null,context:[],
    tasks:[{id:'t_saved',goalId:'g_saved',status:'open',content:'已设定的任务',revision:1}]};
  return JSON.stringify({version:1,userId:'u_app_b',cursor:1,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}});
}
const seed=()=>{const value=boundSeed();value['along.event-workspace.v1:u_app_b']=savedEventWorkspace();return value;};
const drafts=dom=>JSON.parse(dom.storage.get('along.event-workspace.v1:u_app_b')).drafts??{};
const type=dom=>dom.app.dispatch('input',{target:{matches:selector=>selector==='#agent-form textarea',value:'',style:{},scrollHeight:48}});
const typeText=(dom,value)=>dom.app.dispatch('input',{target:{matches:selector=>selector==='#agent-form textarea',value,style:{},scrollHeight:48}});
const speech=(dom,payload)=>dom.fireWindow('along-speech',{detail:payload});

// 与 event-workspace-app.test.mjs 相同：每次重画都重建输入框，.value 与作用域来自真实 HTML。
function trackTextarea(dom) {
  let html=dom.app.innerHTML,input=null;
  const query=dom.app.querySelector.bind(dom.app);
  Object.defineProperty(dom.app,'innerHTML',{get:()=>html,set:value=>{
    html=value;
    const match=html.match(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/);
    input=match?{value:match[2],dataset:{draftScope:match[1].match(/data-draft-scope="([^"]*)"/)?.[1]},
      style:{},scrollHeight:48,selectionStart:0,selectionEnd:0,matches:selector=>selector==='#agent-form textarea',
      focus(){document.activeElement=this;},setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}}:null;
  }});
  dom.app.querySelector=selector=>selector==='#agent-form textarea'?input:query(selector);
  return ()=>input;
}

test('没有原生语音桥时输入框不出现麦克风（网页演示页）',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  installEventBridge();
  await import(`../web/app.mjs?voice-absent=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/agent-composer/);
  assert.doesNotMatch(dom.app.innerHTML,/agent-mic|voice-bar|voice-start/,'没有原生桥就不能有麦克风入口');
});

test('录音成功后只把文字追加到草稿：不自动发送，重复终态与旧回调都被丢掉',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  const requests=installEventBridge(),calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-happy=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/data-action="voice-start"/,'有原生桥才渲染麦克风');
  await typeText(dom,'补充：');
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  assert.ok(started,'点麦克风要通知原生开始');
  assert.match(dom.app.innerHTML,/正在等待麦克风与语音识别权限/);
  await speech(dom,{sessionId:started.sessionId,state:'listening'});
  assert.match(dom.app.innerHTML,/data-action="voice-stop"/,'录音中提供停止');
  assert.match(dom.app.innerHTML,/data-action="voice-cancel"/,'录音中提供取消');
  assert.match(dom.app.innerHTML,/正在录音/);
  // 录音期间用户仍可打字：结果要接到「此刻」的草稿后面。
  await typeText(dom,'补充：再补一句');
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'下雨时就在家走十五分钟'});
  assert.equal(drafts(dom)['goal:g_saved'],'补充：再补一句下雨时就在家走十五分钟');
  assert.equal(requests.filter(item=>item.path==='/events').length,0,'转写只进草稿，不能自动发送');
  assert.doesNotMatch(dom.app.innerHTML,/voice-bar/,'终态之后录音指示要结束');
  // 重复终态：同一个 session 的第二次成功不能把文字再追加一遍。
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'重复的终态'});
  assert.equal(drafts(dom)['goal:g_saved'],'补充：再补一句下雨时就在家走十五分钟');
  // 形状不对的回调同样不认。
  await speech(dom,{sessionId:started.sessionId,state:'done'});
  assert.equal(drafts(dom)['goal:g_saved'],'补充：再补一句下雨时就在家走十五分钟');
});

test('换目标后迟到的转写不会落到新会话，原会话也不再认它',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  installEventBridge();const calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-stale=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:''});
  assert.ok(calls.some(call=>call.action==='cancel'&&call.sessionId===started.sessionId),'离开原会话要通知原生取消');
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'迟到的转写'});
  assert.equal(drafts(dom)['conversation:new'],undefined,'新会话的草稿不能被旧录音改写');
  assert.equal(drafts(dom)['goal:g_saved'],undefined,'旧会话的草稿也不能被迟到的结果改写');
  // 切回原目标也忽略旧回调。
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:'g_saved'});
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'更迟到的转写'});
  assert.equal(drafts(dom)['goal:g_saved'],undefined);
});

test('用户先手动发送：本次录音立刻作废，迟到的转写不会再发出去',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  const requests=installEventBridge(),calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-manual-send=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  await dom.submitForm('agent-form',{message:'手打的一句'});await settle();
  assert.ok(calls.some(call=>call.action==='cancel'&&call.sessionId===started.sessionId));
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'迟到的转写'});
  await settle();
  assert.deepEqual(requests.filter(item=>item.path==='/events').map(item=>item.body.payload.text),['手打的一句'],'只能发出用户手打的那一条');
});

test('超限时保留草稿原文并提示先缩短',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  installEventBridge();const calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-overflow=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  const full='字'.repeat(800);
  await typeText(dom,full);
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'再加一句'});
  assert.equal(drafts(dom)['goal:g_saved'],full,'超限不能改写草稿');
  assert.match(document.querySelector('#toast').textContent,/请先缩短/);
});

test('权限被拒时保留草稿并给出「打开设置」入口',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  installEventBridge();const calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-denied=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await typeText(dom,'原来的草稿');
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  await speech(dom,{sessionId:started.sessionId,state:'error',code:'microphone_denied'});
  assert.equal(drafts(dom)['goal:g_saved'],'原来的草稿','失败路径保留原草稿');
  assert.match(document.querySelector('#toast').textContent,/麦克风权限/);
  assert.match(dom.app.innerHTML,/data-action="voice-open-settings"/);
  await dom.click({action:'voice-open-settings'});
  assert.ok(calls.some(call=>call.action==='openSettings'));
  // 取消不发提示，也不改草稿。
  await dom.click({action:'voice-start'});
  const second=calls.filter(call=>call.action==='start').at(-1);
  await speech(dom,{sessionId:second.sessionId,state:'cancelled',code:'interrupted'});
  assert.equal(drafts(dom)['goal:g_saved'],'原来的草稿');
});

test('中文选词期间到达的转写等候选提交后才追加',async()=>{
  const dom=installDomStub({storage:seed()}),editor=trackTextarea(dom);
  document.visibilityState='visible';
  installEventBridge();const calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-composition=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  const original=editor();original.focus();
  await dom.app.dispatch('compositionstart',{target:original});
  original.value='ni';
  await dom.app.dispatch('input',{target:original});
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'散步二十分钟'});
  await settle();
  assert.equal(editor().value,'ni','选词期间不能把转写写进输入框');
  original.value='你';
  await dom.app.dispatch('compositionend',{target:original});
  await dom.app.dispatch('input',{target:original});
  await settle();
  assert.equal(editor().value,'你散步二十分钟','候选提交后追加到最新草稿');
  assert.equal(drafts(dom)['goal:g_saved'],'你散步二十分钟');
});

test('取消录音不写入草稿，也不影响继续打字',async()=>{
  const dom=installDomStub({storage:seed()});
  document.visibilityState='visible';
  installEventBridge();const calls=installSpeechBridge();
  await import(`../web/app.mjs?voice-cancel=${Date.now()}`);await settle();
  await dom.click({action:'event-chat'});
  await typeText(dom,'原有草稿');
  await dom.click({action:'voice-start'});
  const started=calls.find(call=>call.action==='start');
  await speech(dom,{sessionId:started.sessionId,state:'listening'});
  await dom.click({action:'voice-cancel'});
  assert.ok(calls.some(call=>call.action==='cancel'&&call.sessionId===started.sessionId));
  assert.doesNotMatch(dom.app.innerHTML,/voice-bar/,'取消后录音指示要结束');
  await speech(dom,{sessionId:started.sessionId,state:'done',text:'取消之后的迟到结果'});
  assert.equal(drafts(dom)['goal:g_saved'],'原有草稿');
  await typeText(dom,'原有草稿继续打字');
  assert.equal(drafts(dom)['goal:g_saved'],'原有草稿继续打字');
});
