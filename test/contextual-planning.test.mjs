import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanHealthContext} from '../web/contextual-planning.mjs';
import {setSnapshot,initialState} from '../web/health.mjs';

// Synthetic observations test the transport contract, not the quality of a live Agent's judgment.
const baseline={selectedTypes:['sleep','workout'],workoutMinutes:210,sleepMinutes:480,
  capturedAt:'2026-11-11T04:00:00Z',sleepSummary:{windowDays:7,daysWithData:7,averageMinutes:470,
    latestNightMinutes:480,latestWakeAt:'2026-11-11T03:00:00Z'},
  workoutSummary:{windowDays:28,todayMinutes:90,yesterdayMinutes:30,patterns:[{activity:'yoga',weekday:1,hour:12,count:4,recentCount:1,averageMinutes:45}]}};
test('only selected aggregates cross the boundary, with unknown values preserved',()=>{
  const context=cleanHealthContext({...baseline,selectedTypes:['workout'],rawSamples:[{secret:'sample'}],sleepMinutes:0});
  assert.equal(context.sleepMinutes,null);
  assert.equal(context.sleepSummary,null);
  assert.equal(context.rawSamples,undefined);
  assert.equal(cleanHealthContext({selectedTypes:'workout',workoutMinutes:12}).workoutMinutes,null);
  assert.equal(cleanHealthContext({selectedTypes:['sleep'],sleepMinutes:null}).sleepMinutes,null);
  const state=setSnapshot(initialState(),baseline,'healthkit');
  assert.equal(state.snapshot.workoutSummary.patterns[0].activity,'yoga');
  assert.equal(state.snapshot.sleepSummary.daysWithData,7);
  assert.equal(state.snapshot.capturedAt,baseline.capturedAt);
});
