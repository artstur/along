import test from 'node:test';
import assert from 'node:assert/strict';
import {safeResultPresentation,readableResultText,taskResultCard,resultPreview,RESULT_TEXT_LIMIT,captureResultReading,restoreResultReading,wellFormedResultText} from '../web/task-result-view.mjs';

const presentation=()=>({version:1,title:'今日安排',summary:'先完成一个小步骤。',actions:[{text:'准备休息',when:'今晚'}],
  sections:[{heading:'为什么这样安排',body:'保留完整说明。'}]});

test('the optional display contract is strict, bounded and does not invent values from malformed text',()=>{
  assert.deepEqual(safeResultPresentation(presentation()),presentation());
  for(const bad of [null,[],{},'text',{...presentation(),version:2},{...presentation(),title:{}},
    {...presentation(),summary:' '},{...presentation(),summary:'字'.repeat(361)},
    {...presentation(),actions:Array(6).fill({text:'a'})},{...presentation(),sections:Array(7).fill({heading:'x',body:'y'})},
    {...presentation(),actions:[{text:'a',url:'https://example.com'}]},
    {...presentation(),sections:[{heading:'x',body:'y',html:'<b>bad</b>'}]},
    {...presentation(),sources:[]}, {...presentation(),sections:[{heading:'x',body:'字'.repeat(8001)}]},
    {...presentation(),sections:[{heading:'x',body:'字'.repeat(8000)},{heading:'y',body:'字'.repeat(8000)}]}])assert.equal(safeResultPresentation(bad),null);
});

test('new product display fields reject lone surrogates while valid emoji and legacy fallback remain readable',()=>{
  assert.equal(wellFormedResultText('中文😀'),true);
  for(const value of ['\ud800','\udc00','prefix\ud800suffix','\udc00\ud800'])assert.equal(wellFormedResultText(value),false);
  for(const key of ['title','summary'])assert.equal(safeResultPresentation({...presentation(),[key]:'坏\ud800'}),null);
  assert.equal(safeResultPresentation({...presentation(),actions:[{text:'行动',when:'坏\udc00'}]}),null);
  assert.equal(safeResultPresentation({...presentation(),sections:[{heading:'说明',body:'坏\ud800'}]}),null);
  assert.match(taskResultCard({text:'保留旧正文',resultPresentation:{...presentation(),title:'坏\ud800'}}),/保留旧正文/);
});

test('text blocks remain inert while headings, ordered steps, quotes and code become readable',()=>{
  const html=readableResultText('## 本次安排\n\n**先做一件事**\n\n1. 一步\n2. 两步\n\n> 这是依据\n\n```text\n<script>alert(1)</script>\n```\n\n[链接](javascript:alert(1))');
  assert.match(html,/<h3>本次安排<\/h3>/);assert.match(html,/<strong>先做一件事<\/strong>/);
  assert.match(html,/<ol><li>一步<\/li><li>两步<\/li><\/ol>/);assert.match(html,/<blockquote>/);
  assert.match(html,/<pre><code>&lt;script&gt;/);assert.doesNotMatch(html,/<script|<a |onclick|onerror/);
  assert.match(html,/\[链接\]\(javascript:alert\(1\)\)/);
  assert.match(readableResultText('3. 保留编号\n4. 继续'),/<ol start="3">/);
  assert.match(readableResultText('1. 原编号\n3. 跳号保留'),/<li value="3">跳号保留/);
  assert.match(readableResultText('`**这不是加粗**`'),/<code>\*\*这不是加粗\*\*<\/code>/);
});

test('tables and unclosed fences preserve their final values without activating model HTML',()=>{
  const table=readableResultText('| 项目 | 结果 |\n| --- | --- |\n| <img src=x> | 最后一项 |');
  assert.match(table,/role="region" aria-label="结果表格" tabindex="0"/);
  assert.match(table,/<th scope="col">项目/);assert.match(table,/&lt;img src=x&gt;/);assert.match(table,/最后一项/);
  assert.doesNotMatch(table,/<img/);
  assert.match(readableResultText('~~~\n末尾没有结束围栏'),/末尾没有结束围栏<\/code><\/pre>/);
});

