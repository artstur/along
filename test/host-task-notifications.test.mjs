import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';

test('the paired Host registers notification devices and dispatches without a phone sync',()=>{
  const source=readFileSync(new URL('../host/agent-host.mjs',import.meta.url),'utf8');
  assert.ok(source.includes("'/notifications/device'"),'missing paired registration endpoint');
  assert.match(source,/setInterval\(.*dispatchNotifications/);
});

import {mkdtempSync,statSync,rmSync,chmodSync,symlinkSync,lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {taskNotifications} from '../host/task-notifications.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'along-notes-'));
  t.after(()=>rmSync(dir,{force:true,recursive:true}));
  const who={userId:'u_test',deviceId:'d_test'};
  let clock=Date.UTC(2026,9,11,1);
  const pages=[],sent=[];
  const options={dir,userId:'u_test',binding:()=>who,now:()=>clock,
    readPage:async (_,cursor)=>({items:pages.filter(item=>item.seq>cursor)}),
    send:async (device,route)=>{sent.push(route);return 'accepted';}};
  const input={token:'ab'.repeat(32),environment:'development',expectedUserId:who.userId,notificationScope:'ab'.repeat(32)};
  const item=(seq,kind='recommendation_ready')=>({
    seq,createdAt:new Date(clock+1).toISOString(),userId:who.userId,goalId:'g_test',taskId:'t_test',
    payload:{notification:{kind,event_id:'event:'+seq,revision:2},snapshot:{
      goal:{id:'g_test',status:'active',currentRevision:2},tasks:[{id:'t_test',goalId:'g_test',status:'open',currentRevision:2,content:'private task'}]}}});
  return {options,dir,input,who,pages,sent,item,tick:ms=>{clock+=ms;}};
}
test('a state directory that cannot be written answers 503 without leaking the server path',async t=>{
  if (process.getuid?.()===0) return t.skip('root 不受目录权限限制，这条在 root 下无法成立');
  const f=fixture(t);
  chmodSync(f.dir,0o500);
  // 夹具自己的清理可能先跑，目录已删时这次恢复要能容忍。
  t.after(()=>{try{chmodSync(f.dir,0o700);}catch{}});
  const service=taskNotifications(f.options);
  assert.throws(()=>service.register(f.who,f.input),error=>{
    assert.equal(error.status,503,'落盘失败是服务端故障：不能答 400（客户端不会重试）');
    assert.match(error.message,/稍后重试/);
    assert.doesNotMatch(error.message,/\/|notification-device/,'不能把服务器路径回给手机');
    return true;
  });
  chmodSync(f.dir,0o700);
});

test('saving never follows a planted temp symlink and the registration stays an owner-only regular file',async t=>{
  const f=fixture(t);
  const victim=join(f.dir,'victim.txt');
  writeFileSync(victim,'safe',{mode:0o600});
  symlinkSync(victim,join(f.dir,'notification-device.u_test.json.tmp'));
  const service=taskNotifications(f.options);
  assert.equal(service.register(f.who,f.input).remoteNotifications,true);
  assert.equal(readFileSync(victim,'utf8'),'safe','临时文件名被符号链接占用时不得写到链接目标');
  const saved=join(f.dir,'notification-device.u_test.json');
  assert.equal(lstatSync(saved).isFile(),true);
  assert.equal(lstatSync(saved).isSymbolicLink(),false);
  assert.equal(statSync(saved).mode&0o777,0o600);
});

test('restoring refuses a symlinked or group-readable registration file',async t=>{
  const f=fixture(t);
  const state={...f.who,notificationScope:f.input.notificationScope,token:f.input.token,environment:f.input.environment,enabledAt:f.options.now()-1,cursor:0,seen:[],queue:[],scheduled:[]};
  const victim=join(f.dir,'victim-state.json');
  writeFileSync(victim,JSON.stringify(state),{mode:0o600});
  const file=join(f.dir,'notification-device.u_test.json');
  symlinkSync(victim,file);
  assert.equal(taskNotifications(f.options).active(f.who),false,'不得通过符号链接读取状态');
  rmSync(file);
  writeFileSync(file,JSON.stringify(state),{mode:0o600});
  chmodSync(file,0o644);
  assert.equal(taskNotifications(f.options).active(f.who),false,'权限过宽的状态文件不启用通知');
});

test('offline retry, duplicate event, process restart and repeated phone sync preserve one routing receipt',async t=>{
  const f=fixture(t);
  const one=taskNotifications(f.options);
  assert.throws(()=>one.register(f.who,{...f.input,notificationScope:undefined}),/作用域/);
  one.register(f.who,f.input);
  f.pages.push(f.item(1),f.item(2,'task_result'));
  f.pages[1].payload.notification=f.pages[0].payload.notification;
  const receipt=one.decorate(f.who,{items:f.pages});
  assert.equal(receipt.items[0].remoteNotifications,true);
  const offline=taskNotifications({...f.options,send:async()=>{throw Error('offline');}});
  await offline.dispatch();
  f.tick(3000);
  const two=taskNotifications(f.options);
  await Promise.all([two.dispatch(),two.dispatch()]);
  await taskNotifications(f.options).dispatch();
  assert.deepEqual(f.sent,[{userId:'u_test',goalId:'g_test',taskId:'t_test',kind:'recommendation_ready',eventId:'event:1',revision:2}]);
  assert.deepEqual(two.decorate(f.who,{items:f.pages}),receipt);
  assert.equal(statSync(join(f.dir,'notification-device.u_test.json')).mode&0o777,0o600);
});
test('only the scoped registration restores the device cursor, queue and schedule',async t=>{
  const f=fixture(t),legacyFile=join(f.dir,'notification-device.json');
  const item=f.item(49);
  const state={...f.who,notificationScope:f.input.notificationScope,token:f.input.token,environment:f.input.environment,enabledAt:f.options.now()-1,cursor:49,
    seen:[{id:'event:48',expires:f.options.now()+10_000}],
    queue:[{route:{userId:f.who.userId,goalId:item.goalId,taskId:item.taskId,eventId:'event:49',revision:2,kind:'recommendation_ready'},
      attempts:0,createdAt:item.createdAt,expires:f.options.now()+10_000}],
    scheduled:[{goalId:item.goalId,taskId:item.taskId,revision:2,scheduledAt:new Date(f.options.now()+20_000).toISOString()}]};
  writeFileSync(legacyFile,JSON.stringify(state),{mode:0o600});
  assert.equal(taskNotifications(f.options).active(f.who),false);
  assert.ok(existsSync(legacyFile));
  const currentFile=join(f.dir,'notification-device.u_test.json');
  assert.equal(existsSync(currentFile),false);
  writeFileSync(currentFile,JSON.stringify(state),{mode:0o600});
  const cursors=[];
  const service=taskNotifications({...f.options,readPage:async(_who,cursor)=>{cursors.push(cursor);return {items:[]};}});
  assert.equal(service.active(f.who),true);
  assert.deepEqual(JSON.parse(readFileSync(join(f.dir,'notification-device.u_test.json'),'utf8')),state);
  assert.equal(readFileSync(legacyFile,'utf8'),JSON.stringify(state));
  await service.dispatch();
  assert.deepEqual(cursors,[49]);
  assert.deepEqual(f.sent.map(route=>route.eventId),['event:49']);
  assert.equal(taskNotifications(f.options).active(f.who),true);
});
test('only fresh, explicit and still relevant notices owned by this device are sent',async t=>{
  const f=fixture(t),service=taskNotifications(f.options);
  const before=f.item(1);
  f.tick(2000);
  service.register(f.who,f.input);
  f.pages.push(before,f.item(2),f.item(3),f.item(4),f.item(5,'task_result'));
  delete f.pages[1].payload.notification;
  f.pages[2].payload.snapshot.tasks[0].status='cancelled';
  f.pages[3].payload.snapshot.goal.status='archived';
  f.pages[4].payload.snapshot.tasks[0].status='done';
  f.pages[4].payload.calculation_receipt_id='calc_'+'a'.repeat(40);
  f.pages[4].payload.snapshot.tasks[0].execution={version:1,count:1,records:[{kind:'calculation',outcome:'calculated',calculationReceiptId:f.pages[4].payload.calculation_receipt_id}]};
  assert.equal(service.decorate(f.who,{items:[before]}).items[0].remoteNotifications,false);
  await service.dispatch();
  assert.deepEqual(f.sent.map(item=>item.eventId),['event:5']);
  f.pages.push(f.item(6));
  f.tick(11*60_000);
  await service.dispatch();
  assert.equal(f.sent.length,1);
});

test('a workspace reset retires queued notices and resumes at the new sync boundary',async t=>{
  const f=fixture(t);
  const old=f.item(1);
  let workspace;
  const service=taskNotifications({...f.options,readPage:async (_,cursor)=>({
    workspace,items:f.pages.filter(item=>item.seq>Math.max(cursor,workspace?.afterSeq??0)),
  }),send:async (device,route)=>{
    if (!workspace) return 'retry';
    f.sent.push(route);return 'accepted';
  }});
  service.register(f.who,f.input);
  f.pages.push(old);
  await service.dispatch();
  workspace={version:1,afterSeq:2};
  f.tick(3000);
  f.pages.push(f.item(3));
  await service.dispatch();
  assert.deepEqual(f.sent.map(route=>route.eventId),['event:3']);
  assert.deepEqual(service.decorate(f.who,{workspace,items:[]},{notificationFallback:true}).notificationFallback,[]);
});
test('a deleted goal cannot re-enter the notification queue or schedule after restart',async t=>{
  const f=fixture(t);
  const service=taskNotifications({...f.options,send:async()=> 'retry'});
  const kept=f.item(2);
  kept.goalId=kept.payload.snapshot.goal.id=kept.payload.snapshot.tasks[0].goalId='g_keep';
  service.register(f.who,f.input);
  f.pages.push(f.item(1),kept);
  await service.dispatch();
  const tombstone={...f.item(3),kind:'goal_updated',payload:{deleted:true,snapshot:{goal:{id:'g_test',status:'archived'}}}};
  const page=service.decorate(f.who,{items:[tombstone]},{notificationFallback:true});
  assert.deepEqual(page.notificationFallback.map(route=>route.goalId),['g_keep']);
  const reopened=taskNotifications(f.options);
  const reminder=goalId=>({goalId,taskId:'t_test',revision:2,scheduledAt:new Date(f.options.now()+20_000).toISOString()});
  assert.equal(reopened.scheduled(f.who,{...f.input,reminders:[reminder('g_test'),reminder('g_keep')]}).accepted,1);
  f.pages.push(tombstone,f.item(4));
  f.tick(3_000);
  await reopened.dispatch();
  assert.deepEqual(f.sent,[]);
  const state=JSON.parse(readFileSync(join(f.dir,'notification-device.u_test.json'),'utf8'));
  assert.deepEqual(state.queue.map(entry=>entry.route.goalId),['g_keep']);
  assert.deepEqual(state.scheduled.map(entry=>entry.goalId),['g_keep']);
  assert.equal(state.cursor,4);
});
test('revocation during fetch, re-pairing, absent provider and invalid device stay scoped',async t=>{
  const f=fixture(t);
  let resolve;
  const service=taskNotifications({...f.options,readPage:()=>new Promise(r=>{resolve=r;})});
  assert.throws(()=>service.register(f.who,{...f.input,expectedUserId:'other'}),/绑定/);
  service.register(f.who,f.input);
  const flight=service.dispatch();
  assert.equal(service.register(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,enabled:false}).remoteNotifications,false);
  resolve({items:[f.item(1)]});
  await flight;
  assert.equal(f.sent.length,0);
  service.register(f.who,f.input);
  assert.equal(service.decorate({...f.who,deviceId:'new'},{items:[]}).remoteNotifications,false);
  const disabled=taskNotifications({...f.options,send:null});
  assert.equal(disabled.register(f.who,f.input).remoteNotifications,false);
  const invalid=taskNotifications({...f.options,send:async()=>'invalid_device'});
  f.pages.push(f.item(1));
  await invalid.dispatch();
  assert.equal(invalid.decorate(f.who,{items:f.pages}).remoteNotifications,false);
});

