import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
function rule(selector){
  const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match,`missing style rule: ${selector}`);
  return match[1];
}

test('recommendation title and overall status form separate reading levels',()=>{
  assert.match(rule('.recommendation-heading'),/flex-direction:column/);
  assert.match(rule('.recommendation-heading'),/align-items:flex-start/);
  assert.doesNotMatch(rule('.recommendation-heading h2'),/flex:1/);
  assert.match(rule('.recommendation-heading > span'),/border-radius:999px/);
  assert.match(rule('.recommendation-heading > span'),/background:#f2f2f0/);
});

test('candidate status wraps and the feedback action aligns with card content',()=>{
  assert.match(rule('.recommendation-option summary > span'),/white-space:normal/);
  assert.match(rule('.recommendation-option summary > span'),/font-weight:400/);
  assert.match(rule('.recommendation-card > .agent-action'),/width:100%/);
  assert.match(rule('.recommendation-card > .agent-action'),/margin-top:16px/);
});
