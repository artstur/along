// 聊天图片的本地准备（ATS-216）：选图只在本地处理，点发送才上传。
//
// 浏览器与 Node 双端共享（AGENTS.md §2）：这里只有纯函数与注入式 IO，真机解码/编码由调用方给，
// 所以测试能在 Node 里跑完尺寸、编码、上限与错误文案这些真正会变的行为。
//
// 口径：长边最多 2048 px，编码后最多 1 MiB，输出只允许 JPEG 或 PNG。重画到 canvas 再导出即去掉 EXIF
// 等元数据，照片的拍摄位置不会跟着图片走。

export const CHAT_IMAGE_MAX_EDGE = 2048;
export const CHAT_IMAGE_MAX_BYTES = 1024 * 1024;
/** 仅发图片时使用的默认文字：发送前在输入区可见，沿用原来的「非空文本」约定。 */
export const DEFAULT_IMAGE_TEXT = '请看这张图片。';
const JPEG_QUALITIES = [0.85, 0.7, 0.55];

/** 用户可见的失败原因；文案只说下一步怎么做，不泄漏内部细节。 */
export const CHAT_IMAGE_ERRORS = {
  decode: '这张图片无法读取，请换一张。',
  encode: '图片处理失败，请换一张或稍后重试。',
  tooLarge: '图片太大，请换一张或裁剪后重试。',
};

/** 等比缩到长边不超过 `maxEdge`；已经够小就原样返回。 */
export function fitWithin(width, height, maxEdge = CHAT_IMAGE_MAX_EDGE) {
  const longest = Math.max(width, height);
  // 任一边不是正整数都按「读不出这张图」处理：零宽高会让后面的画布与上传都失去意义。
  if (!Number.isFinite(longest) || longest <= 0 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 规范化 Base64（与 Agent 侧同口径：解码后重新编码必须逐字节相同）。分块编码，避免长字符串撑爆调用栈。 */
export function encodeBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

/** 浏览器里的解码与编码实现；测试注入替身，不依赖 DOM。 */
export function browserImageIo() {
  return {
    async decode(file) {
      const bitmap = await createImageBitmap(file);
      return { width: bitmap.width, height: bitmap.height, source: bitmap, release: () => bitmap.close?.() };
    },
    canvas(width, height) {
      const element = document.createElement('canvas');
      element.width = width;
      element.height = height;
      return element;
    },
    async encode(canvas, mediaType, quality) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, mediaType, quality));
      if (!blob) throw Error(CHAT_IMAGE_ERRORS.encode);
      return new Uint8Array(await blob.arrayBuffer());
    },
  };
}

/**
 * 把用户选中的文件变成可上传的 `{mediaType, dataBase64, width, height, bytes}`。
 * 选图取消或失败时抛出的 Error.message 已是用户可读的提示，调用方直接显示即可。
 */
export async function prepareChatImage(file, io = browserImageIo()) {
  if (!file || typeof file !== 'object') throw Error(CHAT_IMAGE_ERRORS.decode);
  let decoded;
  try { decoded = await io.decode(file); }
  catch { throw Error(CHAT_IMAGE_ERRORS.decode); }
  try {
    const size = fitWithin(decoded.width, decoded.height);
    if (!size) throw Error(CHAT_IMAGE_ERRORS.decode);
    const canvas = io.canvas(size.width, size.height);
    const context = canvas.getContext?.('2d');
    if (!context) throw Error(CHAT_IMAGE_ERRORS.encode);
    // 重画到新画布再导出：输出不含原始 EXIF，拍摄时间与位置都不会跟着图片走。
    context.drawImage(decoded.source, 0, 0, size.width, size.height);
    // 截图与图标保持 PNG 的无损边缘，照片走 JPEG；哪一种超限都退回 JPEG 的质量阶梯。
    const preferred = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const attempts = preferred === 'image/png'
      ? [['image/png', undefined], ...JPEG_QUALITIES.map(quality => ['image/jpeg', quality])]
      : JPEG_QUALITIES.map(quality => ['image/jpeg', quality]);
    // 编码抛错或产出 0 字节都不是「超限」：只有确实产出了字节且每一档都超限，才说图片太大。
    let produced=false;
    for (const [mediaType, quality] of attempts) {
      let bytes;
      try { bytes = await io.encode(canvas, mediaType, quality); }
      catch { continue; }
      if (bytes.length === 0) continue;
      produced=true;
      if (bytes.length <= CHAT_IMAGE_MAX_BYTES) {
        return { mediaType, bytes: bytes.length, width: size.width, height: size.height, dataBase64: encodeBase64(bytes) };
      }
    }
    throw Error(produced ? CHAT_IMAGE_ERRORS.tooLarge : CHAT_IMAGE_ERRORS.encode);
  } finally { decoded.release?.(); }
}