import {generateKeyPairSync,verify} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {createApnsProvider} from '../host/apns.mjs';
test('Apple request uses ES256, the signed environment and a generic alert with a stable collapse ID',async t=>{
  const f=fixture(t);
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const path=join(f.dir,'test.p8');
  writeFileSync(path,privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const env={ALONG_APNS_KEY_FILE:path,ALONG_APNS_TEAM_ID:'ABCDEFGHIJ',ALONG_APNS_KEY_ID:'1234567890'};
  const requests=[];
  const provider=createApnsProvider(env,authority=>{
    const client=new EventEmitter();
    client.unref=()=>{};
    client.request=headers=>{
      const stream=new EventEmitter();
      stream.setEncoding=()=>{};
      stream.end=data=>{
        requests.push({authority,headers,body:JSON.parse(data)});
        stream.emit('response',{':status':200});
        stream.emit('end');
      };
      return stream;
    };
    return client;
  });
  const route={userId:f.who.userId,eventId:'result:1',goalId:'g1',revision:1,kind:'task_result'};
  for (let i=0;i<2;i++) assert.equal(await provider(f.input,route,Date.now()+60000),'accepted');
  const {headers,body,authority}=requests[0];
  assert.equal(authority,'https://api.sandbox.push.apple.com');
  assert.equal(headers['apns-topic'],'com.artstur.along');
  const project=readFileSync(new URL('../ios/AlongHealth.xcodeproj/project.pbxproj',import.meta.url),'utf8');
  const bundleIds=[...project.matchAll(/PRODUCT_BUNDLE_IDENTIFIER = ([^;]+);/g)].map(match=>match[1]);
  assert.deepEqual(bundleIds,[headers['apns-topic'],headers['apns-topic']]);
  assert.equal(headers['apns-push-type'],'alert');
  assert.equal(headers['apns-collapse-id'],requests[1].headers['apns-collapse-id']);
  const anotherScope='cd'.repeat(32);
  assert.equal(await provider({...f.input,notificationScope:anotherScope},route,Date.now()+60000),'accepted');
  assert.equal(requests[2].body.along.notificationScope,anotherScope);
  assert.notEqual(headers['apns-collapse-id'],requests[2].headers['apns-collapse-id']);
  assert.deepEqual(body,{aps:{alert:{title:'Along 任务有了结果',body:'打开查看详情'},sound:'default'},along:{...route,notificationScope:f.input.notificationScope}});
  const [head,claims,sig]=headers.authorization.slice(7).split('.');
  assert.equal(JSON.parse(Buffer.from(head,'base64url')).alg,'ES256');
  assert.equal(JSON.parse(Buffer.from(claims,'base64url')).iss,env.ALONG_APNS_TEAM_ID);
  assert.equal(verify('sha256',Buffer.from(head+'.'+claims),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')),true);
});

test('APNs refusal after a phone sync can hand off on an empty page until the phone acknowledges',async t=>{
  const f=fixture(t);
  const first=taskNotifications({...f.options,send:async()=>'invalid_device'});
  first.register(f.who,f.input);
  f.pages.push(f.item(1));
  assert.equal(first.decorate(f.who,{items:f.pages}).items[0].remoteNotifications,true);
  await first.dispatch();
  const next=taskNotifications(f.options);
  const sync=receipts=>next.decorate(f.who,{items:[]},{notificationFallback:true,notificationReceipts:receipts});
  assert.equal(sync([]).notificationFallback[0].eventId,'event:1');
  next.register(f.who,f.input);
  f.tick(4000);
  await next.dispatch();
  assert.equal(f.sent.length,0);
  assert.equal(sync([]).notificationFallback.length,1);
  assert.deepEqual(sync(['event:1']).notificationFallback,[]);
  assert.equal(next.decorate(f.who,{items:f.pages}).items[0].remoteNotifications,true);
});
test('a newer task revision supersedes both queued recommendation and task-result retries',async t=>{
  const f=fixture(t);
  let offline=true;
  const one=taskNotifications({...f.options,send:async(...args)=>{
    if (offline) throw Error('offline');
    return f.options.send(...args);
  }});
  one.register(f.who,f.input);
  f.pages.push(f.item(1),f.item(2,'task_result'));
  await one.dispatch();
  const updated=f.item(3);
  updated.payload.notification.revision=3;
  updated.payload.snapshot.tasks[0].currentRevision=3;
  f.pages.push(updated);
  f.tick(4000);offline=false;
  await one.dispatch();
  assert.deepEqual(f.sent.map(n=>n.eventId),['event:3']);
});
test('an actual iOS scheduling receipt suppresses the same due occurrence; an unseen next-day task gets a remote alert',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);
  one.register(f.who,f.input);
  const scheduledAt=new Date(f.options.now()+1000).toISOString();
  const occurrence={goalId:'g_test',taskId:'t_test',revision:2,scheduledAt};
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[occurrence]});
  f.tick(1100);
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[]});
  const due=f.item(1,'reminder_due');
  due.payload.notification.scheduled_at=scheduledAt;
  due.payload.snapshot.tasks[0].scheduledAt=scheduledAt;
  f.pages.push(due);
  await one.dispatch();
  assert.equal(f.sent.length,0);
  f.tick(86400_000);
  const tomorrow=f.item(2,'reminder_due');
  tomorrow.payload.notification.scheduled_at=new Date(f.options.now()).toISOString();
  tomorrow.payload.snapshot.tasks[0].previousDailyOccurrence=tomorrow.payload.notification.scheduled_at;
  f.pages.push(tomorrow);
  const next=taskNotifications(f.options);
  await next.dispatch();
  assert.deepEqual(f.sent.map(n=>[n.eventId,n.kind]),[['event:2','reminder_due']]);
});
test('a manual change of time invalidates an offline due notice before retry',async t=>{
  const f=fixture(t);
  let attempts=0;
  const service=taskNotifications({...f.options,send:async()=>{attempts++;throw Error('offline');}});
  service.register(f.who,f.input);
  const due=f.item(1,'reminder_due');
  const oldTime=new Date(f.options.now()).toISOString();
  due.payload.notification.scheduled_at=oldTime;
  due.payload.snapshot.tasks[0].scheduledAt=oldTime;
  f.pages.push(due);
  await service.dispatch();
  assert.equal(attempts,1);
  const changed=f.item(2);
  delete changed.payload.notification;
  changed.payload.snapshot.tasks[0].scheduledAt=new Date(f.options.now()+3600000).toISOString();
  f.pages.push(changed);f.tick(4000);
  await service.dispatch();
  assert.equal(attempts,1);
});

