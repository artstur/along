import test from 'node:test';
import assert from 'node:assert/strict';
import {initialState, setSnapshot, summaryHasData} from '../web/health.mjs';

test('an empty HealthKit read does not wipe the summary already on the device',()=>{
  const state=setSnapshot(initialState(),{steps:6842,workoutMinutes:75},'demo');
  const empty=setSnapshot(state,{steps:null,workoutMinutes:null,workoutCount:null,selectedTypes:[]},'healthkit');
  assert.equal(empty.snapshot.workoutMinutes,75,'撤销授权后的空读数不该清掉已有摘要');
  assert.equal(empty.source,'demo');
  const real=setSnapshot(state,{steps:7000,workoutMinutes:80},'healthkit');
  assert.equal(real.snapshot.workoutMinutes,80);
  assert.equal(real.source,'healthkit');
});

test('a sleep summary counts as data: the web must agree with the native import gate',()=>{
  // 只选睡眠、最近一夜没有记录但一周有记录：原生 hasReadableValue 允许导入（sleepSummary != nil）。
  // 比较历史没下发时网页手里只有这份摘要，也必须认它，否则设置页会说「本机读不到数值」，
  // 和原生显示的「5/7 天有记录」矛盾。
  const sleepOnly={selectedTypes:['sleep'],capturedAt:'2026-12-06T09:00:00Z',contextReviewAllowed:true,
    sleepSummary:{windowDays:7,daysWithData:5,averageMinutes:470,averageThroughAt:'2026-12-06T09:00:00Z',
      latestWindowOpen:true,latestNightMinutes:null,previousNightMinutes:430}};
  const adopted=setSnapshot(initialState(),sleepOnly,'healthkit');
  assert.equal(summaryHasData(adopted.snapshot),true,'睡眠摘要就是读到的数据');
});

test('an empty read on a device without data still leaves the snapshot empty',()=>{
  const empty=setSnapshot(initialState(),{steps:null,workoutMinutes:null},'healthkit');
  assert.equal(summaryHasData(empty.snapshot),false);
  assert.equal(empty.snapshot.workoutMinutes,null);
});

// 撤销授权时旧快照正是带着 contextReviewAllowed 的：拿它当「空读有意义」的代理，
// 恰好在最常见的撤销场景下把保护关掉。
test('a revoked read does not wipe a summary that was collected with context review allowed',()=>{
  const state=setSnapshot(initialState(),{steps:6000,workoutMinutes:75,contextReviewAllowed:true},'healthkit');
  assert.equal(summaryHasData(state.snapshot),true);
  const revoked=setSnapshot(state,{steps:null,workoutMinutes:null,selectedTypes:[],contextReviewAllowed:false},'healthkit');
  assert.equal(revoked.snapshot.steps,6000,'撤销授权后的空读数不该清掉已有摘要');
  assert.equal(revoked.snapshot.workoutMinutes,75);
});

// Number('') 与 Number(' ') 都是 0：会把「没读到」显示成「0 步」，并让空读保护失效。
test('a blank or non-numeric reading is missing, not zero',()=>{
  const blank=setSnapshot(initialState(),{steps:'',weightKg:' ',workoutMinutes:true},'healthkit');
  assert.equal(blank.snapshot.steps,null);
  assert.equal(blank.snapshot.weightKg,null);
  assert.equal(blank.snapshot.workoutMinutes,null);
  assert.equal(summaryHasData(blank.snapshot),false);
  // 真实数字与数字字符串仍然照收。
  const real=setSnapshot(initialState(),{steps:6000,workoutMinutes:'75'},'healthkit');
  assert.equal(real.snapshot.steps,6000);
  assert.equal(real.snapshot.workoutMinutes,75);
});

// 快照与 context 用同一份上限：原来只挡 3 个字段，其余 5 个能存下 1e15 而 context 里是 null。
test('every summary field shares the context bounds',()=>{
  for(const [key,value] of [['steps',1e15],['workoutMinutes',1e9],['workoutCount',1e9],['weightKg',1e9],['sleepMinutes',1e9]])
    assert.throws(()=>setSnapshot(initialState(),{[key]:value},'healthkit'),/超出合理范围/,`${key}=${value} 应被拒绝`);
  // 边界值仍然照收。
  const ok=setSnapshot(initialState(),{steps:200000,workoutMinutes:10080,workoutCount:1000,weightKg:1000,sleepMinutes:1440},'healthkit');
  assert.equal(ok.snapshot.steps,200000);
  assert.equal(ok.snapshot.workoutMinutes,10080);
  assert.equal(ok.snapshot.sleepMinutes,1440);
});
