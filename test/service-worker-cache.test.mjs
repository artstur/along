import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../web/sw.js',import.meta.url),'utf8');
const version=/along-shell-v(\d+)/.exec(source)[1];
const name='along-shell-v'+version;
const scope='https://along.test/along/';
const app=scope+'app.mjs';
const current=app+'?v='+version;

function worker(entries=[],fetch=async()=>{ throw Error('offline'); }) {
  const listeners={};
  const stores=new Map();
  const key=request=>typeof request==='string'?new URL(request,scope).href:request.url;
  function store(name) {
    if(!stores.has(name))stores.set(name,new Map());
    return stores.get(name);
  }
  for(const [url,body,cache=name] of entries)store(cache).set(url,new Response(body));
  const caches={
    async open(cache) {
      return {put:async(request,response)=>{store(cache).set(key(request),response);}};
    },
    async match(request,{cacheName,ignoreSearch}={}) {
      const target=key(request);
      for(const [cache,items] of stores) {
        if(cacheName&&cache!==cacheName)continue;
        for(const [url,response] of items) {
          if(target===url||(ignoreSearch&&target.split('?')[0]===url.split('?')[0]))return response.clone();
        }
      }
    },
  };
  const self={registration:{scope},location:new URL(scope),addEventListener:(type,fn)=>{listeners[type]=fn;}};
  vm.runInNewContext(source,{self,caches,Response,URL,fetch});
  return async(url,method='GET')=>{
    let response;
    listeners.fetch({request:{url,method},respondWith:promise=>{response=promise;}});
    return response;
  };
}

test('the offline shell still serves files that carry the current version query',async()=>{
  const request=worker([[app,'cached-app']]);
  assert.equal(await (await request(current)).text(),'cached-app');
});

test('the exact versioned entry wins over the unversioned precache',async()=>{
  const request=worker([[app,'base'],[current,'exact']]);
  assert.equal(await (await request(current)).text(),'exact');
});

test('a temporary origin failure serves the cached home and versioned module, then recovers',async()=>{
  let available=false;
  const request=worker([[scope,'home'],[app,'module']],async url=>{
    const res=new Response(available?'online':'maintenance',{status:available?200:503});
    Object.defineProperty(res,'url',{value:url});
    return res;
  });
  assert.equal(await (await request(scope)).text(),'home');
  assert.equal(await (await request(current)).text(),'module');
  available=true;
  assert.equal(await (await request(current)).text(),'online');
});

test('cache misses and definitive or redirected HTTP responses retain their original status and body',async()=>{
  for(const [status,entries,redirected] of [[503,[],false],[404,[[app,'module']],false],[403,[[app,'module']],false],[503,[[app,'module']],true]]) {
    const original=new Response('upstream detail',{status});
    Object.defineProperty(original,'redirected',{value:redirected});
    const request=worker(entries,async()=>original);
    assert.equal(await request(current),original);
  }
});

test('an unavailable module cannot be replaced by a different shell version or origin cache',async()=>{
  const request=worker([[current,'foreign','other-app'],[app,'this shell']]);
  assert.equal(await (await request(current)).text(),'this shell');
  assert.equal((await request(app+'?v='+(Number(version)+1))).status,503);
});

test('the shell never intercepts the event API, other origins, or non-GET requests',async()=>{
  const request=worker([[app,'module']]);
  assert.equal(await request(scope+'events'),undefined);
  assert.equal(await request('https://example.test/along/app.mjs'),undefined);
  assert.equal(await request(app,'POST'),undefined);
});