test('a persisted iOS daily repeat receipt covers later local occurrences after Host restart',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);
  one.register(f.who,f.input);
  const firstScheduledAt=new Date(f.options.now()+1000).toISOString();
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:firstScheduledAt,firstScheduledAt,repeat:'daily',timezone:'Asia/Shanghai'}]});
  f.tick(3*86400_000+1100);
  const due=f.item(1,'reminder_due');
  due.payload.notification.scheduled_at=new Date(Date.parse(firstScheduledAt)+3*86400_000).toISOString();
  due.payload.snapshot.tasks[0].previousDailyOccurrence=due.payload.notification.scheduled_at;
  f.pages.push(due);
  await taskNotifications(f.options).dispatch();
  assert.equal(f.sent.length,0,'an already repeating system request must not be remotely delivered again');
  const shifted=f.item(2,'reminder_due');
  shifted.payload.notification.scheduled_at=new Date(Date.parse(due.payload.notification.scheduled_at)+60_000).toISOString();
  shifted.payload.snapshot.tasks[0].scheduledAt=shifted.payload.notification.scheduled_at;
  f.pages.push(shifted);
  await taskNotifications(f.options).dispatch();
  assert.deepEqual(f.sent.map(n=>n.eventId),['event:2'],'a changed clock still needs delivery');
});

