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

// 按花括号配平切出一个函数体，不依赖它在文件里的位置。
function bodyOf(marker) {
  const start=swiftSource.indexOf(marker);
  assert.notEqual(start,-1,`找不到 ${marker}`);
  const open=swiftSource.indexOf('{',start);
  assert.ok(open>start,`${marker} 没有函数体`);
  let depth=0;
  for(let index=open;index<swiftSource.length;index++) {
    if(swiftSource[index]==='{') depth++;
    else if(swiftSource[index]==='}') {
      depth--;
      if(depth===0) return swiftSource.slice(start,index+1);
    }
  }
  assert.fail(`${marker} 没有闭合`);
}

// 从真实发布的 Swift 源码里切出这段处置判断，编译后跑一遍：
// 断言的是 App 里真正在跑的那份逻辑，不是照抄一份。
function compileRecovery() {
  const start=swiftSource.indexOf('enum WebPageRecovery {');
  assert.notEqual(start,-1,'找不到内容进程退出后的处置判断');
  const end=swiftSource.indexOf('\n}',start);
  assert.ok(end>start,'内容进程退出后的处置判断没有闭合');
  const dir=mkdtempSync(join(tmpdir(),'along-swift-'));
  const file=join(dir,'recovery.swift');
  writeFileSync(file,`${swiftSource.slice(start,end+2)}
for attempt in 0...5 {
  if let message = WebPageRecovery.failureMessage(afterAttempts: attempt) {
    print("give-up:\\(attempt):\\(message)")
  } else {
    print("reload:\\(attempt)")
  }
}
`);
  try { return execFileSync('swift',[file],{encoding:'utf8'}); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

test('the shell reloads the page itself after the web content process dies',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileRecovery();
  for(const attempt of [0,1,2]) {
    assert.match(output,new RegExp(`^reload:${attempt}$`,'m'),`第 ${attempt+1} 次退出要自己重载页面`);
  }
  assert.match(output,new RegExp(`^give-up:3:${FATAL_COPY}$`,'m'),'重试用完才给出明确的失败文案');
  assert.doesNotMatch(output,/^reload:3$/m,'超过上限不能再重载');
  assert.match(output,new RegExp(`^give-up:5:${FATAL_COPY}$`,'m'),'重试用完以后一直给失败页，不能回到重载');
});

test('the failure wording has exactly one source',()=>{
  assert.equal(occurrences(FATAL_COPY),1,`「${FATAL_COPY}」只能有一份来源`);
  const start=swiftSource.indexOf('enum WebPageRecovery {');
  assert.notEqual(start,-1,'找不到内容进程退出后的处置判断');
  const end=swiftSource.indexOf('\n}',start);
  const recovery=swiftSource.slice(start,end+2);
  assert.ok(recovery.includes(FATAL_COPY),'失败文案要放在处置判断里，重试与失败才说同一件事');
});

test('recovering the page reloads it, and only gives up after the retry budget',()=>{
  const routine=bodyOf('private func recoverWebPage');
  assert.match(routine,/WebPageRecovery\.failureMessage\(/,'恢复路径要问处置判断还有没有重试余地');
  assert.match(routine,/webView\.reload\(\)/,'恢复路径要真的重新加载页面');
  assert.match(routine,/bridge\.webError = failure/,'失败页要用处置判断给出的文案');
  assert.match(routine,/webRecoveryAttempts \+= 1/,'每次重载都要花掉一次预算');
  assert.doesNotMatch(routine,new RegExp(FATAL_COPY),'壳里不另写失败文案：否则重试与失败会各说各话');
});

test('the termination callback recovers instead of telling the user to reopen the app',()=>{
  const handler=bodyOf('func webViewWebContentProcessDidTerminate');
  assert.match(handler,/recoverWebPage\(webView\)/,'内容进程退出要走恢复路径');
  assert.doesNotMatch(handler,/webError/,'终止回调不能直接把失败文案写给用户');
});

test('a failed navigation recovers when the content process died, and a cancelled navigation is not a failure',()=>{
  for(const marker of ['func webView(_ webView: WKWebView, didFailProvisionalNavigation','func webView(_ webView: WKWebView, didFail navigation']) {
    assert.match(bodyOf(marker),/handleNavigationFailure\(error, webView: webView\)/,'导航失败统一走一条处置路径');
  }
  const handling=bodyOf('private func handleNavigationFailure');
  assert.match(handling,/NSURLErrorCancelled/,'被取消的导航不是加载失败');
  assert.match(handling,/webContentProcessTerminated/,'加载途中内容进程死掉要走恢复路径');
  assert.match(handling,/recoverWebPage\(webView\)/);
  assert.ok(handling.indexOf('NSURLErrorCancelled')<handling.indexOf('bridge.webError ='),'被取消的导航要在写失败文案之前就被放行');
});

test('a successfully loaded page restores the full reload budget',()=>{
  assert.match(bodyOf('func webView(_ webView: WKWebView, didFinish navigation'),/webRecoveryAttempts = 0/,'页面加载成功后要把重载预算清零');
});
