import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {CHAT_IMAGE_ERRORS, DEFAULT_IMAGE_TEXT} from '../web/chat-image.mjs';

// 上传图片这条链路上，用户能看到的文字必须都是简体中文。
//
// 链路上有三层：Web（选图入口、预览、失败原因）、Host（Agent 拒绝时回给手机的提示）、
// iOS 壳（系统选图面板与权限弹层）。前两层是仓库自己的文案，逐条钉住；
// 第三层的面板（拍照 / 照片图库 / 选择文件）由系统按 App 声明的本地化取语言——
// 工程只声明 en 时它在中文机器上也是英文，所以这里钉的是「App 声明了简体中文」，
// 面板本身的语言要真机确认。
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const hasChinese = text => /[\u4e00-\u9fff]/.test(text);

test('Web 层的图片文案全是中文', () => {
  for (const [key, message] of Object.entries(CHAT_IMAGE_ERRORS)) {
    assert.ok(hasChinese(message), `${key} 的提示要是中文：${message}`);
  }
  assert.ok(hasChinese(DEFAULT_IMAGE_TEXT), `只发图片时的默认文字要是中文：${DEFAULT_IMAGE_TEXT}`);
  const app = read('../web/app.mjs');
  // 选图入口、预览、移除与历史气泡：这些是用户真正看得到的四句。
  for (const label of ['aria-label="添加图片"', 'alt="已选择的图片"', 'aria-label="移除图片"', '已发送一张图片']) {
    assert.ok(app.includes(label), `界面要保留中文文案 ${label}`);
  }
  // 选图入口那一行不能出现英文标签：入口是「＋」，无障碍名必须是中文。
  const picker = app.split('\n').find(line => line.includes('id="agent-image-input"')) ?? '';
  assert.ok(picker, '要能找到选图入口');
  assert.doesNotMatch(picker, /aria-label="[^"]*[A-Za-z]{3,}/, `选图入口的无障碍名不能是英文：${picker.trim().slice(0, 120)}`);
});

test('Host 回给手机的图片提示全是中文', () => {
  const host = read('../host/agent-host.mjs');
  const table = host.match(/const CHAT_IMAGE_REFUSALS=\{([\s\S]*?)\n\};/)?.[1] ?? '';
  assert.ok(table, '要能找到拒绝码到提示的映射表');
  const messages = [...table.matchAll(/:'([^']+)'/g)].map(match => match[1]);
  assert.ok(messages.length >= 7, `映射表要覆盖全部拒绝码，实际 ${messages.length} 条`);
  for (const message of messages) assert.ok(hasChinese(message), `拒绝提示要是中文：${message}`);
  assert.ok(hasChinese(host.match(/chatImageRefusal\(code\)[\s\S]*?:'([^']+)'/)?.[1] ?? ''), '未知拒绝码的兜底也要是中文');
  assert.ok(hasChinese(host.match(/status===409\?'([^']+)'/)?.[1] ?? ''), '409 的提示也要是中文');
});

test('iOS 壳向系统声明简体中文：系统选图面板不再退回英文', () => {
  const project = read('../ios/AlongHealth.xcodeproj/project.pbxproj');
  assert.match(project, /developmentRegion = "zh-Hans";/, '工程开发区域要改成简体中文');
  assert.match(project, /knownRegions = \([\s\S]*?"zh-Hans",[\s\S]*?\);/, 'knownRegions 要登记简体中文');
  // 光有目录不够：它得进 Copy Bundle Resources 才会被打进 app。
  const resources = project.match(/PBXResourcesBuildPhase section \*/)?.[0] ? project.slice(project.indexOf('/* Begin PBXResourcesBuildPhase section */')) : '';
  const phase = resources.slice(0, resources.indexOf('/* End PBXResourcesBuildPhase section */'));
  assert.match(phase, /zh-Hans\.lproj in Resources/, 'zh-Hans.lproj 要登记进 Resources 构建阶段');
  assert.ok(existsSync(fileURLToPath(new URL('../ios/AlongHealth/zh-Hans.lproj/Localizable.strings', import.meta.url))), '本地化目录里要有 Localizable.strings');
});

test('拍照要用相机：Info.plist 必须有中文的相机权限说明', () => {
  const plist = read('../ios/AlongHealth/Info.plist');
  const camera = plist.match(/<key>NSCameraUsageDescription<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ?? '';
  assert.ok(camera, 'WKWebView 选图面板带「拍照」，缺这个键会在点拍照时被系统终止');
  assert.ok(hasChinese(camera), `相机权限说明要是中文：${camera}`);
});