test('an installed legacy repeat suppresses the same migrated reminder without covering a changed clock',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);
  one.register(f.who,f.input);
  const origin=f.options.now()+1000,firstScheduledAt=new Date(origin).toISOString();
  const input={expectedUserId:f.who.userId,notificationScope:f.input.notificationScope};
  one.scheduled(f.who,{...input,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:firstScheduledAt,firstScheduledAt,repeat:'daily',timezone:'Asia/Shanghai'}]});
  const due=(seq,when)=>{
    const row=f.item(seq,'reminder_due'),id='occ_migrated_'+seq;
    Object.assign(row.payload.notification,{revision:1,scheduled_at:when,occurrence_id:id});
    row.payload.snapshot.tasks[0].occurrence={id,weekly:true,reminderRepeat:'daily',timezone:'Asia/Shanghai',
      revision:1,result:'pending',arrangement:{remind_at:when}};
    return row;
  };
  f.tick(1100);
  one.scheduled(f.who,{...input,reminders:[]});
  f.pages.push(due(1,firstScheduledAt));
  await one.dispatch();
  assert.equal(f.sent.length,0,'the last fired legacy receipt still covers the same reminder after reconciliation');
  const nextAt=new Date(origin+86400_000).toISOString();
  one.scheduled(f.who,{...input,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:nextAt,firstScheduledAt,repeat:'daily',timezone:'Asia/Shanghai'}]});
  f.tick(86400_000);
  f.pages.push(due(2,nextAt));
  await one.dispatch();
  assert.equal(f.sent.length,0,'the recurring receipt covers the next matching date');
  f.tick(60_000);
  f.pages.push(due(3,new Date(Date.parse(nextAt)+60_000).toISOString()));
  await one.dispatch();
  assert.deepEqual(f.sent.map(n=>n.eventId),['event:3']);
});

