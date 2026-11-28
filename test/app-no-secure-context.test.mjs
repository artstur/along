import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installDomStub} from './dom-stub.mjs';

async function withoutCrypto(value,run) {
  const original=globalThis.crypto;
  Object.defineProperty(globalThis,'crypto',{value,configurable:true});
  try { await run(); }
  finally { Object.defineProperty(globalThis,'crypto',{value:original,configurable:true}); }
}

for (const [label,value] of [['no randomUUID',{}],['no crypto',undefined]]) {
  test(`event chat can send when the WebView has ${label}`,async()=>{
    const requests=[];
    const dom=installDomStub({storage:{'along.agent.v1':JSON.stringify({
      baseURL:'https://along.example.com',token:'a'.repeat(64),bindingScopeId:'scope',
    })}});
    document.visibilityState='visible';
    window.AlongAgentBridge={request:async ({path,body})=>{
      if (path==='/connection/status') return {along:true,ready:true,eventProtocol:1,userId:'u_crypto'};
      if (path==='/sync') return {items:[]};
      if (path==='/events') {
        requests.push(body);
        return {event_id:body.event_id,status:'accepted'};
      }
      throw Error(path);
    }};
    await withoutCrypto(value,async()=>{
      await import(`../web/app.mjs?${encodeURIComponent(label)}`);
      await new Promise(resolve=>setTimeout(resolve,0));
      await dom.click({action:'new-goal'});
      assert.match(dom.app.innerHTML,/id="agent-form"/);
      await dom.submit();
      assert.equal(requests.length,1);
      assert.equal(requests[0].event_type,'along.user_message');
    });
  });
}

test('the injected iOS bridge script does not touch a bare crypto identifier',()=>{
  const source=readFileSync(new URL('../ios/AlongHealth/Sources/AlongShellView.swift',import.meta.url),'utf8');
  assert.doesNotMatch(source,/[^.\w]crypto\?\.randomUUID/,'crypto 整个不存在时可选链也救不了，必须走 globalThis');
});
