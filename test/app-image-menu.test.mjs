import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

// 「＋」宫格菜单（ATS-262）：拍照与上传图片两条入口必须走同一条选图链路，
// 菜单在发送、移除图片、换目标、换绑后收起，服务未声明能力时入口与菜单都不出现。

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

// 浏览器侧解码/编码替身：编码出的字节取自 drawImage 收到的位图标记。
function installImageStubs() {
  globalThis.createImageBitmap=async file=>({width:40,height:30,marker:file.marker,close(){}});
  globalThis.document.createElement=()=>{
    let marker=0;
    return {
      width:0,height:0,
      getContext:()=>({drawImage(source){marker=source?.marker??0;}}),
      toBlob:resolve=>resolve(new Blob([new Uint8Array([marker])])),
    };
  };
}

async function app({chatImages=1,stage}={}) {
  const dom=installDomStub({storage:{
    [AGENT_KEY]:JSON.stringify({baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}),
    [EVENT_KEY]:JSON.stringify({bindingScopeId:'scope-1',userId:UID,bindingOrigin:ORIGIN}),
  }});
  installImageStubs();
  const calls=[];
  globalThis.window.AlongAgentBridge={
    connection:async (action,value)=>action==='load'
      ?{baseURL:HOST,token:'b'.repeat(64),trustPolicy:'system-pki-v1',bindingScopeId:'scope-1'}
      :{...value,bindingScopeId:'scope-2'},
    request:async input=>{
      calls.push(input);
      if (input.path==='/pair') return {token:'c'.repeat(64),eventProtocol:1};
      if (input.path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:UID,...(chatImages===1?{chatImages:1}:{})};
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
  await import('../web/app.mjs?image-menu='+ ++serial);
  await settle();
  // 桩里的 querySelector 只给一个空元素；输入区要按真实 textarea 的接口读 value，两个选图 input 要能记下 click。
  const textarea={value:'',dataset:{},selectionStart:0,selectionEnd:0,style:{},focus(){},setSelectionRange(){}};
  const clicked=[];
  const inputs={
    '#agent-image-input':{click(){clicked.push('upload');}},
    '#agent-camera-input':{click(){clicked.push('camera');}},
  };
  const query=dom.app.querySelector.bind(dom.app);
  dom.app.querySelector=selector=>selector==='#agent-form textarea'?textarea:inputs[selector]??query(selector);
  const pick=(marker,input='#agent-image-input')=>{
    const file=new Blob([new Uint8Array([marker])],{type:'image/jpeg'});
    file.marker=marker;
    return dom.app.dispatch('change',{target:{matches:selector=>selector===input,files:[file],value:''}});
  };
  const send=()=>dom.app.dispatch('submit',{target:{id:'agent-form',fields:{message:textarea.value},querySelector:()=>null,reset(){},setAttribute(){}},preventDefault(){}});
  // 只认菜单容器本身：入口按钮的 data-action 里也含 agent-image-menu 字样。
  const menuOpen=()=>dom.app.innerHTML.includes('class="agent-image-menu"');
  return {...dom,calls,pick,textarea,send,clicked,menuOpen};
}

test('点「＋」从输入框下方升起菜单，只有拍照与上传图片两项，再点一次收起',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  assert.equal(dom.menuOpen(),false,'菜单默认收起');
  await dom.click({action:'agent-image-menu-toggle'});
  assert.equal(dom.menuOpen(),true,'点「＋」后菜单出现');
  assert.ok(dom.app.innerHTML.indexOf('class="agent-image-menu"')>dom.app.innerHTML.indexOf('</form>'),'菜单渲染在输入框之后，从下方升起');
  assert.equal(dom.app.innerHTML.match(/agent-image-menu-item/g).length,2,'只有两项');
  assert.match(dom.app.innerHTML,/>拍照</);
  assert.match(dom.app.innerHTML,/>上传图片</);
  assert.match(dom.app.innerHTML,/aria-expanded="true"/);
  await dom.click({action:'agent-image-menu-toggle'});
  assert.equal(dom.menuOpen(),false,'再点一次收起');
});

test('拍照与上传图片分别触发各自的选图入口，菜单同时收起',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  await dom.click({action:'agent-image-menu-toggle'});
  await dom.click({action:'agent-image-camera'});
  assert.deepEqual(dom.clicked,['camera'],'拍照走带 capture 的相机入口');
  assert.equal(dom.menuOpen(),false,'选入口后菜单收起');
  await dom.click({action:'agent-image-menu-toggle'});
  await dom.click({action:'agent-image-upload'});
  assert.deepEqual(dom.clicked,['camera','upload'],'上传图片走原有文件入口');
  assert.equal(dom.menuOpen(),false);
});

