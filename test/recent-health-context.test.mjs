import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanHealthContext} from '../web/contextual-planning.mjs';
import {initialState,setSnapshot} from '../web/health.mjs';

const previous={startAt:'2026-10-27T16:00:00Z',endAt:'2026-11-03T16:00:00Z',daysWithData:6,value:472};
const recent={startAt:previous.endAt,endAt:'2026-11-10T16:00:00Z',daysWithData:5,value:411};
const raw={contextReviewAllowed:true,comparisonHistoryAllowed:true,selectedTypes:['sleep','workout'],capturedAt:'2026-11-11T04:00:00Z',
  sleepMinutes:450,workoutMinutes:135,recentHistory:{
    sleep:{recent:{...recent,rawSamples:['unshared']},previous},
    workout:{recent:{...recent,daysWithData:2,value:140,count:3},previous:{...previous,daysWithData:1,value:40,count:1}},
    weight:{recent:{...recent,value:61},previous:{...previous,value:60}}}};
test('selected recent windows survive iPhone storage with only allowed summaries',()=>{
  const stored=setSnapshot(initialState(),raw,'healthkit').snapshot;
  const shared=cleanHealthContext(stored);
  assert.deepEqual(shared.recentHistory.sleep,{recent,previous});
  assert.equal(shared.recentHistory.workout.recent.count,3);
  assert.ok(!Object.hasOwn(shared.recentHistory,'weight'));
  const oldConsent=cleanHealthContext({...raw,comparisonHistoryAllowed:false});
  assert.deepEqual(Object.keys(oldConsent.recentHistory),['workout']);
  assert.equal(oldConsent.comparisonHistoryAllowed,false);
  const withoutConsent=setSnapshot(initialState(),{...raw,contextReviewAllowed:false},'healthkit').snapshot;
  assert.equal(withoutConsent.recentHistory,undefined);
  assert.equal(cleanHealthContext(withoutConsent).recentHistory,null);
});

test('compares only contiguous closed seven-day windows and preserves sparse coverage or missing observations',()=>{
  const observe=(p,r)=>cleanHealthContext({...raw,recentHistory:{sleep:{previous:p,recent:r}}}).recentHistory?.sleep;
  assert.equal(observe(previous,{...recent,startAt:'2026-11-01T16:00:00Z'}),undefined);
  assert.equal(observe(previous,{...recent,endAt:'2026-11-12T16:00:00Z'}),undefined);
  assert.equal(observe(previous,{...recent,daysWithData:8}),undefined);
  assert.equal(observe({...previous,startAt:'2026-10-20T16:00:00Z',endAt:'2026-10-27T16:00:00Z'},recent),undefined);
  assert.equal(observe(previous,{...recent,daysWithData:0,value:0}).recent.value,null);
  assert.equal(observe({...previous,daysWithData:1},recent).previous.daysWithData,1);
});
