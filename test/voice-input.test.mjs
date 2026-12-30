import test from 'node:test';
import assert from 'node:assert/strict';
import {VOICE_TEXT_LIMIT,appendTranscript,isTerminalVoiceState,joinTranscript,newVoiceSessionId,normalizeVoiceEvent,voiceMessage,voiceNeedsSettings} from '../web/voice-input.mjs';

test('只有成功终态带文字，形状不对的回调一律不认',()=>{
  assert.deepEqual(normalizeVoiceEvent({sessionId:'s1',state:'listening'}),{sessionId:'s1',state:'listening',text:null,code:null});
  assert.deepEqual(normalizeVoiceEvent({sessionId:'s1',state:'done',text:'  你好  '}),{sessionId:'s1',state:'done',text:'你好',code:null});
  assert.equal(normalizeVoiceEvent({sessionId:'s1',state:'done'}),null,'成功终态没有文字就不认');
  assert.equal(normalizeVoiceEvent({sessionId:'s1',state:'done',text:'   '}),null);
  assert.equal(normalizeVoiceEvent({sessionId:'s1',state:'error',text:'不该带文字'}).text,null,'失败终态不带文字');
  assert.deepEqual(normalizeVoiceEvent({sessionId:'s1',state:'error',code:'timeout'}),{sessionId:'s1',state:'error',text:null,code:'timeout'});
  assert.equal(normalizeVoiceEvent({sessionId:'s1',state:'unknown'}),null,'未知状态不认');
  assert.equal(normalizeVoiceEvent({sessionId:'has space',state:'done',text:'x'}),null,'会话 ID 形状收紧');
  assert.equal(normalizeVoiceEvent(null),null);
  assert.equal(normalizeVoiceEvent('done'),null);
});

test('终态只有四种，非终态不算结束',()=>{
  assert.deepEqual(['done','empty','error','cancelled'].filter(isTerminalVoiceState).length,4);
  assert.equal(isTerminalVoiceState('listening'),false);
  assert.equal(isTerminalVoiceState('requesting'),false);
  assert.equal(isTerminalVoiceState('transcribing'),false);
});

test('会话 ID 落在原生侧认的形状里',()=>{
  for (let i=0;i<50;i++) assert.match(newVoiceSessionId(),/^[A-Za-z0-9_-]{1,64}$/);
});

test('转写接到草稿后面：中文直接接上，拉丁词之间补一个空格',()=>{
  assert.equal(joinTranscript('','我想养成散步的习惯'),'我想养成散步的习惯');
  assert.equal(joinTranscript('补充：','下雨时就在家走十五分钟'),'补充：下雨时就在家走十五分钟');
  assert.equal(joinTranscript('note','hello'),'note hello');
  assert.equal(joinTranscript('note ','hello'),'note hello');
  assert.equal(joinTranscript('补充：','   '),'补充：','空转写不动草稿');
});

test('超限时草稿原文保持不变，交给用户先缩短',()=>{
  const full='字'.repeat(VOICE_TEXT_LIMIT);
  const overflow=appendTranscript(full,'再加一句');
  assert.equal(overflow.ok,false);
  assert.equal(overflow.reason,'overflow');
  assert.equal(overflow.value,full,'超限不能把草稿改短或改写');
  const fits=appendTranscript('字'.repeat(VOICE_TEXT_LIMIT-4),'再加一句');
  assert.equal(fits.ok,true);
  assert.equal(fits.value.length,VOICE_TEXT_LIMIT);
});

test('终态文案：权限被拒给出原因并要「打开设置」，取消不打扰用户',()=>{
  assert.equal(voiceNeedsSettings('error','microphone_denied'),true);
  assert.equal(voiceNeedsSettings('error','speech_denied'),true);
  assert.equal(voiceNeedsSettings('error','timeout'),false);
  assert.equal(voiceNeedsSettings('done',null),false);
  assert.match(voiceMessage('error','microphone_denied'),/麦克风权限/);
  assert.match(voiceMessage('error','on_device_unavailable'),/继续打字/);
  assert.match(voiceMessage('empty',null),/没有听清/);
  assert.equal(voiceMessage('cancelled','interrupted'),null);
  assert.equal(voiceMessage('done',null),null);
});

test('未知错误码只回落通用文案，不读原型链上的键',()=>{
  for (const code of ['constructor','toString','__proto__','hasOwnProperty']) {
    assert.equal(voiceMessage('error',code),'语音识别没有完成，请重试',code);
    assert.equal(voiceNeedsSettings('error',code),false,code);
  }
});
