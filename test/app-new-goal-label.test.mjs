import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

const config={baseURL:'https://localhost:4176',bindingScopeId:'scope-local-test',token:'b'.repeat(64)};

function installEventBridge(state={syncItems:[]}) {
  const requests=[];
  window.AlongAgentBridge={request:async input=>{
    requests.push(input);
    if(input.path==='/connection/status')return {along:true,ready:true,runtime:'dsh-superagent',eventProtocol:1,userId:'u_app_b'};
    if(input.path==='/events')return {status:'accepted',event_id:input.body.event_id};
    if(input.path==='/sync')return {status:'ok',items:state.syncItems.filter(item=>item.seq>input.body.after_seq)};
    if(input.path==='/sync/ack')return {status:'ok',acked:input.body.seqs.length};
    if(['/requests/status','/results/status'].includes(input.path))
      throw Object.assign(Error('未找到接口'),{status:404});
    throw Error(`Unexpected old endpoint: ${input.path}`);
  }};
  return requests;
}

const settle=()=>new Promise(resolve=>setTimeout(resolve,30));
function existingGoalStorage() {
  const goal={id:'g_existing',domain:'custom',status:'active',revision:1,title:'已有目标',metric:null,context:[],tasks:[]};
  const saved={version:1,conversationVersion:1,recommendationsVersion:1,userId:'u_app_b',cursor:0,activeGoalId:goal.id,conversationId:null,goals:{[goal.id]:goal},messages:{},drafts:{}};
  return {'along.agent.v1':JSON.stringify(config),'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),'along.event-workspace.v1:u_app_b':JSON.stringify(saved)};
}

// 自定义目标菜单里的空值选项就是「新建目标」入口：它把用户带进新目标的对话流程，
// 所以文案必须说「新目标」，不能还说「新对话」——那会把人引向一条没有目标的普通对话。
test('the empty goal option in the goal picker is labelled 新目标, not 新对话',async()=>{
  const dom=installDomStub({storage:existingGoalStorage()});
  document.visibilityState='visible';
  installEventBridge();
  await import(`../web/app.mjs?new-goal-label=${Date.now()}`);
  await settle();
  const html=dom.app.innerHTML;
  assert.match(html,/aria-haspopup="menu" aria-expanded="false"/);
  assert.match(html,/data-goal-id="" role="menuitemradio" aria-checked="false" tabindex="-1"><span>新目标<\/span>/,'目标菜单的空值项必须显示「新目标」');
  assert.doesNotMatch(html,/<select|<option|新对话/,'使用自定义菜单，且这一处不该再出现「新对话」');
  await dom.click({action:'event-chat'});
  assert.match(dom.app.innerHTML,/<div class="agent-title"><h1>已有目标<\/h1><\/div>/);
  assert.doesNotMatch(dom.app.innerHTML,/new-goal-shell|new-goal-empty/,'已有目标聊天不采用新建目标空态');
});

test('picking the empty goal option starts the new-goal conversation with its empty state',async()=>{
  const dom=installDomStub({storage:existingGoalStorage()});
  document.visibilityState='visible';
  installEventBridge();
  await import(`../web/app.mjs?new-goal-flow=${Date.now()}`);
  await settle();
  await dom.click({action:'goal-option',goalPicker:'event-goal-select',goalId:''});
  await settle();
  const html=dom.app.innerHTML;
  assert.match(html,/agent-composer/,'点菜单里的「新目标」后仍要进入新建对话流程');
  assert.match(html,/data-action="agent-back"/,'新建对话仍要有返回入口');
  assert.match(html,/app-shell agent-shell new-goal-shell/);
  assert.match(html,/<div class="new-goal-empty"><h1>说说你想做什么<\/h1><p>说说你的想法，Along 会和你一起理清下一步。<\/p><\/div>/);
  assert.doesNotMatch(html,/goal-switch|event-goal-select/,'新建目标页隐藏目标切换行');
  assert.match(html,/data-draft-scope="conversation:new"/,'新建目标继续使用未绑定会话的草稿作用域');
});

test('an incoming workspace change keeps the open goal menu on the highlighted option',async()=>{
  const dom=installDomStub({storage:existingGoalStorage()});
  document.visibilityState='visible';
  const state={syncItems:[]};
  installEventBridge(state);
  await import('../web/app.mjs?goal-menu-sync');
  await settle();
  const oldOption={dataset:{goalId:''}},selected={dataset:{goalId:'g_existing'}};
  const oldMenu={contains:element=>element===oldOption,querySelector:()=>selected};
  const option=id=>({dataset:{goalId:id},focus(){document.activeElement=this;}});
  const currentOption=option('g_existing'),newOption=option('');
  const menu=dom.app.querySelector('[data-goal-menu="event-goal-select"]');
  const options=menu.querySelector('.goal-menu-options');
  options.hidden=true;
  menu.queries.set('.goal-option[aria-checked="true"]',currentOption);
  menu.querySelectorAll=()=>[newOption,currentOption];
  const read=dom.app.querySelector.bind(dom.app);
  let html=dom.app.innerHTML,firstRender=true;
  Object.defineProperty(dom.app,'innerHTML',{get:()=>html,set:value=>{
    html=value;firstRender=false;document.activeElement=null;
  }});
  dom.app.querySelector=selector=>selector==='.goal-menu-trigger[aria-expanded="true"]'
    ?(firstRender?{closest:()=>oldMenu}:null):read(selector);
  document.activeElement=oldOption;
  state.syncItems.push({seq:1,userId:'u_app_b',kind:'goal_updated',goalId:'g_existing',payload:{snapshot:{
    goal:{id:'g_existing',domain:'custom',status:'active',currentRevision:2},
    revision:{goalId:'g_existing',revision:2,title:'更新后的目标',status:'active'},tasks:[]}}});
  await dom.tick(3000);await settle();
  assert.match(dom.app.innerHTML,/更新后的目标/);
  assert.equal(options.hidden,false,'the new menu stays open after the old elements are replaced');
  assert.equal(document.activeElement,newOption,'the empty 新目标 option retains keyboard focus');
});

test('a new goal keeps its empty-state draft and removes the empty heading after sending',async()=>{
  const saved={version:1,conversationVersion:1,recommendationsVersion:1,userId:'u_app_b',cursor:0,activeGoalId:null,conversationId:null,returnGoalId:null,composing:true,goals:{},messages:{},drafts:{'conversation:new':'还没发送的想法'}};
  const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify(config),'along.event-connection.v1':JSON.stringify({userId:'u_app_b',bindingScopeId:config.bindingScopeId,bindingOrigin:'https://localhost:4176'}),'along.event-workspace.v1:u_app_b':JSON.stringify(saved)}});
  document.visibilityState='visible';
  installEventBridge();
  await import(`../web/app.mjs?new-goal-waiting=${Date.now()}`);
  await settle();
  assert.match(dom.app.innerHTML,/data-draft-scope="conversation:new"[^>]*>还没发送的想法<\/textarea>/);
  assert.match(dom.app.innerHTML,/new-goal-empty/);
  await dom.submitForm('agent-form',{message:'我想每周去徒步'});await settle();
  const html=dom.app.innerHTML;
  assert.doesNotMatch(html,/new-goal-empty|<h1>说说你想做什么<\/h1>/,'发送后不再显示空态标题');
  assert.match(html,/class="agent-message user"[\s\S]*我想每周去徒步/);
  assert.match(html,/Agent 正在回复…/);
  assert.match(html,/new-goal-shell is-awaiting/);
  assert.match(html,/<span aria-hidden="true"><i><\/i><i><\/i><i><\/i><\/span>/);
  assert.doesNotMatch(html,/goal-switch|event-goal-select/);
});
