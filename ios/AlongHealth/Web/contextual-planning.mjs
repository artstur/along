// Facts and transport only. Whether a change matters, and what to do about it,
// are decisions made by the Super Agent, not thresholds in this module.
const TYPES=['workout','steps','weight','sleep','activeEnergy','restingHeartRate','wristTemperature'];
// 每个指标的上限：[所属类型, 最大值]。导出给 health.mjs 的快照校验用同一份，
// 否则快照能存下 1e15 步而 context 里是 null，前端展示与 Agent 看到的口径不一致。
export const METRICS={workoutMinutes:['workout',10080],workoutCount:['workout',1000],sleepMinutes:['sleep',1440],
  steps:['steps',200000],weightKg:['weight',1000],activeEnergyKcal:['activeEnergy',20000],
  restingHeartRate:['restingHeartRate',250],wristTemperatureC:['wristTemperature',45]};
const number=(v,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max?v:null;
const text=(v,max=300)=>typeof v==='string'?v.trim().slice(0,max):'';
const stamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(v)&&Number.isFinite(Date.parse(v))?v:null;
const list=(v,max)=>Array.isArray(v)?v.slice(0,max):[];

// Local calendar weeks can cross a daylight-saving transition.
function historyWindow(value,type) {
  const startAt=stamp(value?.startAt),endAt=stamp(value?.endAt);
  if (!startAt||!endAt||![startAt,endAt].every(time=>/(Z|[+-]\d\d:\d\d)$/.test(time))) return null;
  const hours=(Date.parse(endAt)-Date.parse(startAt))/3_600_000;
  const daysWithData=value.daysWithData;
  if (Math.abs(hours-7*24)>2||!Number.isInteger(daysWithData)||daysWithData<0||daysWithData>7) return null;
  const max={sleep:1440,workout:10080,weight:1000}[type];
  const measured=daysWithData>0?number(value.value,max):null;
  const window={startAt,endAt,daysWithData,value:measured};
  if (type==='workout') window.count=daysWithData&&Number.isInteger(value.count)&&value.count>=daysWithData?number(value.count,1000):null;
  return window;
}

function recentHistory(raw,selectedTypes,capturedAt,comparisonHistoryAllowed) {
  const history={};
  for (const type of ['sleep','workout','weight']) {
    if (!selectedTypes.includes(type)||!raw?.[type]||(type!=='workout'&&!comparisonHistoryAllowed)) continue;
    const recent=historyWindow(raw[type].recent,type),previous=historyWindow(raw[type].previous,type);
    if (!recent||!previous||Date.parse(previous.endAt)!==Date.parse(recent.startAt)) continue;
    const age=Date.parse(capturedAt)-Date.parse(recent.endAt);
    if (!Number.isFinite(age)||age<0||age>26*3_600_000) continue;
    history[type]={recent,previous};
  }
  return Object.keys(history).length?history:null;
}

export function cleanHealthContext(value={}) {
  const selectedTypes=TYPES.filter(type=>Array.isArray(value?.selectedTypes)&&value.selectedTypes.includes(type));
  const next={source:'Apple Health 汇总',selectedTypes,capturedAt:stamp(value?.capturedAt||value?.updatedAt)};
  for (const [key,[type,max]] of Object.entries(METRICS)) next[key]=selectedTypes.includes(type)?number(value?.[key],max):null;
  next.sleepSummary=null;
  if (selectedTypes.includes('sleep')&&value?.sleepSummary&&typeof value.sleepSummary==='object') {
    const s=value.sleepSummary;
    next.sleepSummary={windowDays:number(s.windowDays,28),daysWithData:number(s.daysWithData,28),
      averageMinutes:number(s.averageMinutes,1440),latestWakeAt:stamp(s.latestWakeAt),
      latestSleepStartAt:stamp(s.latestSleepStartAt),latestNightMinutes:number(s.latestNightMinutes,1440),
      previousNightMinutes:number(s.previousNightMinutes,1440),wakeTimeSource:'last_recorded_sleep_end',
      averageThroughAt:stamp(s.averageThroughAt),latestWindowOpen:s.latestWindowOpen===true};
  }
  next.workoutSummary=null;
  if (selectedTypes.includes('workout')&&value?.workoutSummary&&typeof value.workoutSummary==='object') {
    const w=value.workoutSummary;
    next.workoutSummary={windowDays:number(w.windowDays,56),weekStartAt:stamp(w.weekStartAt),
      todayMinutes:number(w.todayMinutes,1440),todayCount:number(w.todayCount,100),yesterdayMinutes:number(w.yesterdayMinutes,1440),
      latestWorkoutAt:stamp(w.latestWorkoutAt),patterns:list(w.patterns,40).map(p=>({
        activity:text(p?.activity,50),weekday:number(p?.weekday,7),hour:number(p?.hour,23),
        count:number(p?.count,100),recentCount:number(p?.recentCount,100),averageMinutes:number(p?.averageMinutes,1440),lastObservedAt:stamp(p?.lastObservedAt),
      })).filter(p=>p.activity&&p.count!==null)};
  }
  next.comparisonHistoryAllowed=value?.comparisonHistoryAllowed===true;
  next.recentHistory=recentHistory(value?.recentHistory,selectedTypes,next.capturedAt,next.comparisonHistoryAllowed);
  return next;
}