test('weekly iOS receipts cover only the original weekday and never a prior occurrence',async t=>{
  for(const [firstDays,dueDays,expected] of [[0,7,0],[0,6,1],[7,0,1]]) {
    const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
    const origin=f.options.now()+1000,firstScheduledAt=new Date(origin+firstDays*86400_000).toISOString();
    one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
      scheduledAt:firstScheduledAt,firstScheduledAt,repeat:'weekly',timezone:'Asia/Shanghai',weekday:7}]});
    f.tick(dueDays*86400_000+1100);
    const due=f.item(1,'reminder_due');
    due.payload.notification.scheduled_at=new Date(origin+dueDays*86400_000).toISOString();
    due.payload.snapshot.tasks[0].scheduledAt=due.payload.notification.scheduled_at;f.pages.push(due);
    await taskNotifications(f.options).dispatch();assert.equal(f.sent.length,expected);
  }
});

test('withdrawing a recurring system receipt retains only its last fired occurrence, not future coverage',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
  const firstScheduledAt=new Date(f.options.now()+1000).toISOString();
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:firstScheduledAt,firstScheduledAt,repeat:'daily',timezone:'Asia/Shanghai'}]});
  f.tick(1100);one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[]});
  f.tick(86400_000);
  const due=f.item(1,'reminder_due');due.payload.notification.scheduled_at=new Date(Date.parse(firstScheduledAt)+86400_000).toISOString();
  due.payload.snapshot.tasks[0].scheduledAt=due.payload.notification.scheduled_at;f.pages.push(due);
  await taskNotifications(f.options).dispatch();assert.equal(f.sent.length,1);
});

test('recurring receipts reject invalid timezone, cadence, weekday, anchor and clock combinations',t=>{
  const f=fixture(t),one=taskNotifications(f.options);
  const firstScheduledAt=new Date(f.options.now()+1000).toISOString();
  const row={goalId:'g_test',taskId:'t_test',revision:2,scheduledAt:firstScheduledAt,firstScheduledAt,repeat:'daily',timezone:'Asia/Shanghai'};
  for(const patch of [{timezone:'Mars/Olympus'},{repeat:'monthly'},{weekday:2},{firstScheduledAt:'bad'},
    {firstScheduledAt:new Date(Date.parse(firstScheduledAt)+86400_000).toISOString()},
    {scheduledAt:new Date(Date.parse(firstScheduledAt)+60_000).toISOString()},
    {repeat:'weekly',weekday:1},{repeat:undefined},{timezone:undefined}]) {
    assert.throws(()=>one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{...row,...patch}]}),/排程/);
  }
});

