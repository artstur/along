import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';
import {pendingEvents} from '../web/agent-client.mjs';

// 图片（ATS-216）与语音（ATS-217）改的是同一个输入框：合并后必须能同一次发送提交。
// 语音只追加文字草稿，不碰图片的选图、预览与移除状态；反过来图片流程也不改写语音会话。

const AGENT_KEY='along.agent.v1';
const EVENT_KEY='along.event-connection.v1';
const HOST='https://along.example.com';
const ORIGIN='https://along.example.com:443';
const UID='u_12345678';
const GOAL='g_one';
const settle=async()=>{for(let i=0;i<40;i++)await new Promise(r=>setImmediate(r));};
let serial=0;

function goalItem(seq) {
  return {seq,userId:UID,kind:'goal_updated',goalId:GOAL,payload:{snapshot:{
    goal:{id:GOAL,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:GOAL,revision:1,status:'active',title:'目标一'},tasks:[],
  }}};
}

// 浏览器侧解码/编码替身：编码出的字节取自 drawImage 收到的位图标记。
function installImageStubs() {
  globalThis.createImageBitmap=async file=>({width:40,height:30,marker:file.marker,close(){}});
  globalThis.document.createElement=()=>{
    let marker=0;
    return {width:0,height:0,
      getContext:()=>({drawImage(source){marker=source?.marker??0;}}),
      toBlob:resolve=>resolve(new Blob([new Uint8Array([marker])]))};
  };
}

async function app() {
  const dom=installDomStub({storage:{
    [AGENT_KEY]:JSON.stringify({baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}),
    [EVENT_KEY]:JSON.stringify({bindingScopeId:'scope-1',userId:UID,bindingOrigin:ORIGIN}),
  }});
  installImageStubs();
  const calls=[],voiceCalls=[];
  globalThis.window.AlongAgentBridge={
    connection:async action=>action==='load'
      ?{baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}:{},
    request:async input=>{
      calls.push(input);
      if (input.path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID,chatImages:1};
      if (input.path==='/sync') return {workspace:{version:0,afterSeq:0},items:input.body.after_seq<1?[goalItem(1)]:[]};
      if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
      if (input.path==='/chat/images/stage') return {attachment_id:'img_1',expires_at:'2026-12-05T09:00:00Z'};
      if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
      if (input.path==='/profile') return {nickname:null,revision:0};
      return {};
    },
    notification:async()=>({scheduled:true}),
  };
  globalThis.window.AlongSpeechBridge={
    start:sessionId=>voiceCalls.push({action:'start',sessionId}),
    stop:sessionId=>voiceCalls.push({action:'stop',sessionId}),
    cancel:sessionId=>voiceCalls.push({action:'cancel',sessionId}),
    openSettings:()=>voiceCalls.push({action:'openSettings'}),
  };
  await import('../web/app.mjs?voice-image-combo='+ ++serial);
  await settle();
  // 输入框按真实接口读 value 与草稿作用域：语音追加与选图默认文字都要落在同一个节点上。
  const textarea={value:'',dataset:{},selectionStart:0,selectionEnd:0,style:{},focus(){},setSelectionRange(){},
    matches:selector=>selector==='#agent-form textarea'};
  const query=dom.app.querySelector.bind(dom.app);
  dom.app.querySelector=selector=>selector==='#agent-form textarea'?textarea:query(selector);
  const pick=marker=>{
    const file=new Blob([new Uint8Array([marker])],{type:'image/jpeg'});
    file.marker=marker;
    return dom.app.dispatch('change',{target:{matches:selector=>selector==='#agent-image-input',files:[file],value:''}});
  };
  const type=value=>{textarea.value=value;return dom.app.dispatch('input',{target:textarea});};
  // 进入聊天后把真实渲染出的草稿作用域挂到输入框上，语音的「同会话」判定才和浏览器一致。
  const enterChat=async()=>{await dom.click({action:'event-chat'});textarea.dataset.draftScope=dom.app.innerHTML.match(/data-draft-scope="([^"]*)"/)?.[1];};
  const speech=payload=>dom.fireWindow('along-speech',{detail:payload});
  return {...dom,calls,voiceCalls,textarea,pick,type,speech,enterChat};
}

test('图片加转写文字走同一次发送：一次上传、一次入队，文字含转写',async()=>{
  const dom=await app();
  await dom.enterChat();
  await dom.type('补充：');
  await dom.pick(7);
  assert.match(dom.app.innerHTML,/agent-image-preview/,'选图后要有预览');
  await dom.click({action:'voice-start'});
  const started=dom.voiceCalls.find(call=>call.action==='start');
  assert.ok(started);
  await dom.speech({sessionId:started.sessionId,state:'done',text:'下雨时就在家走十五分钟'});
  // 转写只进草稿：不自动发送，也不动图片预览。
  assert.equal(dom.calls.filter(call=>call.path==='/events').length,0,'转写不能自动发送');
  assert.match(dom.app.innerHTML,/agent-image-preview/,'语音不能清掉图片预览');
  assert.match(dom.app.innerHTML,/data-action="agent-image-remove"/,'移除入口仍在');
  await dom.submitForm('agent-form',{message:dom.textarea.value});
  await settle();
  const staged=dom.calls.filter(call=>call.path==='/chat/images/stage');
  assert.equal(staged.length,1,'只上传一次图片');
  // 事件先入本机待发队列，随后的同步才把它发出去：两条路径合起来必须正好一条消息。
  const envelopes=[...dom.calls.filter(call=>call.path==='/events').map(call=>call.body),
    ...pendingEvents({userId:UID,storageScope:UID}).map(item=>item.envelope)];
  assert.equal(envelopes.length,1,'同一次发送只产生一条消息');
  assert.equal(envelopes[0].payload.text,'补充：下雨时就在家走十五分钟','发送的文字要是手打加转写的最新草稿');
  assert.equal(envelopes[0].payload.attachment_id,'img_1','同一条消息带上图片引用');
  assert.equal(JSON.stringify(envelopes[0]).includes('data_base64'),false,'消息里不能有图片字节');
});

test('语音失败不影响已选图片，移除图片不影响文字草稿',async()=>{
  const dom=await app();
  await dom.enterChat();
  await dom.type('原有草稿');
  await dom.pick(3);
  await dom.click({action:'voice-start'});
  const started=dom.voiceCalls.find(call=>call.action==='start');
  await dom.speech({sessionId:started.sessionId,state:'error',code:'timeout'});
  assert.match(dom.app.innerHTML,/agent-image-preview/,'语音失败要保留已选图片');
  assert.equal(dom.textarea.value,'原有草稿','语音失败不改写草稿');
  await dom.click({action:'agent-image-remove'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-image-preview/,'移除只清图片');
  assert.equal(dom.textarea.value,'原有草稿','移除图片不改文字草稿');
  await dom.submitForm('agent-form',{message:dom.textarea.value});
  await settle();
  const envelopes=[...dom.calls.filter(call=>call.path==='/events').map(call=>call.body),
    ...pendingEvents({userId:UID,storageScope:UID}).map(item=>item.envelope)];
  assert.equal(envelopes.length,1,'只发一条纯文本');
  assert.equal(envelopes[0].payload.attachment_id,undefined,'移除后就是纯文本');
  assert.equal(envelopes[0].payload.text,'原有草稿');
  assert.equal(dom.calls.some(call=>call.path==='/chat/images/stage'),false,'移除后不再上传');
});
