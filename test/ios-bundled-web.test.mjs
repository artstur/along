import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// App 内置页面是提交进版本库的产物（AGENTS.md §2「提交前端改动时一并提交 App 内置产物」）。
// 改完 web/ 忘了跑 npm run build 时，网页版与 App 内置页面的行为会分叉，而现有测试只各自
// 钉住 style.css 与 index.html 两份产物，挡不住其余文件漂移（第 7 轮就有一份带着已撤回改动的
// recommendations.mjs 随 PR 上了线）。这里按 tools/build.mjs 的清单逐文件比对。
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const buildSource=readFileSync(join(ROOT,'tools','build.mjs'),'utf8');
const files=buildSource.match(/const files=\[([^\]]+)\]/)?.[1]
  ?.split(',').map(name=>name.trim().replace(/^'|'$/g,'')).filter(Boolean)??[];
const read=(...parts)=>readFileSync(join(ROOT,...parts));

test('build.mjs 的产物清单覆盖 web/ 下除自身外的全部文件',()=>{
  assert.ok(files.length>0,'解析不到 tools/build.mjs 的 files 清单');
  const inWeb=readdirSync(join(ROOT,'web')).filter(name=>!name.startsWith('.'));
  assert.deepEqual(files.filter(name=>!inWeb.includes(name)),[],'清单里有 web/ 下不存在的文件');
  assert.deepEqual(inWeb.filter(name=>!files.includes(name)),[],'web/ 下有文件没进 build.mjs 的清单');
});

test('App 内置产物与 web/ 源逐文件一致',()=>{
  const drifted=files.filter(name=>!read('web',name).equals(read('ios','AlongHealth','Web',name)));
  assert.deepEqual(drifted,[],`这些内置产物与 web/ 源不一致（改完 web/ 后要跑 npm run build）：${drifted.join('、')}`);
});

test('App 内置产物目录里没有清单外的多余文件',()=>{
  assert.deepEqual(read('ios','AlongHealth','Web','LICENSE'),read('LICENSE'));
  const extra=readdirSync(join(ROOT,'ios','AlongHealth','Web')).filter(name=>name!=='LICENSE'&&!files.includes(name));
  assert.deepEqual(extra,[],`ios/AlongHealth/Web/ 里有多余文件：${extra.join('、')}`);
});