test('a late first iOS repeat registration cannot claim that an earlier due alert was delivered', async t=>{
  const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
  const dueAt=new Date(f.options.now()+1000).toISOString();
  f.tick(31_000); // App syncs for the first time after the due time.
  const nextAt=new Date(Date.parse(dueAt)+86400_000).toISOString();
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:nextAt,firstScheduledAt:dueAt,repeat:'daily',timezone:'Asia/Shanghai'}]});
  const due=f.item(1,'reminder_due');due.payload.notification.scheduled_at=dueAt;
  due.payload.snapshot.tasks[0].scheduledAt=dueAt;f.pages.push(due);
  await one.dispatch();
  assert.equal(f.sent.length,1,'the newly installed system request will first fire tomorrow, so today still requires delivery');
});

test('refreshing the next repeat date after a real firing still preserves that fired occurrence',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
  const dueAt=new Date(f.options.now()+1000).toISOString();
  const row={goalId:'g_test',taskId:'t_test',revision:2,scheduledAt:dueAt,firstScheduledAt:dueAt,repeat:'daily',timezone:'Asia/Shanghai'};
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[row]});
  f.tick(31_000);
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{...row,scheduledAt:new Date(Date.parse(dueAt)+86400_000).toISOString()}]});
  const due=f.item(1,'reminder_due');due.payload.notification.scheduled_at=dueAt;
  due.payload.snapshot.tasks[0].scheduledAt=dueAt;f.pages.push(due);
  await one.dispatch();assert.equal(f.sent.length,0);
});

test('a repeat receipt covers a changed UTC offset while preserving local clock after daylight saving begins',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
  const before='2027-03-13T07:30:00.000Z',after='2027-03-15T06:30:00.000Z';
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:before,firstScheduledAt:before,repeat:'daily',timezone:'America/New_York'}]});
  f.tick(Date.parse(after)-f.options.now()+100);
  const due=f.item(1,'reminder_due');due.payload.notification.scheduled_at=after;
  due.payload.snapshot.tasks[0].scheduledAt=after;f.pages.push(due);
  await taskNotifications(f.options).dispatch();assert.equal(f.sent.length,0);
});


test('the later clock occurrence during a daylight saving fold is not covered by an earlier recurring alert',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
  const firstScheduledAt='2027-11-06T05:30:00.000Z',later='2027-11-07T06:30:00.000Z';
  one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:firstScheduledAt,firstScheduledAt,repeat:'daily',timezone:'America/New_York'}]});
  f.tick(Date.parse(later)-f.options.now()+100);
  const due=f.item(1,'reminder_due');due.payload.notification.scheduled_at=later;
  due.payload.snapshot.tasks[0].scheduledAt=later;f.pages.push(due);
  await taskNotifications(f.options).dispatch();assert.equal(f.sent.length,1);
});

test('the Host accepts a real civil recurrence whose next occurrence shifted through a DST gap',t=>{
  const f=fixture(t),one=taskNotifications(f.options);
  const receipt={goalId:'g_test',taskId:'t_test',revision:2,repeat:'daily',timezone:'America/New_York',
    firstScheduledAt:'2027-03-13T07:30:00Z',wallTime:'2027-03-13T07:30:00Z',scheduledAt:'2027-03-14T07:30:00Z'};
  assert.doesNotThrow(()=>one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[receipt]}));
});


test('system second precision matches Agent timestamps with fractional milliseconds',async t=>{
  const f=fixture(t),one=taskNotifications(f.options);one.register(f.who,f.input);
  const firstScheduledAt=new Date(f.options.now()+1523).toISOString(),actual=new Date(f.options.now()+1000).toISOString();
  assert.doesNotThrow(()=>one.scheduled(f.who,{expectedUserId:f.who.userId,notificationScope:f.input.notificationScope,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,
    scheduledAt:actual,firstScheduledAt,repeat:'daily',timezone:'Asia/Shanghai'}]}));
  f.tick(2100);
  const due=f.item(1,'reminder_due');due.payload.notification.scheduled_at=firstScheduledAt;
  due.payload.snapshot.tasks[0].scheduledAt=firstScheduledAt;f.pages.push(due);
  await one.dispatch();assert.equal(f.sent.length,0);
});


test('classification-only history never becomes a new Host alert and still advances its scan cursor',async t=>{
  const f=fixture(t),service=taskNotifications(f.options);service.register(f.who,f.input);
  const classified=f.item(1);classified.payload.classification_only=true;
  f.pages.push(classified,f.item(2));await service.dispatch();
  assert.deepEqual(f.sent.map(r=>r.eventId),['event:2']);
  await taskNotifications(f.options).dispatch();assert.equal(f.sent.length,1);
});

