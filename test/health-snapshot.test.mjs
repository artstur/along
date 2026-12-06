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
