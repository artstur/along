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
    // 参数表：模拟环境要按真实签名去调用这些委托方法。
    const params=source.slice(match.index+match[0].length,source.indexOf(')',match.index));
    found.push({name:match[1],params,body:source.slice(match.index,end),start:match.index,end});
  }
  return found;
}

// 类型声明块（enum / struct / class / extension）。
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

// 壳里持有恢复状态机的那个变量，连同它的类型名一起找出来（类型改名也不受影响）。
const holder=/^\s*(?:private |fileprivate |internal |public )?var\s+(\w+)\s*(?::\s*[\w.]+\s*)?=\s*([A-Z]\w*)\(\)/m.exec(swiftSource);
assert.ok(holder,'找不到持有恢复状态机的变量');
const [,stateName,stateType]=holder;
const holderLine=holder[0].trim();

// 恢复状态机：不依赖 UIKit，整块切出来就能编译。
const stateMachine=typeBlocks.find(item=>item.name===stateType);
assert.ok(stateMachine,'原生壳里找不到内容进程退出的恢复状态机');

// 调用方与接线：都按内容找，函数改名不该让测试变红。
const terminateHandler=functions.find(item=>item.name==='webViewWebContentProcessDidTerminate');
const navigationFailure=functions.find(item=>item.body.includes('webContentProcessTerminated'));
const recoveryRoutine=functions.find(item=>item.body.includes('.reload()'));
const didFinish=functions.find(item=>item.body.includes('didFinish navigation'));
const didStart=functions.find(item=>item.body.includes('didStartProvisionalNavigation'));
const didFailProvisional=functions.find(item=>item.body.includes('didFailProvisionalNavigation'));
const didFailCommitted=functions.find(item=>item.body.includes('didFail navigation'));
assert.ok(terminateHandler&&navigationFailure&&recoveryRoutine&&didFinish&&didStart&&didFailProvisional&&didFailCommitted,
  '原生壳里找不到导航回调');

// 被上面这些函数调用到的兄弟方法也要一起切出来：把「加载态」抽成
// showLoadingState() 之类的同义写法不该让测试变红。只找同一个类里的，带 UIKit 的不切。
const OUT_OF_SCOPE=/UIApplication|UIView|UIColor|UIImage|UIScreen|UIGesture|UIKeyboard|WKUserContent|suppressKeyboardAssistant|openNotification|AlongConnectionStore|EventTaskNotifications|PhoneSourceCoordinator/;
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
    &&!OUT_OF_SCOPE.test(item.body));
}

