import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const swiftSource=readFileSync(new URL('../ios/AlongHealth/Sources/AlongShellView.swift',import.meta.url),'utf8');
const hasSwift=spawnSync('swift',['--version'],{encoding:'utf8'}).status===0;

// 用户看到的那句失败文案。壳里只能有一份：重试与失败必须说同一件事。
const FATAL_COPY='页面进程意外退出，请重新打开 App';

const occurrences=(needle,haystack=swiftSource)=>haystack.split(needle).length-1;

// 按花括号配平切出所有函数，按内容找接缝，而不是按名字猜。
function functionsOf(source){
  const found=[];
  const pattern=/func\s+(\w+)\s*\(/g;
  let match;
  while((match=pattern.exec(source))!==null){
    const open=source.indexOf('{',match.index);
    if(open<0) continue;
    let depth=0,end=-1;
    for(let index=open;index<source.length;index++){
      if(source[index]==='{')depth++;
      else if(source[index]==='}'){depth--;if(depth===0){end=index+1;break;}}
    }
    if(end<0) continue;
    found.push({name:match[1],body:source.slice(match.index,end),start:match.index,end});
  }
  return found;
}

// 类型声明块（enum / struct / class / extension），用来把 static 方法连同它的类型一起切出来。
function typeBlocksOf(source){
  const found=[];
  const pattern=/^(?:public |private |fileprivate |internal )?(?:final )?(?:enum|struct|class|extension)\s+(\w+)/gm;
  let match;
  while((match=pattern.exec(source))!==null){
    const open=source.indexOf('{',match.index);
    if(open<0) continue;
    let depth=0,end=-1;
    for(let index=open;index<source.length;index++){
      if(source[index]==='{')depth++;
      else if(source[index]==='}'){depth--;if(depth===0){end=index+1;break;}}
    }
    if(end<0) continue;
    found.push({name:match[1],body:source.slice(match.index,end),start:match.index,end});
  }
  return found;
}

const functions=functionsOf(swiftSource);
const typeBlocks=typeBlocksOf(swiftSource);

// 恢复状态机：不依赖 UIKit，整块切出来就能编译。
const stateMachine=typeBlocks.find(item=>item.body.includes('next()')&&item.body.includes('Action'));
assert.ok(stateMachine,'原生壳里找不到内容进程退出的恢复状态机');

// 壳里持有状态机的那个变量。
const holder=/^\s*(?:private |fileprivate |internal |public )?var\s+(\w+)\s*(?::\s*[\w.]+\s*)?=\s*WebPageRecovery\(\)/m.exec(swiftSource);
assert.ok(holder,'找不到持有恢复状态机的变量');
const stateName=holder[1];

// 调用方：终止回调、导航失败处置、恢复路径。都按内容找，函数改名不该让测试变红。
const terminateHandler=functions.find(item=>item.name==='webViewWebContentProcessDidTerminate');
const navigationFailure=functions.find(item=>item.body.includes('webContentProcessTerminated'));
const recoveryRoutine=functions.find(item=>item.body.includes('.reload()'));
const didFinish=functions.find(item=>item.body.includes('didFinish navigation'));
assert.ok(terminateHandler&&navigationFailure&&recoveryRoutine&&didFinish,'原生壳里找不到导航回调');

// 被上面这些函数调用到的兄弟方法也要一起切出来：把「加载态」抽成
// showLoadingState() 之类的同义写法不该让测试变红。只找同一个类里的，带 UIKit 的不切。
const UIKIT=/UIApplication|UIView|UIColor|UIImage|UIScreen|UIGesture|UIKeyboard|WKUserContent|suppressKeyboardAssistant|EventTaskNotifications|PhoneSourceCoordinator/;
function siblingsOf(bodies){
  const owner=typeBlocks.find(item=>item.start<=recoveryRoutine.start&&item.end>=recoveryRoutine.end);
  const wanted=new Set();
  for(const body of bodies){
    for(const match of body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) wanted.add(match[1]);
  }
  const taken=new Set(bodies);
  return functions.filter(item=>wanted.has(item.name)
    &&!taken.has(item.body)
    &&(!owner||(item.start>owner.start&&item.end<owner.end))
    &&!UIKIT.test(item.body));
}

// 文件级常量：状态机可能把失败文案放在常量里，一起切出来才能编译。
const fileConstants=swiftSource.split('\n')
  .filter(line=>/^(?:public |private |fileprivate |internal )?(?:let|var)\s+\w+/.test(line))
  .join('\n');

function compile(program){
  const dir=mkdtempSync(join(tmpdir(),'along-swift-'));
  const file=join(dir,'program.swift');
  writeFileSync(file,program);
  try { return execFileSync('swift',[file],{encoding:'utf8'}); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

// 把真实的恢复状态机切出来跑：前三次自己重载，第四次起才失败。
function compileStateMachine(){
  return compile(`${stateMachine.body}
${fileConstants}
var recovery = WebPageRecovery()
for step in 1...4 {
  switch recovery.next() {
  case .reload: print("step\\(step):reload")
  case .fail(let message): print("step\\(step):fail:\\(message)")
  }
}
recovery.reset()
print("after-reset:\\(recovery.next())")
`);
}

// 把真实的调用方与恢复路径一起放进模拟环境（假的 WebView、假的 bridge）真跑：
// 断言的是用户真正看到的东西——加载态、失败文案、重载次数。
function compileShell(){
  const core=[terminateHandler.body,navigationFailure.body,recoveryRoutine.body];
  const siblings=siblingsOf(core);
  return compile(`import Foundation

final class WebViewStub {
    var reloadCount = 0
    func reload() { reloadCount += 1 }
}
typealias WKWebView = WebViewStub
final class WKNavigation {}
enum WKError {
    static let errorDomain = "WKErrorDomain"
    enum Code: Int { case webContentProcessTerminated = 2 }
}
final class BridgeStub {
    var webLoading = true
    var webError: String?
}
let bridge = BridgeStub()
var webReady = false
${stateMachine.body}
${fileConstants}
private var ${stateName} = WebPageRecovery()
${core.join('\n')}
${siblings.map(item=>item.body).join('\n')}

let webView = WebViewStub()
let cancelled = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)
${navigationFailure.name}(cancelled, webView: webView)
print("cancelled:reloads=\\(webView.reloadCount):loading=\\(bridge.webLoading):error=\\(bridge.webError ?? "-")")
for round in 1...4 {
  webViewWebContentProcessDidTerminate(webView)
  print("round\\(round):reloads=\\(webView.reloadCount):loading=\\(bridge.webLoading):error=\\(bridge.webError ?? "-")")
}
`);
}

// 单独跑「加载途中内容进程退出」这一条：它会花掉一次重试预算，所以要另起一个环境。
function compileNavigationFailure(){
  const core=[navigationFailure.body,recoveryRoutine.body];
  const siblings=siblingsOf(core);
  return compile(`import Foundation

final class WebViewStub {
    var reloadCount = 0
    func reload() { reloadCount += 1 }
}
typealias WKWebView = WebViewStub
final class WKNavigation {}
enum WKError {
    static let errorDomain = "WKErrorDomain"
    enum Code: Int { case webContentProcessTerminated = 2 }
}
final class BridgeStub {
    var webLoading = true
    var webError: String?
}
let bridge = BridgeStub()
var webReady = false
${stateMachine.body}
${fileConstants}
private var ${stateName} = WebPageRecovery()
${core.join('\n')}
${siblings.map(item=>item.body).join('\n')}

let webView = WebViewStub()
let terminated = NSError(domain: WKError.errorDomain, code: WKError.Code.webContentProcessTerminated.rawValue)
${navigationFailure.name}(terminated, webView: webView)
print("terminated:reloads=\\(webView.reloadCount):loading=\\(bridge.webLoading):error=\\(bridge.webError ?? "-")")
`);
}

test('the shell recovers from the web content process dying and only gives up after the budget runs out',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileShell();
  for(const round of [1,2,3]) {
    assert.match(output,new RegExp(`^round${round}:reloads=${round}:loading=true:error=-$`,'m'),
      `第 ${round} 次内容进程退出要自己重新加载页面，不能已经显示失败页`);
  }
  assert.match(output,new RegExp(`^round4:reloads=3:loading=false:error=${FATAL_COPY}$`,'m'),
    '预算用完以后不再重载，转成失败页并给出明确文案');
});

test('a failed navigation caused by the content process dying recovers on its own',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileNavigationFailure();
  assert.match(output,new RegExp(`^terminated:reloads=1:loading=true:error=-$`,'m'),
    '加载途中内容进程退出要走恢复路径，不能直接变成失败页');
});

test('a cancelled navigation is not a failure',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileShell();
  assert.match(output,new RegExp(`^cancelled:reloads=0:loading=true:error=-$`,'m'),
    '被取消的导航不能让页面变成失败页，也不能触发重载');
});

test('the recovery budget is three attempts, and a loaded page restores it',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileStateMachine();
  for(const step of [1,2,3]) {
    assert.match(output,new RegExp(`^step${step}:reload$`,'m'),`第 ${step} 次要自己重载`);
  }
  assert.match(output,new RegExp(`^step4:fail:${FATAL_COPY}$`,'m'),'第四次才失败');
  assert.match(output,/^after-reset:reload$/m,'页面加载成功后预算要清零');
});

test('the failure wording has exactly one source',()=>{
  assert.equal(occurrences(FATAL_COPY),1,`「${FATAL_COPY}」只能有一份来源`);
});

test('a successfully loaded page restores the full reload budget',()=>{
  assert.match(didFinish.body,new RegExp(`${stateName}\\.reset\\(\\)`),'页面加载成功后要把重载预算清零');
});

test('the termination callback recovers instead of telling the user to reopen the app',()=>{
  assert.match(terminateHandler.body,new RegExp(`${recoveryRoutine.name}\\s*\\(`),'内容进程退出要走恢复路径');
  assert.doesNotMatch(terminateHandler.body,/webError/,'终止回调不能直接把失败文案写给用户');
});