test('两条入口选到的图走同一条转码、预览与上传链路',async()=>{
  for (const [input,marker] of [['#agent-image-input',7],['#agent-camera-input',9]]) {
    const dom=await app();
    await dom.click({action:'event-chat'});
    await dom.pick(marker,input);
    assert.match(dom.app.innerHTML,/agent-image-preview/,'选图后要有预览');
    assert.equal(dom.textarea.value,'请看这张图片。','仅发图片时默认文字发送前可见');
    await dom.send();
    await settle();
    const staged=dom.calls.filter(call=>call.path==='/chat/images/stage');
    assert.equal(staged.length,1,'两条入口都只上传一次');
    assert.equal(staged[0].body.data_base64,Buffer.from([marker]).toString('base64'),'上传的是这条入口选中的那张');
  }
});

test('发送、移除图片、换目标与换绑后菜单都收起',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  dom.textarea.value='发一条纯文本';
  await dom.click({action:'agent-image-menu-toggle'});
  await dom.send();
  await settle();
  assert.equal(dom.menuOpen(),false,'发送后菜单收起');

  await dom.click({action:'agent-image-menu-toggle'});
  await dom.pick(3);
  await dom.click({action:'agent-image-menu-toggle'});
  await dom.click({action:'agent-image-remove'});
  assert.equal(dom.menuOpen(),false,'移除图片后菜单收起');

  await dom.click({action:'agent-image-menu-toggle'});
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:GOAL_B});
  await dom.click({action:'event-chat'});
  assert.equal(dom.menuOpen(),false,'换目标后菜单收起');

  await dom.click({action:'agent-image-menu-toggle'});
  await dom.submitForm('pair-form',{baseURL:HOST,code:'12345678'});
  await settle();
  await dom.click({action:'event-chat'});
  assert.equal(dom.menuOpen(),false,'换绑后菜单收起');
});

test('发送在途时菜单立即收起，入口同时禁用',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  dom.textarea.value='发一条纯文本';
  await dom.click({action:'agent-image-menu-toggle'});
  // 提交处理在第一个 await 之前就收起菜单并重画，所以这里不必等它结束。
  const sending=dom.send();
  assert.equal(dom.menuOpen(),false,'发送在途时菜单已收起');
  assert.match(dom.app.innerHTML,/class="agent-image-pick"[^>]*disabled/,'入口在发送期间禁用');
  await sending;
  await settle();
  assert.equal(dom.menuOpen(),false);
});

test('发送失败后菜单保持收起，文字与预览留在输入区',async()=>{
  const dom=await app({stage:()=>({expires_at:'2026-12-05T09:00:00Z'})});
  await dom.click({action:'event-chat'});
  await dom.pick(5);
  await dom.click({action:'agent-image-menu-toggle'});
  dom.textarea.value='这句话不能丢';
  await dom.send();
  await settle();
  assert.equal(dom.menuOpen(),false,'发送失败后菜单不恢复');
  assert.equal(dom.textarea.value,'这句话不能丢','失败后原话留在输入框');
  assert.match(dom.app.innerHTML,/agent-image-preview/,'失败后预览留在输入区');
});

test('没有图片时换目标再换回，菜单不会重新出现',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  await dom.click({action:'agent-image-menu-toggle'});
  assert.equal(dom.menuOpen(),true);
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:GOAL_B});
  await dom.click({action:'event-chat'});
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:GOAL_A});
  await dom.click({action:'event-chat'});
  assert.equal(dom.menuOpen(),false,'换回原目标后菜单不恢复');
});

test('取消选择时文字与菜单状态都不变',async()=>{
  const dom=await app();
  await dom.click({action:'event-chat'});
  dom.textarea.value='原有草稿';
  await dom.app.dispatch('change',{target:{matches:selector=>selector==='#agent-camera-input',files:[],value:''}});
  await settle();
  assert.equal(dom.textarea.value,'原有草稿');
  assert.doesNotMatch(dom.app.innerHTML,/agent-image-preview/);
});

test('服务未声明 chatImages 时入口与菜单都不出现',async()=>{
  const dom=await app({chatImages:0});
  await dom.click({action:'event-chat'});
  assert.doesNotMatch(dom.app.innerHTML,/agent-image-pick/,'没有能力就没有入口');
  await dom.click({action:'agent-image-menu-toggle'});
  assert.equal(dom.menuOpen(),false,'没有能力时菜单不出现');
});
