// Copy this test into the companion Agent checkout's tests/ directory before running Vitest.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { request } from 'node:https'
import { createServer as portProbe, type AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { startRuntime } from './fixtures/host.ts'
import { alongKind } from '../src/sources/along.ts'

const userId='u_12340001',deviceId='d_12340001'
const repo=resolve(process.env.ALONG_REPO??'../Along')
const importFromAlong=(file:string)=>import(/* @vite-ignore */ pathToFileURL(join(repo,file)).href)

function phoneCall(directory:string,port:number,path:string,body?:unknown,token?:string) {
  return new Promise<{status:number,json:any}>((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:body===undefined?'GET':'POST',agent:false,
      // Trust only this fixture's generated leaf. The connection always targets loopback.
      ca:readFileSync(join(directory,'cert.pem')),checkServerIdentity:()=>undefined,
      headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})}},res=>{
      let raw='';res.on('data',chunk=>{raw+=chunk})
      res.on('end',()=>{try{resolve({status:res.statusCode!,json:JSON.parse(raw)})}catch(error){reject(error)}})
    })
    req.setTimeout(10_000,()=>req.destroy(Error('Host request timed out')))
    req.on('error',reject)
    req.end(body===undefined?undefined:JSON.stringify(body))
  })
}

async function startHost(dir:string,agentPort:number,onFinished:(fn:()=>Promise<void>)=>void) {
  const probe=portProbe()
  await new Promise<void>(resolve=>probe.listen(0,'127.0.0.1',resolve))
  const port=(probe.address() as AddressInfo).port
  await new Promise<void>(resolve=>probe.close(()=>resolve()))
  const processHandle=spawn(process.execPath,[join(repo,'host/agent-host.mjs')],{
    env:{PATH:process.env.PATH,HOME:dir,ALONG_AGENT_STATE_DIR:dir,ALONG_AGENT_HOST:'127.0.0.1',
      ALONG_AGENT_PORT:String(port),ALONG_SUPERAGENT_URL:'http://127.0.0.1:'+agentPort,
      ALONG_BRIDGE_TOKEN_FILE:join(dir,'bridge-token'),ALONG_EVENT_INGEST:'on'},stdio:'ignore'})
  const stopped=new Promise<void>(resolve=>processHandle.once('exit',()=>resolve()))
  onFinished(async()=>{
    if (processHandle.exitCode!==null||processHandle.signalCode!==null) return
    processHandle.kill('SIGTERM')
    const timeout=setTimeout(()=>processHandle.kill('SIGKILL'),3000)
    try {await stopped} finally {clearTimeout(timeout)}
  })
  await vi.waitFor(async()=>expect((await phoneCall(dir,port,'/health')).status).toBe(200),{timeout:15_000})
  return port
}

