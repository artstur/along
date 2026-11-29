import {numberLikeTarget} from './goal-agent-core.mjs?v=140';

const MODULE_KINDS = new Set(['summary', 'fact_list', 'chips', 'metric']);
const TASK_STATES = new Set(['temporary', 'planned', 'deferred']);
const METRIC_SOURCES = {
  health: new Set(['workoutMinutes', 'sleepMinutes', 'weightKg']),
  finance: new Set(['saved']),
  custom: new Set(),
};

function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(`${label}格式不正确`);
  return value;
}

function text(value, label, max, {optional = false} = {}) {
  // 可选字段「缺失」与「为空」是同一件事：不该因为一个空标签把整份内容作废。
  if (optional&&(value==null||(typeof value==='string'&&!value.trim()))) return '';
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw Error(`${label}格式不正确`);
  return value.trim();
}

function list(value, label, max) {
  if (!Array.isArray(value) || value.length > max) throw Error(`${label}格式不正确`);
  return value;
}

function id(value, label) {
  const clean = text(value, label, 64);
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(clean)) throw Error(`${label}格式不正确`);
  return clean;
}

// 指标目标写成数字字符串时（"120"、"10,000"）它就是那个数字：不能绕过范围
// 校验，也不能因为类型不是 number 就丢掉进度条。不是数字的说明文字只用来显示。
// 数字规则来自共享契约层（和目标提案用的是同一份），不能各写一套。
function metricTargetValue(raw,limit) {
  const parsed=numberLikeTarget(raw);
  if (typeof parsed==='number') {
    if (!Number.isFinite(parsed)||parsed<=0||parsed>limit) throw Error('指标目标格式不正确');
    return parsed;
  }
  return text(raw, '指标目标', 60);
}

function cleanModule(value, domain) {
  const module = object(value, '页面模块');
  const kind = text(module.kind, '模块类型', 20);
  if (!MODULE_KINDS.has(kind)) throw Error('页面包含未允许的模块类型');
  const base = {kind, id:id(module.id, '模块 ID'), title:text(module.title, '模块标题', 60)};
  if (kind === 'summary') return {...base, content:text(module.content, '摘要内容', 500)};
  if (kind === 'fact_list') {
    return {...base, items:list(module.items, '事实列表', 6).map(item => {
      const pair=object(item, '事实项');
      return {label:text(pair.label, '事实标签', 40), value:text(pair.value, '事实内容', 180)};
    })};
  }
  if (kind === 'chips') return {...base, items:list(module.items, '标签列表', 8).map(item=>text(item, '标签', 32))};
  const source=text(module.source, '指标来源', 30);
  if (!METRIC_SOURCES[domain]?.has(source)) throw Error('指标来源不受信任');
  const limit=domain==='finance'?10000000:10080;
  const target=metricTargetValue(module.target,limit);
  return {...base, source, target, unit:text(module.unit, '指标单位', 20, {optional:true}), note:text(module.note, '指标说明', 180, {optional:true})};
}

function cleanTask(value) {
  const task=object(value, '动态任务');
  const state=text(task.state, '任务状态', 20);
  if (!TASK_STATES.has(state)) throw Error('任务状态不受支持');
  if (task.kind!=null&&!['agent_action','reminder','recommendation'].includes(task.kind)) throw Error('未知的任务类型');
  if (task.kind==='reminder' && (typeof task.scheduledFor!=='string'||!/(Z|[+-]\d\d:\d\d)$/i.test(task.scheduledFor)||!Number.isFinite(Date.parse(task.scheduledFor)))) throw Error('提醒需要带时区的日期和时间');
  return {
    id:id(task.id, '任务 ID'), when:text(task.when, '任务时间', 80), title:text(task.title, '任务标题', 100),
    detail:text(task.detail, '任务说明', 300), state,...(task.kind?{kind:task.kind}:{}),
    ...(task.kind==='reminder'?{scheduledFor:new Date(task.scheduledFor).toISOString()}:{}),
  };
}

function cleanConnection(value) {
  const connection=object(value, '推荐连接');
  return {
    id:id(connection.id, '连接 ID'),
    name:text(connection.name, '连接名称', 60),
    reason:text(connection.reason, '推荐原因', 240),
    capability:text(connection.capability, '连接能力', 160),
    status:'recommended',
  };
}

export function validateAdaptiveLayout(value, domain='health') {
  if (!['health','finance','custom'].includes(domain)) throw Error('目标类型无效');
  const layout=object(value, '个性化页面');
  if (layout.version !== 1) throw Error('个性化页面版本不受支持');
  const modules=list(layout.modules, '页面模块', 6).map(item=>cleanModule(item,domain));
  const tasks=list(layout.tasks, '动态任务', 6).map(cleanTask);
  // 待确认问题是可选列表：没给就当没有，不能因此把整份目标空间作废（和推荐连接一致）。
  const questions=list(layout.questions ?? [], '待确认问题', 6).map(item=>text(item, '待确认问题', 240));
  const connections=list(layout.connections??[], '推荐连接', 4).map(cleanConnection);
  const ids=[...modules.map(item=>item.id),...tasks.map(item=>item.id),...connections.map(item=>item.id)];
  if (new Set(ids).size !== ids.length) throw Error('页面模块 ID 重复');
  return {
    version:1,
    title:text(layout.title, '页面标题', 80),
    badge:text(layout.badge, '页面状态', 40, {optional:true}),
    summary:text(layout.summary, '页面摘要', 600),
    modules,
    tasks,
    questions,
    connections,
  };
}

export function safeAdaptiveLayout(value, domain='health') {
  try { return validateAdaptiveLayout(value,domain); }
  catch { return null; }
}
