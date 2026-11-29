import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

// Bug#14：输入框聚焦后，原生壳不能在每次滚动时强制回顶，否则会与持续滑动手势竞争。
// 不变量：普通 scroll 不复位；键盘引起视口 resize 时仍抵消 iOS 的文档滚动。
test('native scrolling stays continuous while viewport resize still corrects keyboard displacement', async () => {
  const dom=installDomStub();
  location.protocol='along:';
  document.documentElement.classList={add(){}};
  let resets=0;
  window.scrollY=0;
  window.scrollTo=()=>{resets++;window.scrollY=0;};
  await import('../web/app.mjs?native-input-scroll');

  resets=0;
  window.scrollY=120;
  await dom.fireWindow('scroll');
  assert.equal(resets,0,'普通滚动事件不能强制把文档拉回顶部');
  assert.equal(window.scrollY,120,'连续滑动时保留当前文档位置');

  await dom.fireWindow('resize');
  assert.equal(resets,1,'视口尺寸变化仍要修正键盘造成的文档位移');
  assert.equal(window.scrollY,0);
});
