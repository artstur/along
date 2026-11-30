import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const swiftSource=readFileSync(new URL('../ios/AlongHealth/Sources/AlongShellView.swift',import.meta.url),'utf8');
const hasSwift=spawnSync('swift',['--version'],{encoding:'utf8'}).status===0;

const slice=(from,to)=>{
  const start=swiftSource.indexOf(from);
  assert.notEqual(start,-1,`找不到 ${from}`);
  const end=swiftSource.indexOf(to,start);
  assert.ok(end>start,`${from} 之后找不到 ${to}`);
  return swiftSource.slice(start,end);
};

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
print("max:\\(WebPageRecovery.maxAttempts)")
for attempt in 0...5 {
  switch WebPageRecovery.action(afterAttempts: attempt) {
  case .reload: print("reload:\\(attempt)")
  case .giveUp(let message): print("give-up:\\(attempt):\\(message)")
  }
}
`);
  try { return execFileSync('swift',[file],{encoding:'utf8'}); }
  finally { rmSync(dir,{recursive:true,force:true}); }
}

test('the shell reloads the page itself after the web content process dies',{skip:hasSwift?false:'本机没有 Swift 工具链，跳过原生侧行为测试'},()=>{
  const output=compileRecovery();
  assert.match(output,/^max:3$/m,'重载上限要写死：内容进程反复死掉时不能无限重载');
  for(const attempt of [0,1,2]) {
    assert.match(output,new RegExp(`^reload:${attempt}$`,'m'),`第 ${attempt+1} 次退出要自己重载页面`);
  }
  assert.match(output,/^give-up:3:页面进程意外退出，请重新打开 App$/m,'重试用完才给出明确的失败文案');
  assert.doesNotMatch(output,/^reload:3$/m,'超过上限不能再重载');
});

test('a terminated content process is a recoverable event, not a dead end',()=>{
  const delegate=slice('func webView(_ webView: WKWebView, didFinish navigation','static func publicSource');
  assert.match(delegate,/webView\.reload\(\)/,'恢复路径要真的重新加载页面');
  assert.doesNotMatch(delegate,/页面进程意外退出/,'壳里不再直接写「页面进程意外退出」这段致命文案');
});

test('the termination callback goes through the recovery path',()=>{
  const handler=slice('func webViewWebContentProcessDidTerminate','func webView(_ webView: WKWebView, createWebViewWith');
  assert.match(handler,/recoverWebPage\(webView\)/,'内容进程退出要走恢复路径');
  assert.doesNotMatch(handler,/webError\s*=/,'终止回调不能直接把失败文案写给用户');
});

test('a load that dies with the content process recovers, and a cancelled navigation is not a failure',()=>{
  const handlers=slice('func webView(_ webView: WKWebView, didFailProvisionalNavigation','func webViewWebContentProcessDidTerminate');
  assert.match(handlers,/webContentProcessTerminated/,'加载途中内容进程死掉要走恢复路径');
  assert.match(handlers,/recoverWebPage\(webView\)/);
  const cancelled=handlers.indexOf('NSURLErrorCancelled');
  const failure=handlers.indexOf('bridge.webError =');
  assert.ok(cancelled>=0,'被取消的导航不是加载失败');
  assert.ok(failure>cancelled,'被取消的导航要在写失败文案之前就被放行');
});

test('a successfully loaded page restores the full reload budget',()=>{
  const didFinish=slice('func webView(_ webView: WKWebView, didFinish navigation','func webView(_ webView: WKWebView, didStartProvisionalNavigation');
  assert.match(didFinish,/webRecoveryAttempts\s*=\s*0/,'页面加载成功后要把重载预算清零');
});
