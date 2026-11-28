import test from 'node:test';
import assert from 'node:assert/strict';
import {safeAdaptiveLayout} from '../web/adaptive-ui.mjs';
import {validateGoalReply, numberLikeTarget} from '../web/goal-agent-core.mjs';

const baseLayout={
  version:1,title:'方案',badge:'试运行',summary:'摘要',
  modules:[{kind:'summary',id:'plan',title:'方案',content:'内容'}],
  tasks:[{id:'t1',when:'今天',title:'任务',detail:'说明',state:'temporary'}],
  questions:[],
};

test('invalid recommendations fail layout validation',()=>{
  const cases=[
    ['缺 capability',{id:'duolingo',name:'Duolingo',reason:'理由'}],
    ['名称超长',{id:'d',name:'名'.repeat(61),reason:'理由',capability:'能力'}],
    ['id 带空格',{id:'Duolingo Course',name:'课程',reason:'理由',capability:'能力'}],
    ['理由超长',{id:'d',name:'名',reason:'理'.repeat(241),capability:'能力'}],
    ['名称是对象',{id:'d',name:{a:1},reason:'理由',capability:'能力'}],
  ];
  for (const [label,connection] of cases) {
    assert.equal(safeAdaptiveLayout({...baseLayout,connections:[connection]},'health'),null,label);
  }
});

test('a number like target with a thousands separator becomes that number',()=>{
  assert.equal(numberLikeTarget('10,000'),10000);
  assert.equal(numberLikeTarget('120'),120);
  assert.equal(numberLikeTarget('不是数字'),'不是数字','不是数字的说明文字原样留着');
  assert.equal(numberLikeTarget(120),120);
});

test('goal validation rejects text envelopes and layout validation rejects non-text questions',()=>{
  assert.throws(()=>validateGoalReply('{"reply":"好"}','custom'),/格式不正确/);
  assert.equal(safeAdaptiveLayout({...baseLayout,questions:[{}]},'health'),null);
  assert.deepEqual(safeAdaptiveLayout({...baseLayout,questions:['有效问题']},'health').questions,['有效问题']);
});
