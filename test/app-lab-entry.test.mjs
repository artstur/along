import test from 'node:test';
import assert from 'node:assert/strict';
import {installDomStub} from './dom-stub.mjs';

test('the health goal page no longer opens the retired experiment',async()=>{
  const dom=installDomStub({});
  await import('../web/app.mjs');
  assert.doesNotMatch(dom.app.innerHTML,/data-action="open-lab"|查看目标变化实验/);
  const home=dom.app.innerHTML;
  await dom.click({action:'open-lab'});
  assert.equal(dom.app.innerHTML,home);
});