it('delivers a chat, one background calculation, and one manual completion through the paired Host',async({onTestFinished})=>{
 const h=await startRuntime(s=>s.saveSettings({...s.settings(),sources:{along:{enabled:true,config:{}},github:{enabled:false,config:{}}}}))
 onTestFinished(()=>h.stop())
 h.runtime.sources.register(alongKind)
 const settings=h.runtime.store.settings()
 h.runtime.store.saveSettings({...settings,sources:{along:{enabled:true,config:{}},github:{enabled:false,config:{}}},policy:{...settings.policy,sources:{along:{allowed:[{id:userId}],admission:{}}}}})
 const store=h.runtime.along!.service.alongStore
 const dir=join(h.directory,'isolated-host');mkdirSync(dir)
 const token=randomBytes(32).toString('hex'), key=h.runtime.along!.bridgeToken
 writeFileSync(join(dir,'bridge-token'),key,{mode:0o600})
 writeFileSync(join(dir,'pairings.json'),JSON.stringify([{hash:createHash('sha256').update(token).digest('hex'),user_id:userId,device_id:deviceId}]),{mode:0o600})
 const relay=createServer(async(req,res)=>{
   try {
    const path=req.url!.replace('/along-source/api/','');let raw=''; for await(const part of req) raw+=part
    const {status,body}=await h.alongApi(req.method!,path,raw?JSON.parse(raw):undefined,req.headers as any);
    res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body))
   } catch {res.writeHead(500);res.end('{}')}
 })
 await new Promise(resolve=>relay.listen(0,'127.0.0.1',resolve));
 onTestFinished(()=>new Promise<void>(resolve=>relay.close(()=>resolve())))
 const hostProcess=await startHost(dir,(relay.address() as AddressInfo).port,onTestFinished)
 const ids:string[]=[],acks:number[]=[]
 const api=async(path:string,body:unknown)=>{const r=await phoneCall(dir,hostProcess,path,body,token)
  expect(r.status, path).toBe(200)
  if(path==='/events')ids.push(r.json.event_id)
  if(path==='/sync/ack')acks.push(...body.seqs)
  return r.json
 }
 expect(await api('/connection/status',{})).toMatchObject({ready:true,eventProtocol:1})
 const {installDomStub}=await importFromAlong('test/dom-stub.mjs')
 const {createEventWorkspace}=await importFromAlong('web/event-workspace.mjs')
 installDomStub()
 window.AlongAgentBridge={request:input=>api(input.path,input.body)}
 const ws=createEventWorkspace({config:{baseURL:'https://localhost:'+hostProcess,token,bindingScopeId:'synthetic-device',userId},canSync:()=>true,canReset:()=>true,onNotifications:async()=>{}})
 onTestFinished(()=>ws.dispose())
 await ws.sync();expect(ws.view().error).toBeFalsy()
 await ws.submit('帮我算一下4200元预算减去1350元房租和860元生活费后还剩多少，马上算。');await ws.sync({afterCurrent:true})
 expect(ws.view().error).toBeFalsy();expect(ids).toHaveLength(1)
 const firstId=ids[0]

 await h.runtime.pump();await h.runtime.idle()
 const candidate='along:'+userId+':'+firstId
 await vi.waitFor(()=>expect(store.getDelivery(candidate)?.status).toBe('delivered'),{timeout:10_000})
 const route=await h.route({kind:'accept',trigger_id:candidate,title:'核算预算余额',worktree_name:'budget-trigger',acknowledgement:'开始核算。'})
 const planner='worker-'+(route.ticket as {ticket_id:string}).ticket_id
 await h.runtime.idle();await vi.waitFor(()=>expect(h.tools.has(planner)).toBe(true))
 for(const name of ['along_task_context','along_calculate','along_source_read','along_task_finish'])expect(h.tools.get(planner)?.has(name)).toBe(false)
 expect(h.tools.get(planner)?.has('along_calculation_preview')).toBe(true)
 const create={idempotency_key:'budget_create',base_revision:0,input_version:1,reason:'按用户要求立即计算预算余额',ops:[
  {op:'goal.create',domain:'custom',title:'核算预算余额',context:[]},
  {op:'task.create',content:'把本周预算写到清单上',trigger:{kind:'time',actor:'user',capability:'reminder'},scheduled_at:new Date(Date.now()+3600_000).toISOString(),reminder_plan:{state:'scheduled',source:'agent',explanation:'本周预算完成后检查。'}},
  {op:'task.create',content:'计算4200元预算扣除1350元房租和860元生活费后的余额',trigger:{kind:'immediate',actor:'agent',capability:'calculation'}}
 ]}
 const committed=await h.runTool(planner,'along_changes_commit',create)
 expect(committed,JSON.stringify(committed)).toMatchObject({status:'applied'})
 const goalId=store.conversationGoal(userId,firstId)!,task=store.listTasks(userId,{goalId},{limit:20}).items.find(t=>t.trigger?.actor==='agent')!
 expect(task.trigger).toMatchObject({kind:'immediate',state:'pending'})
 // The new goal's original planner must finish before its automatic task starts.
 await h.runtime.pump();await h.runtime.idle()
 expect(h.runtime.store.tickets.list().filter(t=>t.mandate.basis.via==='task_due')).toHaveLength(0)
 expect(await h.runTool(planner,'along_changes_commit',{idempotency_key:'no_preview_completion',base_revision:1,input_version:1,reason:'不能把计划或预览当执行完成',ops:[{op:'task.update',task_id:task.id,base_revision:task.currentRevision,fields:{status:'done'}}]})).toMatchObject({status:'invalid',reason:'task_completion_requires_executor'})
 await h.runTool(planner,'along_chat_reply',{text:'已安排立即核算，结果会保存在任务详情。'})
 await h.runTool(planner,'orchestrator_report',{state:'ready',summary:'已建立计算目标并持久安排立即执行'})
 await h.runtime.pump();await h.runtime.idle()
 const due=h.runtime.store.tickets.list().find(t=>t.mandate.basis.via==='task_due'&&!t.ended)!
 expect(due).toBeDefined()
 const worker='worker-'+due.id
 await vi.waitFor(()=>expect(h.tools.has(worker)).toBe(true))
 expect(h.tools.get(worker)?.has('along_calculation_preview')).toBe(false)
 expect(h.tools.get(worker)?.has('along_web_search')).toBe(false)
 expect(h.tools.get(worker)?.has('along_web_fetch')).toBe(false)
 expect(await h.runTool(worker,'along_task_context',{})).toMatchObject({task:{task_id:task.id},trigger:{kind:'immediate',actor:'agent',capability:'calculation'}})
 await expect(h.runTool(worker,'along_task_finish',{outcome:'keep',types:[],reason:'口算完成'})).rejects.toThrow('actual persisted tool receipt')
 const input={calculation:{quantities:[{name:'budget',value:'4200',unit:'CNY'},{name:'rent',value:'1350',unit:'CNY'},{name:'living',value:'860',unit:'CNY'}],steps:[{id:'after_rent',op:'subtract',inputs:['budget','rent']},{id:'balance',op:'subtract',inputs:['after_rent','living']}],result_step:'balance'}}
 const receipt=await h.runTool(worker,'along_calculate',input)
 expect(receipt).toMatchObject({persisted:true,reused:false,result:{value:'1990',unit:'CNY'}})
 expect(await h.runTool(worker,'along_calculate',input)).toMatchObject({receipt_id:receipt.receipt_id,reused:true})
 const finish={outcome:'keep',types:[],reason:'确定性工具已核算余额',calculation_receipt:receipt.receipt_id}
 expect(await h.runTool(worker,'along_task_finish',finish)).toMatchObject({status:'recorded',reused:false})
 expect(await h.runTool(worker,'along_task_finish',finish)).toMatchObject({reused:true})
 await h.runTool(worker,'orchestrator_report',{state:'ready',summary:'余额1990元，结果已保存'})
 expect(store.getTask(userId,task.id)?.status).toBe('done')
 expect(store.taskExecution(userId,task.id)).toMatchObject({count:1,records:[{kind:'calculation',outcome:'calculated',summary:'计算结果：1990 CNY'}]})
 const results=store.syncPage(userId,0,200).items.filter(i=>(i.payload as {calculation_receipt_id?:string}).calculation_receipt_id)
 expect(results).toHaveLength(1)
 expect(results[0]).toMatchObject({taskId:task.id,payload:{text:'计算结果：1990 CNY\n其他核算结果：2850 CNY',notification:{kind:'task_result'}}})
 expect(store.conversationContextPage(userId,goalId,undefined,100).items.map(m=>m.text)).toEqual([
  '帮我算一下4200元预算减去1350元房租和860元生活费后还剩多少，马上算。',expect.stringContaining('安排了'),'已安排立即核算，结果会保存在任务详情。'
 ])
 await h.runtime.pump();await h.runtime.idle()
 expect(h.runtime.store.tickets.list().filter(t=>t.mandate.basis.via==='task_due')).toHaveLength(1)
 await ws.sync({afterCurrent:true});expect(ws.view().error).toBeFalsy();ws.select(goalId)
 const view=ws.view(),manual=view.goals[goalId].tasks.find(t=>t.content==='把本周预算写到清单上')!
 expect(view.goals[goalId].tasks.find(t=>t.id===task.id)).toMatchObject({status:'done'})
 expect(view.messages.some(m=>m.taskId===task.id&&m.text.includes('1990'))).toBe(true)
 await ws.completeTask(manual.id);await ws.sync({afterCurrent:true})
 expect(ws.view().error).toBeFalsy();expect(ids.length).toBeGreaterThan(1)
 expect(store.getTask(userId,manual.id)).toMatchObject({status:'done'})
 expect(ws.view().goals[goalId].tasks.find(t=>t.id===manual.id)).toMatchObject({status:'done'})
 expect(acks.length).toBeGreaterThan(0)
 expect(ids).toHaveLength(2)
 expect(new Set(ids).size).toBe(2)
},50_000)
