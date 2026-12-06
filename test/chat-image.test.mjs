import test from 'node:test';
import assert from 'node:assert/strict';

// 聊天图片（ATS-216）：客户端只负责本地准备与上传引用，字节不进事件队列、不进 localStorage。
// 这里覆盖三件事：信封允许且只允许可选 attachment_id；本地转码的尺寸、编码与上限口径；
// 上传走同一条配对桥，并且失败时消息不入队。

globalThis.localStorage = {
  _m: new Map(),
  getItem(key) { return this._m.has(key) ? this._m.get(key) : null; },
  setItem(key, value) { this._m.set(key, String(value)); },
  removeItem(key) { this._m.delete(key); },
};
globalThis.window = {};
globalThis.btoa = value => Buffer.from(value, 'binary').toString('base64');

const {validateEnvelope, assembleEnvelope} = await import(new URL('../web/event-envelope.mjs', import.meta.url));
const {fitWithin, encodeBase64, prepareChatImage, CHAT_IMAGE_MAX_BYTES, CHAT_IMAGE_MAX_EDGE, DEFAULT_IMAGE_TEXT} =
  await import(new URL('../web/chat-image.mjs', import.meta.url));

const base = {
  event_id: 'evt-1', schema_version: '1', event_type: 'along.user_message',
  occurred_at: '2026-12-05T08:00:00Z', timezone: 'Asia/Shanghai',
  payload: {event_type: 'along.user_message', text: '看看这张图'},
};

test('user_message 载荷接受可选 attachment_id，并拒绝其它多余字段', () => {
  assert.equal(validateEnvelope(base), null);
  assert.equal(validateEnvelope({...base, payload: {...base.payload, attachment_id: 'img_abc123'}}), null);
  assert.match(validateEnvelope({...base, payload: {...base.payload, attachment_id: 'bad id'}}), /attachment_id/);
  assert.match(validateEnvelope({...base, payload: {...base.payload, data_base64: 'AAAA'}}), /载荷字段不符/);
  assert.match(validateEnvelope({...base, payload: {...base.payload, attachment_id: 'img_a', extra: 1}}), /载荷字段不符/);
});

test('组装时保留调用方给定的 event_id，图片引用与它绑定', () => {
  const assembled = assembleEnvelope({...base, event_id: 'evt-fixed', payload: {...base.payload, attachment_id: 'img_abc123'}});
  assert.equal(assembled.ok, true);
  assert.equal(assembled.envelope.event_id, 'evt-fixed');
  assert.equal(assembled.envelope.payload.attachment_id, 'img_abc123');
});

test('等比缩放只压长边，且不放大本来够小的图', () => {
  assert.deepEqual(fitWithin(100, 50), {width: 100, height: 50});
  assert.deepEqual(fitWithin(4096, 2048), {width: CHAT_IMAGE_MAX_EDGE, height: 1024});
  assert.deepEqual(fitWithin(1000, 4000), {width: 512, height: 2048});
  assert.equal(fitWithin(0, 10), null);
});

test('Base64 编码是规范形式：解码后重新编码逐字节相同', () => {
  const bytes = new Uint8Array(5000).map((_, index) => index % 256);
  const encoded = encodeBase64(bytes);
  assert.equal(Buffer.from(encoded, 'base64').toString('base64'), encoded);
  assert.deepEqual(Array.from(Buffer.from(encoded, 'base64')), Array.from(bytes));
});

/** 注入式 IO：解码、画布与编码都由测试给，Node 里不需要 DOM。 */
function io({width, height, sizes}) {
  const encoded = [...sizes];
  return {
    async decode() { return {width, height, source: {}, release() {}}; },
    canvas(w, h) { return {width: w, height: h, getContext: () => ({drawImage() {}})}; },
    async encode(_canvas, mediaType) {
      const size = encoded.shift();
      if (size === undefined) throw Error('no more encodes');
      return new Uint8Array(size).fill(1);
    },
  };
}

test('照片按 JPEG 编码，截图优先保持 PNG，超限时退回 JPEG 质量阶梯', async () => {
  const photo = await prepareChatImage({type: 'image/jpeg'}, io({width: 4000, height: 3000, sizes: [4096]}));
  assert.equal(photo.mediaType, 'image/jpeg');
  assert.equal(photo.width, CHAT_IMAGE_MAX_EDGE);
  assert.equal(photo.height, 1536);
  assert.equal(photo.bytes, 4096);

  const shot = await prepareChatImage({type: 'image/png'}, io({width: 800, height: 600, sizes: [2048]}));
  assert.equal(shot.mediaType, 'image/png');

  // PNG 超过上限时依次尝试 JPEG；第一次就落在上限内即可。
  const fallback = await prepareChatImage({type: 'image/png'}, io({width: 800, height: 600, sizes: [CHAT_IMAGE_MAX_BYTES + 1, 8192]}));
  assert.equal(fallback.mediaType, 'image/jpeg');
  assert.equal(fallback.bytes, 8192);
});

test('每一档都超限时给出可读提示，而不是把超限图片交给上传', async () => {
  await assert.rejects(
    () => prepareChatImage({type: 'image/jpeg'}, io({width: 800, height: 600, sizes: [CHAT_IMAGE_MAX_BYTES + 1, CHAT_IMAGE_MAX_BYTES + 1, CHAT_IMAGE_MAX_BYTES + 1]})),
    /图片太大/);
});

test('解码失败按可读提示抛出，不产生半成品', async () => {
  await assert.rejects(() => prepareChatImage({type: 'image/jpeg'}, {
    async decode() { throw Error('boom'); }, canvas() { return {}; }, async encode() { return new Uint8Array(1); },
  }), /无法读取/);
});

test('仅发图片时的默认文字在发送前可见，沿用非空文本约定', () => {
  assert.ok(DEFAULT_IMAGE_TEXT.trim().length > 0);
  assert.ok(DEFAULT_IMAGE_TEXT.length <= 800);
  assert.equal(validateEnvelope({...base, payload: {event_type: 'along.user_message', text: DEFAULT_IMAGE_TEXT, attachment_id: 'img_a'}}), null);
});

// 编码失败不是「图片太大」：把用户引向裁剪/换图，而真实原因是画布或编码器出错。
test('an encoder that throws or yields no bytes reports a processing failure, not an oversize image',async()=>{
  const {prepareChatImage,CHAT_IMAGE_ERRORS}=await import(new URL('../web/chat-image.mjs',import.meta.url));
  const io=(encode)=>({
    decode:async()=>({width:100,height:80,source:{},release(){}}),
    canvas:()=>({getContext:()=>({drawImage(){}})}),
    encode,
  });
  await assert.rejects(prepareChatImage({type:'image/jpeg'},io(async()=>{throw Error('canvas too large')})),new RegExp(CHAT_IMAGE_ERRORS.encode));
  await assert.rejects(prepareChatImage({type:'image/jpeg'},io(async()=>new Uint8Array(0))),new RegExp(CHAT_IMAGE_ERRORS.encode));
  // 对照：确实产出了字节但每一档都超限，仍然说图片太大。
  await assert.rejects(prepareChatImage({type:'image/jpeg'},io(async()=>new Uint8Array(2*1024*1024))),new RegExp(CHAT_IMAGE_ERRORS.tooLarge));
});