test('finished Agent results notify only for the exact current result evidence and stay suppressed after cancellation',async t=>{
 const f=fixture(t),service=taskNotifications(f.options);service.register(f.who,f.input);
 const result=(seq,kind='task_result')=>{
  const item=f.item(seq,kind),task=item.payload.snapshot.tasks[0];task.status='done';
  if(kind==='task_result'){
   item.payload.calculation_receipt_id='calc_'+'c'.repeat(40);
   task.execution={version:1,count:1,records:[{kind:'calculation',outcome:'calculated',calculationReceiptId:item.payload.calculation_receipt_id}]};
  }else{
   item.payload.recommendation={version:1,sources:[{id:'same_task_source'}]};
   task.execution={version:1,count:1,records:[{kind:'research',outcome:'researched',recommendationEventId:item.payload.notification.event_id}]};
  }
  return item;
 };
 const good=result(1),research=result(2,'recommendation_ready'),missing=result(3),old=result(4),wrong=result(5),cancelled=result(6);
 delete missing.payload.calculation_receipt_id;old.payload.notification.revision=1;wrong.payload.snapshot.tasks[0].execution.records[0].calculationReceiptId='calc_'+'d'.repeat(40);cancelled.payload.snapshot.tasks[0].status='cancelled';
 // Separate goals prevent one synthetic snapshot from intentionally superseding another route.
 for(const item of [good,research,missing,old,wrong,cancelled]){const goalId='g_result_'+item.seq;item.goalId=goalId;item.payload.snapshot.goal.id=goalId;item.payload.snapshot.tasks[0].goalId=goalId;}
 f.pages.push(good,research,missing,old,wrong,cancelled);await service.dispatch();
 assert.deepEqual(f.sent.map(r=>r.eventId),['event:1','event:2']);
});

test('a device receipt for another occurrence at the same time cannot suppress the bound reminder',async t=>{
  const f=fixture(t),service=taskNotifications(f.options);
  service.register(f.who,f.input);
  const due=f.item(1,'reminder_due'),at=new Date(f.options.now()).toISOString();
  Object.assign(due.payload.notification,{scheduled_at:at,occurrence_id:'occ_today'});
  Object.assign(due.payload.snapshot.tasks[0],{scheduledAt:at,occurrence:{id:'occ_today',result:'pending'}});
  service.scheduled(f.who,{...f.input,reminders:[{goalId:due.goalId,taskId:due.taskId,revision:2,scheduledAt:at,occurrenceId:'occ_previous'}]});
  f.pages.push(due);
  await service.dispatch();
  assert.equal(f.sent[0]?.occurrenceId,'occ_today');
});

// 关闭请求必须退役这个绑定上已有的登记，即使作用域变了：否则旧 token 继续收推送，
// 而响应还报 remoteNotifications:true。
test('disabling with a changed notification scope retires the existing registration',async t=>{
  const f=fixture(t);
  const service=taskNotifications(f.options);
  assert.equal(service.register(f.who,f.input).remoteNotifications,true);
  const off=service.register(f.who,{expectedUserId:f.who.userId,notificationScope:'cd'.repeat(32),enabled:false});
  assert.equal(off.remoteNotifications,false,'关闭后不能再报已开启');
  const state=JSON.parse(readFileSync(join(f.dir,'notification-device.u_test.json'),'utf8'));
  assert.equal(state.token,null,'旧 token 已退役');
  f.pages.push(f.item(1));
  await service.dispatch();
  assert.equal(f.sent.length,0,'关闭后不再向旧 token 推送');
});

// 一条缺 arrangement 的 weekly occurrence 不能毒死整页：ingest 抛错会让 cursor 永不前进，
// 该用户的远程推送永久停摆。
test('a weekly occurrence without an arrangement is not relevant and does not stall the cursor',async t=>{
  const f=fixture(t);
  const service=taskNotifications(f.options);
  service.register(f.who,f.input);
  const malformed=f.item(1,'reminder_due');
  malformed.payload.notification.occurrence_id='o_test';
  malformed.payload.notification.scheduled_at=new Date(Date.UTC(2026,9,11,1,5)).toISOString();
  malformed.payload.snapshot.tasks[0].occurrence={id:'o_test',weekly:true,result:'pending',revision:2};
  f.pages.push(malformed);
  await service.dispatch();
  const state=JSON.parse(readFileSync(join(f.dir,'notification-device.u_test.json'),'utf8'));
  assert.equal(state.cursor,1,'游标必须前进，不能被畸形快照卡住');
  assert.deepEqual(state.queue,[],'缺 arrangement 的期次不排推送');
  // 同一页后面的正常项仍要能送达。
  f.pages.push(f.item(2));
  await service.dispatch();
  assert.deepEqual(f.sent.map(route=>route.eventId),['event:2']);
});

