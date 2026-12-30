// 语音输入（首版）的纯规则：会话 ID、事件形状、草稿拼接与上限、提示文案。
// 这里不碰 DOM，app.mjs 只负责把网页上的动作和原生回调接到这些规则上。

// 输入框沿用 800 字上限（web/app.mjs 的 textarea maxlength）。
export const VOICE_TEXT_LIMIT = 800;

// 每次录音只有一个终态；只有 done 带文字。
export const VOICE_TERMINAL_STATES = ['done', 'empty', 'error', 'cancelled'];
export const VOICE_ACTIVE_STATES = ['requesting', 'listening', 'transcribing'];

export function isTerminalVoiceState(state) {
  return VOICE_TERMINAL_STATES.includes(state);
}

// 原生回调的形状校验：会话 ID 与状态必须是我们认的那几种，文字只在成功终态才收。
export function normalizeVoiceEvent(event) {
  if (!event || typeof event !== 'object') return null;
  const {sessionId, state, text, code} = event;
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) return null;
  if (!VOICE_TERMINAL_STATES.includes(state) && !VOICE_ACTIVE_STATES.includes(state)) return null;
  const normalized = {sessionId, state, text: null, code: null};
  if (state === 'done') {
    if (typeof text !== 'string' || !text.trim()) return null;
    normalized.text = text.trim();
  }
  if (typeof code === 'string' && code) normalized.code = code;
  return normalized;
}

// 录音会话 ID：只用来把一次录音和它的结果对上，原生侧按同样的形状收紧。
export function newVoiceSessionId() {
  const random = globalThis.crypto?.randomUUID?.();
  if (typeof random === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(random)) return random;
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const CJK = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

// 中文之间直接接上；两侧都是拉丁字母/数字时补一个空格，避免把两个词粘在一起。
export function joinTranscript(current, text) {
  const base = typeof current === 'string' ? current : '';
  const addition = typeof text === 'string' ? text.trim() : '';
  if (!addition) return base;
  if (!base) return addition;
  const last = base.slice(-1), first = addition.slice(0, 1);
  if (/\s/.test(last) || /\s/.test(first)) return base + addition;
  if (CJK.test(last) || CJK.test(first)) return base + addition;
  return `${base} ${addition}`;
}

// 超限时不动草稿：让用户先缩短原文，转写文字不写进去。
export function appendTranscript(current, text) {
  const base = typeof current === 'string' ? current : '';
  const value = joinTranscript(base, text);
  if (value.length > VOICE_TEXT_LIMIT) return {ok: false, reason: 'overflow', value: base};
  return {ok: true, value};
}

const DENIED = {
  microphone_denied: '没有麦克风权限，请在系统设置里允许后重试',
  speech_denied: '没有语音识别权限，请在系统设置里允许后重试',
};

// 终态文案；cancelled 不打扰用户（多半是用户自己取消或切走了）。
export function voiceMessage(state, code) {
  if (state === 'cancelled') return null;
  if (state === 'empty') return '没有听清，请再说一次';
  if (state !== 'error') return null;
  if (typeof code === 'string' && Object.hasOwn(DENIED, code)) return DENIED[code];
  switch (code) {
    case 'on_device_unavailable': return '这台设备暂不支持本机语音识别，可以继续打字';
    case 'no_input': return '没有可用的麦克风，可以继续打字';
    case 'not_foreground': return '回到前台后再点一次麦克风';
    case 'timeout': return '语音识别没有完成，请重试';
    case 'no_speech': return '没有听到说话，请重试';
    default: return '语音识别没有完成，请重试';
  }
}

// 需要给「打开设置」入口的失败：只有权限被拒才值得把用户带去系统设置。
export function voiceNeedsSettings(state, code) {
  return state === 'error' && typeof code === 'string' && Object.hasOwn(DENIED, code);
}
