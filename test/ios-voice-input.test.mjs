import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// 语音输入的原生边界（docs/stage-b-tech-design.md「2026-12-05 语音输入（首版）」）：
// 只做静态核对——端侧识别、音频不落盘、每次录音只有一个终态、桥只认内置页面主框架、
// 需要的两个权限声明与 Xcode target 登记都在。真机行为由真机验收覆盖。
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

const controller = read('../ios/AlongHealth/Sources/VoiceInputController.swift');
const shell = read('../ios/AlongHealth/Sources/AlongShellView.swift');
const plist = read('../ios/AlongHealth/Info.plist');
const project = read('../ios/AlongHealth.xcodeproj/project.pbxproj');

test('只做端侧识别：先确认能力，再打开 requiresOnDeviceRecognition',()=>{
  assert.match(controller,/supportsOnDeviceRecognition/,'要先确认识别器支持端侧识别');
  const supported=controller.indexOf('supportsOnDeviceRecognition');
  const required=controller.indexOf('requiresOnDeviceRecognition = true');
  assert.ok(supported>=0&&required>supported,'端侧能力检查必须排在打开端侧识别之前');
  assert.doesNotMatch(controller,/requiresOnDeviceRecognition = false/,'不能关掉端侧识别退回联网识别');
});

test('音频只在内存里流转：不写文件、不外发',()=>{
  assert.doesNotMatch(controller,/FileManager|write\(to:|Data\(contentsOf|\.url\(|URLSession/,'原始音频不能落盘或外发');
  assert.match(controller,/request\?\.append\(buffer\)/,'采集缓冲直接喂给识别请求');
  // 日志只记状态与错误码，不记文本。
  const logs=[...controller.matchAll(/print\("Along voice:([^"]*)"/g)].map(match=>match[1]);
  assert.ok(logs.length>0);
  for(const line of logs) assert.doesNotMatch(line,/text|bestText/,'日志不能带上识别文本');
});

test('单次录音只有一个终态，采集与识别任务在终态一起清掉',()=>{
  assert.match(controller,/guard let sessionId, !settled else \{ return \}/,'终态之后不再处理回调');
  assert.match(controller,/settled = true[\s\S]*cleanup\(\)/,'终态要先清理再回调');
  const terminal=controller.match(/private func terminal\([\s\S]*?\n    \}/)?.[0]??'';
  assert.match(terminal,/guard let sessionId, !settled else \{ return \}/,'终态只能发出一次');
  assert.match(controller,/task\?\.cancel\(\)/,'识别任务要取消');
  assert.match(controller,/removeTap\(onBus: 0\)/,'音频 tap 要移除');
  assert.match(controller,/setActive\(false/,'音频会话要释放');
  assert.match(controller,/maxDuration: TimeInterval = 30/,'单次录音上限 30 秒');
  assert.match(controller,/finalResultTimeout: TimeInterval = 5/,'停止后最多等 5 秒终稿');
});

test('权限、后台与中断都会终止本次录音',()=>{
  assert.match(controller,/AVAudioApplication\.requestRecordPermission/,'麦克风权限走 iOS 17 的新接口');
  assert.match(controller,/SFSpeechRecognizer\.requestAuthorization/,'语音识别权限单独请求');
  assert.match(controller,/guard microphone else \{ fail\(code: "microphone_denied"\)/,'麦克风被拒要明确失败');
  assert.match(controller,/guard status == \.authorized else \{ fail\(code: "speech_denied"\)/,'语音识别被拒要明确失败');
  assert.match(controller,/applicationState == \.active/,'只在前台开始录音');
  assert.match(controller,/didEnterBackgroundNotification/,'切后台要作废');
  assert.match(controller,/interruptionNotification/,'音频中断要作废');
});

test('停止采集后没等到终稿：有已识别文字就交付，不丢用户的原话',()=>{
  // 与识别器以错误收尾同一口径：把用户已经说清楚的话丢掉比提示重试更糟。
  // 超时只是没等到终稿，不是用户没说——所以超时分支必须先看 bestText。
  const stop=controller.match(/func stop\(sessionId: String\) \{[\s\S]*?\n    \}/)?.[0]??'';
  assert.ok(stop,'要有 stop 入口');
  assert.match(stop,/self\?\.finishAfterStop\(\)/,'超时不能直接 fail：要先按已识别文字决定交付还是重试');
  assert.doesNotMatch(stop,/self\?\.fail\(code: "timeout"\)/,'超时不能无条件丢弃已识别文字');
  const finish=controller.match(/private func finishAfterStop\(\) \{[\s\S]*?\n    \}/)?.[0]??'';
  assert.ok(finish,'要有超时收口');
  assert.match(finish,/guard let sessionId, !settled else \{ return \}/,'终态之后不再处理');
  assert.match(finish,/if stopping, !bestText\.trimmingCharacters\(in: \.whitespacesAndNewlines\)\.isEmpty \{\s*settle\(sessionId: sessionId, text: bestText\)/,
    '有已识别文字就按成功交付');
  assert.match(finish,/\} else \{\s*fail\(code: "timeout"\)/,'没有文字才让网页提示重试');
  // 日志仍然只记状态与错误码。
  const logs=[...controller.matchAll(/print\("Along voice:([^"]*)"/g)].map(match=>match[1]);
  for(const line of logs) assert.doesNotMatch(line,/text|bestText/,'日志不能带上识别文本');
});

test('语音桥只在 along://app 主框架生效，且只认当前 WebView',()=>{
  assert.match(shell,/controller\.add\(context\.coordinator, name: "alongSpeech"\)/,'要注册专用消息处理器');
  const script=shell.match(/static let speechBridgeScript = """([\s\S]*?)"""/)?.[1]??'';
  assert.ok(script,'要有独立的注入脚本');
  assert.match(script,/location\.protocol !== 'along:' \|\| location\.host !== 'app'/,'注入只对内置页面生效');
  assert.match(script,/window\.__alongSpeechEvent/,'原生回调要有固定入口');
  const handler=shell.match(/if message\.name == "alongSpeech" \{([\s\S]*?)\n            \}/)?.[1]??'';
  assert.ok(handler,'原生侧要有语音处理分支');
  assert.match(handler,/origin\.protocol == "along", origin\.host == "app"/,'原生侧只认内置页面来源');
  assert.match(handler,/message\.frameInfo\.isMainFrame/,'只认主框架');
  assert.match(handler,/webView === self\.webView/,'只认当前 WebView');
  assert.match(handler,/Self\.voiceSessionId\(body\)/,'会话 ID 形状要收紧');
  assert.match(shell,/\^\[A-Za-z0-9_-\]\{1,64\}\$/,'会话 ID 只收受限字符');
});

test('页面导航与内容进程退出会作废当前录音',()=>{
  const didStart=shell.match(/func webView\(_ webView: WKWebView, didStartProvisionalNavigation[\s\S]*?\n        \}/)?.[0]??'';
  const terminated=shell.match(/func webViewWebContentProcessDidTerminate[\s\S]*?\n        \}/)?.[0]??'';
  assert.match(didStart,/VoiceInputController\.shared\.cancelActive/,'导航开始要作废录音');
  assert.match(terminated,/VoiceInputController\.shared\.cancelActive/,'内容进程退出要作废录音');
});

test('两个权限用途声明与 Xcode target 登记都在',()=>{
  assert.match(plist,/<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]{10,}<\/string>/);
  assert.match(plist,/<key>NSSpeechRecognitionUsageDescription<\/key>\s*<string>[^<]{10,}<\/string>/);
  assert.match(project,/VoiceInputController\.swift in Sources/,'新文件要进 Sources 构建阶段');
  assert.match(project,/path = VoiceInputController\.swift/,'新文件要有文件引用');
});
