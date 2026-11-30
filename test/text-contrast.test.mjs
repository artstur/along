import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
function declarations(selector) {
  const escaped=selector.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const match=css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match,`missing CSS rule: ${selector}`);
  return match[1];
}
function value(selector,property) {
  const match=declarations(selector).match(new RegExp(`(?:^|;)\\s*${property}:\\s*([^;]+)`));
  assert.ok(match,`missing ${property} for ${selector}`);
  return match[1].trim();
}
function luminance(hex) {
  const normalized=hex.replace(/^#([\da-f])([\da-f])([\da-f])$/i,'#$1$1$2$2$3$3');
  const channels=normalized.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i)?.slice(1).map(channel=>parseInt(channel,16)/255);
  assert.ok(channels,`expected a three- or six-digit hex color, got ${hex}`);
  const linear=channels.map(channel=>channel<=0.04045?channel/12.92:((channel+0.055)/1.055)**2.4);
  return 0.2126*linear[0]+0.7152*linear[1]+0.0722*linear[2];
}
function contrast(foreground,background) {
  const first=luminance(foreground),second=luminance(background);
  return (Math.max(first,second)+0.05)/(Math.min(first,second)+0.05);
}

const cases=[
  ['unselected task tabs meet body-text contrast on the page', '.task-tabs button',[':root']],
  ['empty-state guidance meets body-text contrast in conversations and task lists', '.agent-empty',[':root','.task-list']],
  ['goal units meet body-text contrast on their card', '.goal-numbers span',['.goal-card']],
];
for (const [name,selector,backgrounds] of cases) test(name,()=>{
  const foreground=value(selector,'color');
  for (const container of backgrounds) {
    const background=value(container,'background');
    const ratio=contrast(foreground,background);
    assert.ok(ratio>=4.5,`${selector} on ${container}: ${foreground} / ${background} = ${ratio.toFixed(2)}:1`);
  }
});
