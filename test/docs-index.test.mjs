import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// 文档索引与项目结构不许再漂移（ATS-222 第 3 轮）：
//   - docs/ 下每一篇 .md 都必须在 docs/README.md 里被引用——索引是 AGENTS.md §1 指定的
//     「设计与验收」入口，没进索引的文档等于没人找得到。
//   - docs/README.md 里的相对链接必须都指向存在的文件。
//   - README.md 的项目结构必须列全 web/ 与 host/ 的模块，新增文件时一起补。

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const read=(...parts)=>readFileSync(join(ROOT,...parts),'utf8');

test('docs/ 下每一篇文档都在文档索引里',()=>{
  const index=read('docs','README.md');
  const missing=readdirSync(join(ROOT,'docs'))
    .filter(name=>name.endsWith('.md')&&name!=='README.md')
    .filter(name=>!index.includes(name));
  assert.deepEqual(missing,[],`这些文档没有进 docs/README.md：${missing.join('、')}`);
});

test('文档索引里的相对链接都指向存在的文件',()=>{
  const index=read('docs','README.md');
  const broken=[];
  for (const match of index.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target=match[1].split('#')[0];
    if (!target||/^(?:https?:|mailto:)/.test(target)) continue;
    if (!existsSync(join(ROOT,'docs',target))) broken.push(target);
  }
  assert.deepEqual(broken,[],`docs/README.md 里有指向不存在文件的链接：${broken.join('、')}`);
});

test('README 的项目结构列全 web/ 与 host/ 的模块',()=>{
  const tree=read('README.md').match(/```text\n([\s\S]*?)```/)?.[1]??'';
  assert.ok(tree.includes('web/'),'README 里要有项目结构代码块');
  for (const dir of ['web','host']) {
    const missing=readdirSync(join(ROOT,dir)).filter(name=>!tree.includes(name));
    assert.deepEqual(missing,[],`README 的项目结构漏了 ${dir}/ 下的：${missing.join('、')}`);
  }
});