function compile(program){
  const dir=mkdtempSync(join(tmpdir(),'along-swift-'));
  const file=join(dir,'program.swift');
  writeFileSync(file,program);
  try { return execFileSync('swift',[file],{encoding:'utf8'}); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

// 文件级常量：状态机可能把失败文案放在常量里，一起切出来才能编译。
const fileConstants=swiftSource.split('\n')
  .filter(line=>/^(?:public |private |fileprivate |internal )?(?:let|var)\s+\w+/.test(line))
  .join('\n');

// 把真实的调用方与恢复路径放进模拟环境（假的 WebView、假的 bridge）真跑：
// 断言的是用户真正看到的东西——加载态、失败文案、重载次数、页面是否就绪。
function compileShell(driver){
  const core=[terminateHandler.body,navigationFailure.body,recoveryRoutine.body,
    didFinish.body,didStart.body,didFailProvisional.body,didFailCommitted.body];
  const siblings=siblingsOf(core);
  return compile(`import Foundation

final class WebViewStub {
    var reloadCount = 0
    var url: URL? = nil
    func reload() { reloadCount += 1 }
    func evaluateJavaScript(_ script: String) {}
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
    func attach(_ webView: WKWebView) {}
}
let bridge = BridgeStub()
var webReady = false
var pendingNotificationOpen: [String: String]?
func suppressKeyboardAssistant() {}
func openNotification(_ payload: [String: String]) {}
// 导航与内容进程退出要作废当前录音；这里只提供一个能编译的替身，
// 语音采集本身由 ios/AlongHealth/Sources/VoiceInputController.swift 负责。
final class VoiceInputControllerStub {
    static let shared = VoiceInputControllerStub()
    func cancelActive(code: String) {}
}
typealias VoiceInputController = VoiceInputControllerStub
${stateMachine.body}
${fileConstants}
${holderLine}
${core.join('\n')}
${siblings.map(item=>item.body).join('\n')}

let webView = WebViewStub()
let navigation = WKNavigation()
let otherNavigation = WKNavigation()
${driver}
`);
}

const report=(label)=>`print("${label}:reloads=\\(webView.reloadCount):loading=\\(bridge.webLoading):ready=\\(webReady):error=\\(bridge.webError ?? "-")")`;

// 按真实签名调用委托方法（第一个参数是 webView，其余是导航对象）。
const callOf=(fn,values={})=>{
  const args=fn.params.split(',').map(param=>{
    const label=param.trim().split(/\s+/)[0];
    if(label==='_') return 'webView';
    if(values[label]!==undefined) return `${label}: ${values[label]}`;
    return `${label}: navigation`;
  });
  return `${fn.name}(${args.join(', ')})`;
};
const finishLoad=callOf(didFinish);
const startLoad=callOf(didStart);
const failProvisional=(error,which='navigation')=>callOf(didFailProvisional,{withError:error,didFailProvisionalNavigation:which});
const failCommitted=(error)=>callOf(didFailCommitted,{withError:error});

// 前三次自己把页面加载回来；第四次转成失败页，之后也不再重复重载。
const terminateRounds=`for round in 1...5 {
  webViewWebContentProcessDidTerminate(webView)
  ${report('round\\(round)')}
}`;

// 预算复位只认「页面真的加载成功」：加载开始不算，加载成功才算。
const budgetReset=`${startLoad}
webViewWebContentProcessDidTerminate(webView)
${report('after-start')}
${finishLoad}
webViewWebContentProcessDidTerminate(webView)
${report('after-finish')}`;

// 被取消的导航：还有加载在进行时放行；没有加载在进行（首屏被取消、或我们自己的重载
// 又被取消）就自己再试一次，不能永远转圈。
const cancelledNavigation=`let cancelled = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)
${startLoad}
${failProvisional('cancelled','otherNavigation')}
${report('cancelled-inflight')}
${failProvisional('cancelled')}
${report('cancelled-settled')}
${finishLoad}
${failProvisional('cancelled')}
${report('cancelled-ready')}`;

// 加载途中内容进程退出：一样要自己把页面加载回来。
const terminatedNavigation=`let terminated = NSError(domain: WKError.errorDomain, code: WKError.Code.webContentProcessTerminated.rawValue)
${startLoad}
${failProvisional('terminated')}
${report('terminated-provisional')}
${startLoad}
${failCommitted('terminated')}
${report('terminated-committed')}`;

test('the shell recovers from the web content process dying and only gives up after the budget runs out',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileShell(terminateRounds);
  for(const round of [1,2,3]) {
    assert.match(output,new RegExp(`^round${round}:reloads=${round}:loading=true:ready=false:error=-$`,'m'),
      `第 ${round} 次内容进程退出要自己重新加载页面，不能已经显示失败页`);
  }
  for(const round of [4,5]) {
    assert.match(output,new RegExp(`^round${round}:reloads=3:loading=false:ready=false:error=${FATAL_COPY}$`,'m'),
      '预算用完以后保持失败页，不再重载或重复改变状态');
  }
});

test('only a page that really loaded restores the retry budget',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileShell(`${terminateRounds}
${budgetReset}`);
  assert.match(output,new RegExp(`^after-start:reloads=3:loading=false:ready=false:error=${FATAL_COPY}$`,'m'),
    '加载开始不能恢复预算，否则内容进程反复死掉时会永远重载');
  assert.match(output,new RegExp(`^after-finish:reloads=4:loading=true:ready=false:error=-$`,'m'),
    '页面真的加载成功后预算要恢复，之后再出问题还能自己重载');
});

test('a cancelled navigation neither breaks a good page nor leaves an endless spinner',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileShell(cancelledNavigation);
  assert.match(output,new RegExp(`^cancelled-inflight:reloads=0:loading=true:ready=false:error=-$`,'m'),
    '还有加载在进行时，被取消的导航不用管');
  assert.match(output,new RegExp(`^cancelled-settled:reloads=1:loading=true:ready=false:error=-$`,'m'),
    '没有加载在进行（首屏被取消、或我们自己的重载又被取消）要自己再试一次，不能永远转圈');
  assert.match(output,new RegExp(`^cancelled-ready:reloads=1:loading=false:ready=true:error=-$`,'m'),
    '页面已经加载好时，被取消的导航不能让页面变成失败页');
});

test('a navigation that died with the content process recovers on its own',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileShell(terminatedNavigation);
  assert.match(output,new RegExp(`^terminated-provisional:reloads=1:loading=true:ready=false:error=-$`,'m'),
    '加载途中内容进程退出要走恢复路径，不能直接变成失败页');
  assert.match(output,new RegExp(`^terminated-committed:reloads=2:loading=true:ready=false:error=-$`,'m'),
    '提交后的导航因内容进程退出失败也一样要自己恢复');
});

test('the failure wording has exactly one source',()=>{
  assert.equal(occurrences(FATAL_COPY),1,`「${FATAL_COPY}」只能有一份来源`);
});

test('the termination callback recovers instead of telling the user to reopen the app',()=>{
  assert.match(terminateHandler.body,new RegExp(`${recoveryRoutine.name}\\s*\\(`),'内容进程退出要走恢复路径');
  assert.doesNotMatch(terminateHandler.body,/bridge\.webError\s*=/,'终止回调不能直接把失败文案写给用户');
});