test('unmatched inline markers stay visible instead of collapsing into empty elements',()=>{
  // 旧实现按「以标记开头且以标记结尾」判定代码/加粗，于是没配对的标记会被当成空元素吃掉：
  // 读者看到的正文里那几个字符凭空消失。只有模式真正匹配到的片段才能变成 code/strong。
  for (const [text,visible] of [['**','**'],['***','***'],['``','``'],['a``b','a``b'],['价格 ** 元','价格 ** 元']]) {
    const html=readableResultText(text);
    assert.match(html,new RegExp(`<p>${visible.replace(/[*`]/g,char=>'\\'+char)}</p>`),`${text} 里的标记被吃掉了：${html}`);
    assert.doesNotMatch(html,/<(?:code|strong)><\/(?:code|strong)>/,`${text} 生成了空元素：${html}`);
  }
  // 配对完整的标记照旧生效。
  assert.match(readableResultText('**重点** 与 `code`'),/<strong>重点<\/strong> 与 <code>code<\/code>/);
  assert.match(readableResultText('`**这不是加粗**`'),/<code>\*\*这不是加粗\*\*<\/code>/);
});

test('long legacy bodies expose a labeled preview and keep every character available in full reading',()=>{
  const body='甲'.repeat(600)+'\n\n'+'😀'.repeat(120)+'\n\n真正的最后一行。';
  const html=taskResultCard({text:body});
  assert.match(html,/内容预览/);assert.match(html,/<summary>阅读完整结果<\/summary>/);
  assert.match(html,/真正的最后一行。/);assert.ok(html.includes('😀'.repeat(120)));
  assert.equal(resultPreview('😀😀😀',2),'😀😀…');
  assert.equal(taskResultCard({text:'字'.repeat(RESULT_TEXT_LIMIT+1)}),'');
});

test('structured brief and actions never replace the full result or activate untrusted text',()=>{
  const p=presentation();p.title='<img src=x>';p.actions[0].text='<script>bad()</script>';
  const html=taskResultCard({text:'完整来源正文的末尾。',resultPresentation:p});
  assert.match(html,/&lt;img src=x&gt;/);assert.match(html,/&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(html,/完整来源正文的末尾。/);assert.match(html,/为什么这样安排/);
  assert.doesNotMatch(html,/<img|<script/);
  const fallback=taskResultCard({text:'保留旧正文',resultPresentation:{...p,version:3}});
  assert.match(fallback,/保留旧正文/);assert.doesNotMatch(fallback,/准备休息/);
});

test('a sync redraw preserves expanded sections, keyboard focus and scroll only for the same result',()=>{
  const detail=(key,open)=>{const summary={focused:false,focus(){this.focused=true;}};return {dataset:{resultDisclosure:key},open,querySelector:()=>summary,summary};};
  const before=[detail('section-0',false),detail('full',true)],after=[detail('section-0',false),detail('full',false)];
  let result={id:'event-message-same',querySelectorAll:()=>before};const root={querySelector:()=>result};
  const reading=captureResultReading(root,{activeElement:before[1].summary,scrollY:1200});
  result={id:'event-message-same',querySelectorAll:()=>after};let scroll;
  assert.equal(restoreResultReading(root,reading,{scrollTo:value=>{scroll=value;}}),true);
  assert.equal(after[1].open,true);assert.equal(after[0].open,false);assert.equal(after[1].summary.focused,true);assert.equal(scroll.top,1200);
  after[1].open=false;after[1].summary.focused=false;result.id='event-message-another';
  assert.equal(restoreResultReading(root,reading),false);assert.equal(after[1].open,false);assert.equal(after[1].summary.focused,false);
  assert.equal(captureResultReading({querySelector:()=>null}),null);
});

// 上游结果正文可冻结页面主线程：原来的标题正则 `(.+?)\s*#*\s*$` 在这种行上灾难性回溯。
test('a heading-shaped line with a long space run stays linear',()=>{
  const line='# a'+' '.repeat(8000)+'b';
  const started=process.hrtime.bigint();
  const html=readableResultText(line);
  const ms=Number(process.hrtime.bigint()-started)/1e6;
  assert.ok(ms<1000,`标题行解析耗时 ${ms.toFixed(1)} ms，超过 1 s 说明仍在回溯`);
  assert.equal(html,`<h3>a${' '.repeat(8000)}b</h3>`,'整行是标题正文，闭合标记只在行尾生效');
});

test('closing hashes and surrounding spaces are trimmed from a heading',()=>{
  assert.equal(readableResultText('## Title ##'),'<h3>Title</h3>');
  assert.equal(readableResultText('### 标题  ###  '),'<h3>标题</h3>');
  assert.equal(readableResultText('## a # b ##'),'<h3>a # b</h3>');
  assert.equal(readableResultText('####### 七级不是标题'),'<p>####### 七级不是标题</p>');
  assert.equal(readableResultText('    #### 缩进四格不是'),'<p>    #### 缩进四格不是</p>');
});