test('health completion push binds to the proven occurrence, survives renewal and excludes health details',async t=>{
  const f=fixture(t),service=taskNotifications(f.options);
  service.register(f.who,f.input);
  const make=seq=>{
    const item=f.item(seq,'task_completed'),task=item.payload.snapshot.tasks[0];
    item.payload.notification.occurrence_id='occ_today';
    item.payload.occurrence_id='occ_today';
    item.kind='task_updated';
    task.currentRevision=9;
    task.occurrence={id:'occ_next',taskId:task.id,revision:1,result:'pending'};
    task.additionalOccurrences=[{id:'occ_today',taskId:task.id,revision:2,result:'completed',completionSource:'health',
      walking:{target:40,outdoor:true,minutes:48}}];
    return item;
  };
  const manual=make(1),wrong=make(2),pending=make(3),archived=make(4),valid=make(5),duplicate=make(6);
  delete manual.payload.snapshot.tasks[0].additionalOccurrences[0].completionSource;
  wrong.payload.notification.occurrence_id='occ_wrong';
  pending.payload.snapshot.tasks[0].additionalOccurrences[0].result='pending';
  archived.payload.snapshot.goal.status='archived';
  duplicate.payload.notification.event_id=valid.payload.notification.event_id;
  f.pages.push(manual,wrong,pending,archived,valid,duplicate);
  await service.dispatch();await taskNotifications(f.options).dispatch();
  assert.deepEqual(f.sent,[{userId:'u_test',goalId:'g_test',taskId:'t_test',kind:'task_completed',
    eventId:'event:5',revision:2,occurrenceId:'occ_today'}]);
  const refused=taskNotifications({...f.options,send:async()=>'invalid_device'});
  f.pages.push(make(7));
  await refused.dispatch();
  const sync=options=>refused.decorate(f.who,{items:[]},{notificationFallback:true,...options}).notificationFallback;
  assert.deepEqual(sync({}),[]);
  assert.equal(sync({completion_notifications:1})[0].occurrenceId,'occ_today');
  assert.deepEqual(sync({completion_notifications:1,notificationReceipts:['event:7']}),[]);
});

test('malformed task collections cannot block later notifications on the same page or after restart',async t=>{
  for (const shape of ['tasks','null entry','additionalOccurrences']) {
    const f=fixture(t),service=taskNotifications(f.options);
    service.register(f.who,f.input);
    const bad=f.item(1,'reminder_due'),snapshot=bad.payload.snapshot;
    Object.assign(bad.payload.notification,{occurrence_id:'occ_bad',scheduled_at:bad.createdAt});
    if (shape==='tasks') snapshot.tasks={};
    if (shape==='null entry') snapshot.tasks=[null];
    if (shape==='additionalOccurrences') snapshot.tasks[0].additionalOccurrences={};
    f.pages.push(bad,f.item(2));
    await service.dispatch();
    assert.deepEqual(f.sent.map(r=>r.eventId),['event:2'],shape);
    assert.equal(JSON.parse(readFileSync(join(f.dir,'notification-device.u_test.json'))).cursor,2);
    f.pages.push(f.item(3));
    await taskNotifications(f.options).dispatch();
    assert.deepEqual(f.sent.map(r=>r.eventId),['event:2','event:3'],shape);
  }
});

test('malformed task collections in a later snapshot cannot stall revalidation of queued results',async t=>{
  const f=fixture(t),service=taskNotifications(f.options);
  service.register(f.who,f.input);
  const update=f.item(2);
  delete update.payload.notification;
  update.payload.snapshot.tasks={};
  f.pages.push(f.item(1),update,f.item(3));
  await service.dispatch();
  assert.deepEqual(f.sent.map(r=>r.eventId),['event:3']);
});

for (const path of ['dispatch','decorate']) {
  test(`invalid sync pages cannot retire notifications or advance the workspace via ${path}`,async t=>{
    const f=fixture(t),file=join(f.dir,'notification-device.u_test.json');
    const service=taskNotifications({...f.options,send:async()=>'retry'});
    service.register(f.who,f.input);
    service.scheduled(f.who,{...f.input,reminders:[{goalId:'g_test',taskId:'t_test',revision:2,scheduledAt:f.item(1).createdAt}]});
    f.pages.push(f.item(1));
    await service.dispatch();
    const before=readFileSync(file,'utf8');
    assert.equal(JSON.parse(before).queue[0].route.eventId,'event:1');
    const deleted={...f.item(3),kind:'goal_updated',payload:{deleted:true,snapshot:{goal:{id:'g_test',status:'archived'}}}};
    const foreign={...f.item(4),userId:'u_other'};
    for (const page of [
      {workspace:{version:1,afterSeq:3},items:[foreign]},
      {items:[deleted,foreign]},
      {items:[deleted,f.item(2)]},
      {items:[deleted,f.item(3)]},
      {workspace:{version:1,afterSeq:3},items:[deleted]},
      {items:[{...deleted,seq:1}]},
      {items:[deleted],nextCursor:'4'},
      {workspace:{version:1,afterSeq:3},items:[],nextCursor:'3'},
      {workspace:{version:0,afterSeq:3},items:[]},
    ]) {
      const current=taskNotifications({...f.options,readPage:async()=>page});
      if (path==='dispatch') await current.dispatch();
      else assert.throws(()=>current.decorate(f.who,page,{after_seq:1}),error=>error.status===502);
      assert.equal(readFileSync(file,'utf8')===before,true,'invalid page changed the persisted registration');
    }
    f.tick(3000);
    await taskNotifications(f.options).dispatch();
    assert.deepEqual(f.sent.map(r=>r.eventId),['event:1']);
  });
}
