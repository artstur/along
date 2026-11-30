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

// 恢复路径：里面真的在重新加载页面的那个函数。
const recoveryRoutine=functions.find(item=>item.body.includes('.reload()'));
assert.ok(recoveryRoutine,'原生壳里找不到重新加载页面的恢复路径');

// 处置判断的调用点：带一个标签参数的调用，参数是活的计数器。
const decisionCall=/([A-Za-z_][\w.]*)\(\s*([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)\s*\)/.exec(recoveryRoutine.body);
assert.ok(decisionCall,'恢复路径里没有找到处置判断的调用');
const [,callee,label,counter]=decisionCall;

// 处置判断的实现：按调用点里的方法名找到定义，连同它的类型一起切出来。
const decisionMethod=callee.split('.').pop();
const decisionDefinition=functions.find(item=>item.name===decisionMethod);
assert.ok(decisionDefinition,`找不到处置判断的实现 ${decisionMethod}`);
const decisionOwner=typeBlocks.find(item=>item.start<decisionDefinition.start&&item.end>decisionDefinition.end);
const decisionDeclaration=decisionOwner?decisionOwner.body:decisionDefinition.body;

// 文件级常量：处置判断可能把失败文案放在常量里，一起切出来才能编译。
const fileConstants=swiftSource.split('\n')
  .filter(line=>/^(?:public |private |fileprivate |internal )?(?:let|var)\s+\w+/.test(line))
  .join('\n');

// 重载预算的声明：切出来放进模拟环境。
const counterDeclaration=new RegExp(`^\\s*(?:private |fileprivate |internal |public )?var\\s+${counter}\\b[^\\n]*$`,'m').exec(swiftSource);
assert.ok(counterDeclaration,`找不到重载预算 ${counter} 的声明`);

function compile(program){
  const dir=mkdtempSync(join(tmpdir(),'along-swift-'));
  const file=join(dir,'program.swift');
  writeFileSync(file,program);
  try { return execFileSync('swift',[file],{encoding:'utf8'}); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

// 从真实发布的 Swift 源码里切出处置判断，编译后跑一遍：
// 断言的是 App 里真正在跑的那份逻辑，不是照抄一份。
function compileDecision(){
  return compile(`${decisionDeclaration}
${fileConstants}
for attempt in 0...5 {
  if let message = ${callee}(${label}: attempt) {
    print("give-up:\\(attempt):\\(message)")
  } else {
    print("reload:\\(attempt)")
  }
}
`);
}

// 把真实的恢复路径放进模拟环境里连续跑四次：
// 断言用户真正看到的结果——前三次自己把页面加载回来，第四次才显示失败页。
function compileRecovery(){
  return compile(`final class WebViewStub {
    var reloadCount = 0
    func reload() { reloadCount += 1 }
}
typealias WKWebView = WebViewStub
final class BridgeStub {
    var webLoading = true
    var webError: String?
}
${decisionDeclaration}
${fileConstants}
${counterDeclaration[0].trim()}
var webReady = false
let bridge = BridgeStub()
${recoveryRoutine.body}
let webView = WebViewStub()
for round in 1...4 {
  ${recoveryRoutine.name}(webView)
  print("round\\(round):reloads=\\(webView.reloadCount):error=\\(bridge.webError ?? "-")")
}
`);
}

test('the shell reloads the page itself after the web content process dies',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileDecision();
  for(const attempt of [0,1,2]) {
    assert.match(output,new RegExp(`^reload:${attempt}$`,'m'),`第 ${attempt+1} 次退出要自己重载页面`);
  }
  assert.match(output,new RegExp(`^give-up:3:${FATAL_COPY}$`,'m'),'重试用完才给出明确的失败文案');
  assert.doesNotMatch(output,/^reload:3$/m,'超过上限不能再重载');
  assert.match(output,new RegExp(`^give-up:5:${FATAL_COPY}$`,'m'),'重试用完以后一直给失败页，不能回到重载');
});

test('the page keeps recovering on its own and only gives up after the budget runs out',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileRecovery();
  for(const round of [1,2,3]) {
    assert.match(output,new RegExp(`^round${round}:reloads=${round}:error=-$`,'m'),
      `第 ${round} 次内容进程退出要自己重新加载页面，不能已经显示失败页`);
  }
  assert.match(output,new RegExp(`^round4:reloads=3:error=${FATAL_COPY}$`,'m'),
    '预算用完以后不再重载，并给出明确的失败文案');
});

test('the failure wording has exactly one source',()=>{
  assert.equal(occurrences(FATAL_COPY),1,`「${FATAL_COPY}」只能有一份来源`);
});

test('a successfully loaded page restores the full reload budget',()=>{
  const didFinish=functions.find(item=>item.body.includes('didFinish navigation'));
  assert.ok(didFinish,'找不到页面加载完成的回调');
  assert.match(didFinish.body,new RegExp(`${counter} = 0`),'页面加载成功后要把重载预算清零');
});

test('the termination callback recovers instead of telling the user to reopen the app',()=>{
  const handler=functions.find(item=>item.name==='webViewWebContentProcessDidTerminate');
  assert.ok(handler,'找不到内容进程退出的回调');
  assert.match(handler.body,new RegExp(`${recoveryRoutine.name}\\s*\\(`),'内容进程退出要走恢复路径');
  assert.doesNotMatch(handler.body,/webError/,'终止回调不能直接把失败文案写给用户');
});

test('a failed navigation recovers when the content process died, and a cancelled navigation is not a failure',()=>{
  const handlers=functions.filter(item=>item.body.includes('webContentProcessTerminated'));
  assert.ok(handlers.length,'没有任何地方认内容进程终止这种错误');
  for(const handler of handlers){
    assert.match(handler.body,new RegExp(`${recoveryRoutine.name}\\s*\\(`),'内容进程终止要走恢复路径');
    assert.match(handler.body,/NSURLErrorCancelled/,'被取消的导航不是加载失败');
    assert.ok(handler.body.indexOf('NSURLErrorCancelled')<handler.body.indexOf('bridge.webError ='),'被取消的导航要在写失败文案之前就被放行');
  }
});
