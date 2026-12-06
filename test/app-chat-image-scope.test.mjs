import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

// 选中的聊天图片只属于它被选中时的那个会话（ATS-216 复核）：
//   - 换目标后旧图不得再出现在输入区，也不得被上传到新目标；
//   - 重新配对（换绑）后旧图必须作废，不得被上传到新绑定的账号；
//   - 连选两张时，先发起的那张转码回来不得覆盖后选的那张。

const AGENT_KEY='along.agent.v1';
const EVENT_KEY='along.event-connection.v1';
const HOST='https://along.example.com';
const ORIGIN='https://along.example.com:443';
const UID='u_12345678';
const GOAL_A='g_one',GOAL_B='g_two';

const settle=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r));};
let serial=0;

function goalItem(seq,id,title) {
  return {seq,userId:UID,kind:'goal_updated',goalId:id,payload:{snapshot:{
    goal:{id,domain:'custom',status:'active',currentRevision:1},
    revision:{goalId:id,revision:1,status:'active',title},tasks:[],
  }}};
}

// 浏览器侧解码/编码替身：编码出的字节取自 drawImage 收到的位图标记，
// 所以上传的 data_base64 能认出到底是哪一张图。
function installImageStubs(decodeGate=async()=>{}) {
  globalThis.createImageBitmap=async file=>{
    await decodeGate(file);
    return {width:40,height:30,marker:file.marker,close(){}};
  };
  globalThis.document.createElement=()=>{
    let marker=0;
    return {
      width:0,height:0,
      getContext:()=>({drawImage(source){marker=source?.marker??0;}}),
      toBlob:resolve=>resolve(new Blob([new Uint8Array([marker])])),
    };
  };
}

async function app({decodeGate,stage}={}) {
  const dom=installDomStub({storage:{
    [AGENT_KEY]:JSON.stringify({baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}),
    [EVENT_KEY]:JSON.stringify({bindingScopeId:'scope-1',userId:UID,bindingOrigin:ORIGIN}),
  }});
  installImageStubs(decodeGate);
  const calls=[];
  globalThis.window.AlongAgentBridge={
    connection:async (action,value)=>action==='load'
      ?{baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}
      :{...value,bindingScopeId:'scope-2'},
    request:async input=>{
      calls.push(input);
      if (input.path==='/pair') return {token:'c'.repeat(64),eventProtocol:1};
      if (input.path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID,chatImages:1};
      if (input.path==='/sync') return {workspace:{version:0,afterSeq:0},
        items:input.body.after_seq<1?[goalItem(1,GOAL_A,'目标一'),goalItem(2,GOAL_B,'目标二')]:[]};
      if (input.path==='/sync/ack') return {acked:input.body.seqs.length};
      if (input.path==='/chat/images/stage') return stage?stage():{attachment_id:'img_1',expires_at:'2026-12-05T09:00:00Z'};
      if (input.path==='/events') return {status:'accepted',event_id:input.body.event_id};
      if (input.path==='/profile') return {nickname:null,revision:0};
      return {};
    },
    notification:async()=>({scheduled:true}),
  };
  await import('../web/app.mjs?chat-image-scope='+ ++serial);
  await settle();
  // 桩里的 querySelector 只给一个空元素；输入区要按真实 textarea 的接口读 value。
  const textarea={value:'',dataset:{},selectionStart:0,selectionEnd:0,style:{},focus(){},setSelectionRange(){}};
  const query=dom.app.querySelector.bind(dom.app);
  dom.app.querySelector=selector=>selector==='#agent-form textarea'?textarea:query(selector);
  const pick=marker=>{
    const file=new Blob([new Uint8Array([marker])],{type:'image/jpeg'});
    file.marker=marker;
    return dom.app.dispatch('change',{target:{matches:selector=>selector==='#agent-image-input',files:[file],value:''}});
  };
  // 提交时消息取自输入框本身：成功路径会清空它，失败路径必须原样留着。
  const send=()=>dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message:textarea.value},querySelector:()=>null,reset(){},setAttribute(){}},preventDefault(){}});
  return {...dom,calls,pick,textarea,send};
}

test('换目标后旧图不再出现在输入区，也不会被上传到新目标',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  await dom.pick(7);
  assert.match(dom.app.innerHTML,/agent-image-preview/,'选图后输入区要有预览');
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:GOAL_B});
  await dom.click({action:'event-chat'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-image-preview/,'换目标后旧图不得留在输入区');
  await dom.submit();
  await settle();
  assert.equal(dom.calls.some(call=>call.path==='/chat/images/stage'),false,'换目标后不得上传旧图');
});

test('重新配对后旧图作废，不会被上传到新绑定的账号',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  await dom.pick(9);
  assert.match(dom.app.innerHTML,/agent-image-preview/);
  await dom.submitForm('pair-form',{baseURL:HOST,code:'12345678'});
  await settle();
  await dom.click({action:'event-chat'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-image-preview/,'换绑后旧图不得留在输入区');
  assert.equal(dom.calls.filter(call=>call.path==='/chat/images/stage').length,0,'换绑后不得把旧图上传到新绑定');
});

test('上传回执缺引用时，文字与预览都留在输入区，事件不入队',async()=>{
  const dom=await app({stage:()=>({expires_at:'2026-12-05T09:00:00Z'})});
  await dom.click({action:'event-chat'});
  await dom.pick(5);
  assert.match(dom.app.innerHTML,/agent-image-preview/,'选图后要有预览');
  dom.textarea.value='这句话不能丢';
  await dom.send();
  await settle();
  assert.equal(dom.textarea.value,'这句话不能丢','失败后用户原话必须留在输入框');
  assert.equal(dom.calls.some(call=>call.path==='/events'),false,'没有图片引用就不得入队事件');
  assert.match(dom.app.innerHTML,/agent-image-preview/,'失败后预览必须留在输入区，用户可以重试或移除');
});

test('连选两张时，先发起的那张转码回来不得覆盖后选的那张',async()=>{
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  let first=true;
  const dom=await app({decodeGate:async()=>{if (first) {first=false;await held;}}});
  await dom.click({action:'event-chat'});
  const slow=dom.pick(1);
  await settle();
  await dom.pick(2);
  release();
  await slow;
  await settle();
  await dom.submit();
  await settle();
  const staged=dom.calls.filter(call=>call.path==='/chat/images/stage');
  assert.equal(staged.length,1);
  assert.equal(staged[0].body.data_base64,Buffer.from([2]).toString('base64'),'上传的必须是后选的那张');
});
