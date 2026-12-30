import {cleanHealthContext, METRICS} from './contextual-planning.mjs?v=177';
export const KEY = 'along.health.v1';
export const initialState = () => ({version: 1, source: null, snapshot: null, goals: []});
export function loadState(raw) {
  try { const value = JSON.parse(raw); return value?.version === 1 && Array.isArray(value.goals)
    ? {...value, goals: value.goals.filter(goal => goal !== null && typeof goal === 'object' && !Array.isArray(goal))} : initialState(); }
  catch { return initialState(); }
}
const SUMMARY_KEYS=['steps','workoutMinutes','workoutCount','weightKg','sleepMinutes','activeEnergyKcal','restingHeartRate','wristTemperatureC'];
export function summaryHasData(snapshot) {
  // 口径与原生 hasReadableValue（ios/AlongHealth/Sources/HealthModels.swift）一致：睡眠摘要也算读到的数据。
  // 只选睡眠、最近一夜没记录但一周有记录时，原生允许导入；比较历史没下发（comparisonHistoryAllowed 为假）
  // 时网页手里只有这份摘要，会说「本机读不到数值」。
  // workoutSummary 不计入：原生门禁不含它，且它非空时 workoutMinutes 必然非空（HealthKitReader.recentWorkouts）。
  return !!snapshot && (SUMMARY_KEYS.some(key=>snapshot[key]!=null)||
    snapshot.sleepSummary!=null||
    Object.values(snapshot.recentHistory||{}).some(pair=>pair?.recent?.value!=null||pair?.previous?.value!=null));
}
export function setSnapshot(state, input, source) {
  if (!['demo', 'healthkit'].includes(source)) throw Error('未知数据来源');
  // 只收 number 与非空字符串：Number('') 与 Number(' ') 都是 0，会把「没读到」显示成「0 步」，
  // 也会让下面的空读保护失效（0 != null 算有数据）。布尔、数组、对象一律按缺失处理。
  const optionalNumber = value => value == null ? null : (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) ? Number(value) : null;
  const data = {steps: optionalNumber(input?.steps), workoutMinutes: optionalNumber(input?.workoutMinutes), workoutCount: optionalNumber(input?.workoutCount), weightKg: optionalNumber(input?.weightKg), sleepMinutes: optionalNumber(input?.sleepMinutes), activeEnergyKcal: optionalNumber(input?.activeEnergyKcal), restingHeartRate: optionalNumber(input?.restingHeartRate), wristTemperatureC: optionalNumber(input?.wristTemperatureC)};
  if (Object.values(data).some(value => value !== null && (!Number.isFinite(value) || value < 0))) throw Error('健康数据格式不正确');
  // 上限用 contextual-planning 的同一份 METRICS：原来只挡 3 个字段，steps / workoutMinutes /
  // workoutCount / weightKg / sleepMinutes 能存下 1e15，而 context 里同一指标是 null。
  if (Object.entries(data).some(([key,value]) => value !== null && value > METRICS[key][1])) throw Error('健康数据超出合理范围');
  const selectedTypes=source==='healthkit' && Array.isArray(input?.selectedTypes) ? input.selectedTypes.filter(type=>['steps','workout','activeEnergy','weight','restingHeartRate','wristTemperature','sleep'].includes(type)) : null;
  const context=cleanHealthContext({...input,selectedTypes});
  const background=source==='healthkit'&&input?.contextReviewAllowed===true&&input?.backgroundReviewAllowed===true&&
    (input.backgroundReviewGoalKey==='health'||/^custom:[A-Za-z0-9_:-]{1,90}$/.test(input.backgroundReviewGoalKey||''));
  const snapshot={backgroundReviewAllowed:background,backgroundReviewGoalKey:background?input.backgroundReviewGoalKey:null,...data, selectedTypes, contextReviewAllowed:source==='healthkit'&&input?.contextReviewAllowed===true,capturedAt:context.capturedAt,
    sleepSummary:context.sleepSummary,workoutSummary:context.workoutSummary,
    comparisonHistoryAllowed:source==='healthkit'&&input?.contextReviewAllowed===true&&context.comparisonHistoryAllowed,
    ...(source==='healthkit'&&input?.contextReviewAllowed===true&&context.recentHistory?{recentHistory:context.recentHistory}:{}),updatedAt:new Date().toISOString()};
  // 空读数（撤销授权、读取失败）不等于「用户没有数据」，不能拿它覆盖已经有的摘要。
  // 不看 contextReviewAllowed：撤销授权时旧快照正是带着这个授权的，用它当「空读有意义」的
  // 代理，恰好在最常见的撤销场景下把保护关掉。
  if (!summaryHasData(snapshot) && summaryHasData(state.snapshot)) return state;
  return {...state, source, snapshot};
}
