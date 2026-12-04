// Optional browser acceptance. Run from any directory with Playwright and Chromium installed.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname} from 'node:path';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const web=new URL('../../../web/',import.meta.url);
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css',
  '.png':'image/png','.webmanifest':'application/manifest+json'};
let unavailableFile;
const server=createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const name=pathname==='/'?'index.html':pathname.slice(1);
  if(!/^[\w.-]+$/.test(name)||!(extname(name) in types))return res.writeHead(404).end();
  if(name===unavailableFile)return res.writeHead(503).end('Temporary maintenance');
  try {
    const bytes=await readFile(new URL(name,web));
    res.writeHead(200,{'content-type':types[extname(name)],'cache-control':'no-store'}).end(bytes);
  } catch {res.writeHead(404).end();}
});
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH});
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const url='http://127.0.0.1:'+server.address().port+'/';
  const context=await browser.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  await page.goto(url);
  await page.waitForSelector('.goal-card');
  await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller));
  for(const filename of ['index.html','app.mjs']) {
    unavailableFile=filename;
    const start=Date.now();
    const response=await page.reload();
    assert.equal(response.status(),200);
    await page.waitForSelector('.goal-card',{timeout:5000});
    console.log(filename,'503 fallback opened the home screen in',Date.now()-start,'ms');
    unavailableFile=undefined;
    await page.reload();
    await page.waitForSelector('.goal-card');
  }
  // The optional public deployment is exercised in a separate, unpaired browser context.
  const demo=process.argv[2]?await browser.newPage({viewport:{width:390,height:844}}):page;
  if(demo!==page)await demo.goto(process.argv[2]);
  const click=action=>demo.locator('[data-action="'+action+'"]').first().click();
  await click('connect-health');
  await click('health-demo');
  assert.ok(Number(await demo.getByRole('progressbar').getAttribute('aria-valuenow'))>0);
  await click('clear-health-data');
  const finance=async()=>{
    await click('goal-menu-toggle');
    await demo.locator('[data-goal-id=finance]').click();
  };
  await finance();
  await click('connect-finance');
  const balance=async()=>Number((await demo.locator('.goal-numbers strong').innerText()).replace(/[^0-9]/g,''));
  const before=await balance();
  await click('finance-event');
  assert.equal(await balance(),before+800);
  await demo.reload();
  await demo.waitForSelector('.goal-card');
  if(!await demo.locator('[data-action=finance-event]').count())await finance();
  assert.equal(await balance(),before+800);
  await click('new-goal');
  assert.match(await demo.locator('[data-agent-connection] summary').innerText(),/iPhone/);
  assert.ok(await demo.locator('#pair-form [name=code]').isDisabled());
  await click('agent-back');
  await click('open-settings');
  assert.match(await demo.locator('[aria-label="Along 服务"]').innerText(),/iPhone/);
  assert.ok(await demo.locator('#pair-form button').isDisabled());
  console.log('Health demo, savings update, reload and both pairing entry points passed.');
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
