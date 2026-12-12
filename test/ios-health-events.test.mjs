import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {execFileSync,spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateEnvelope} from '../web/event-envelope.mjs';

const hasSwift=spawnSync('swiftc',['--version']).status===0;
test('native event summaries preserve windows, latest-reading dates, unknowns, scalar-only data and matching receipts',{skip:!hasSwift},()=>{
 const source=readFileSync(new URL('../ios/AlongHealth/Sources/HealthKitReader.swift',import.meta.url),'utf8');
 const pure=source.slice(source.indexOf('enum HealthEventOutbox {'));
 const dir=mkdtempSync(join(tmpdir(),'along-health-events-'));
 try {
  writeFileSync(join(dir,'Check.swift'),`import Foundation
${pure}
@main struct Check {
 static func main() throws {
  let now=ISO8601DateFormatter().date(from:"2026-11-16T04:00:00Z")!
  var calendar=Calendar(identifier:.gregorian);calendar.timeZone=TimeZone(identifier:"Asia/Shanghai")!
  let observed=now.addingTimeInterval(-3600)
  var summary=HealthSummary(selected:HealthMetric.allCases,capturedAt:now,steps:0,workoutMinutes:40,weightKg:70,sleepMinutes:420)
  summary.readingDates=[.weight:observed]
  precondition(summary.previousStepSummary(calendar:calendar)==nil)
  let yesterday=calendar.dateInterval(of:.day,for:calendar.startOfDay(for:now).addingTimeInterval(-1))!
  summary.previousStepDay=yesterday
  let unknown=summary.previousStepSummary(calendar:calendar)!
  precondition(unknown["availability"] as? String=="unavailable" && unknown["value"] is NSNull)
  summary.previousSteps=6000
  let previous=summary.previousStepSummary(calendar:calendar)!
  precondition(previous["window"] as? [String:String]==["start":"2026-11-14T16:00:00.000Z","end":"2026-11-15T16:00:00.000Z"])
  precondition(previous["metric_version"] as? String=="2026-11-16T04:00:00.000Z" && previous["value"] as? Int==6000)
  let rows=summary.eventSummaries(calendar:calendar)
  precondition(Set(rows.compactMap{$0["type"] as? String})==Set(["steps","workout","active_energy","weight","resting_heart_rate","wrist_temperature","sleep"]))
  let step=rows.first{$0["type"] as? String=="steps"}!
  precondition(step["availability"] as? String=="ok" && step["value"] as? Double==0)
  let missing=rows.first{$0["type"] as? String=="resting_heart_rate"}!
  precondition(missing["availability"] as? String=="unavailable" && missing["value"] is NSNull)
  let weight=rows.first{$0["type"] as? String=="weight"}!, window=weight["window"] as! [String:String]
  precondition(window["start"]=="2026-11-16T03:00:00.000Z" && window["end"]==window["start"])
  precondition(rows.allSatisfy{($0["value"] is Double || $0["value"] is NSNull) && $0["samples"]==nil})
  var repeated=rows;for i in repeated.indices {repeated[i]["metric_version"]="2026-11-16T05:00:00.000Z"}
  precondition(try HealthEventOutbox.content(rows)==HealthEventOutbox.content(repeated))
  let event:[String:Any]=["event_id":"stable-event","payload":["summaries":rows]]
  precondition(HealthEventOutbox.acknowledged(event,by:["event_id":"stable-event","status":"accepted"]))
  precondition(HealthEventOutbox.acknowledged(event,by:["event_id":"stable-event","status":"duplicate"]))
  precondition(!HealthEventOutbox.acknowledged(event,by:["event_id":"wrong","status":"accepted"]))
  precondition(!HealthEventOutbox.acknowledged(event,by:["event_id":"stable-event","status":"rejected"]))
  precondition(HealthEventOutbox.permitted(event,types:Set(HealthMetric.allCases)))
  precondition(!HealthEventOutbox.permitted(event,types:[.steps]))
  let sleep = SleepObservationWindow(now: now, calendar: calendar)
  let date = ISO8601DateFormatter()
  let closedStart = date.date(from:"2026-11-14T16:00:00Z")!
  let closedEnd = date.date(from:"2026-11-15T00:00:00Z")!
  summary.closedSleep = sleep.mostRecentClosedSummary([DateInterval(start:closedStart,end:closedEnd)],stages:[])
  let closedRow = summary.closedSleepSummary(calendar:calendar)!
  precondition(summary.closedEnergySummary(calendar:calendar)==nil)
  summary.previousActiveEnergyKcal=381
  let energy = summary.closedEnergySummary(calendar:calendar)!
  var unselected=HealthSummary(selected:[.steps],capturedAt:now)
  unselected.previousActiveEnergyKcal=381
  precondition(unselected.closedEnergySummary(calendar:calendar)==nil)
  let envelope:[String:Any]=["event_id":"health-closed-fixture","event_type":"along.health_summary_updated","schema_version":"1",
    "occurred_at":date.string(from:now),"timezone":"Asia/Shanghai",
    "payload":["event_type":"along.health_summary_updated","summaries":[closedRow,energy]]]
  print(String(data:try JSONSerialization.data(withJSONObject:envelope),encoding:.utf8)!)
 }
}`.replace('precondition(try HealthEventOutbox.content(rows)==HealthEventOutbox.content(repeated))','let a=try HealthEventOutbox.content(rows), b=try HealthEventOutbox.content(repeated);precondition(a==b)'));
  execFileSync('swiftc',['-parse-as-library',fileURLToPath(new URL('../ios/AlongHealth/Sources/DeviceEventQueue.swift',import.meta.url)),fileURLToPath(new URL('../ios/AlongHealth/Sources/HealthModels.swift',import.meta.url)),join(dir,'Check.swift'),'-o',join(dir,'check')],{timeout:30000});
  const closed=JSON.parse(execFileSync(join(dir,'check'),{encoding:'utf8',timeout:10000}));
  assert.equal(validateEnvelope(closed),null);
  const [sleep,energy]=closed.payload.summaries;
  assert.equal(sleep.context.latestAsleepSegmentCount,1);
  assert.equal(sleep.context.latestSleepStartAt,'2026-11-14T16:00:00Z');
  assert.equal(sleep.context.latestWindowOpen,false);
  assert.equal(sleep.window.end,'2026-11-15T10:00:00.000Z');
  assert.equal(energy.type,'active_energy');
  assert.equal(energy.value,381);
  assert.deepEqual(energy.window,{start:'2026-11-14T16:00:00.000Z',end:'2026-11-15T16:00:00.000Z'});
 } finally {rmSync(dir,{recursive:true,force:true});}
});

test('the real native outbox persists before sending, retries the same id after restart, isolates pairing and defers locked reads',{skip:!hasSwift},()=>{
 const shell=readFileSync(new URL('../ios/AlongHealth/Sources/AlongShellView.swift',import.meta.url),'utf8');
 const bindingScope=shell.match(/    static func bindingScopeId\([\s\S]*?\n    }/)[0];
 const source=readFileSync(new URL('../ios/AlongHealth/Sources/HealthKitReader.swift',import.meta.url),'utf8');
 const collectors=readFileSync(new URL('../ios/AlongHealth/Sources/DeviceDataCollectors.swift',import.meta.url),'utf8').split('@MainActor struct OKXDeviceDataCollector')[0];
 const core=source.slice(source.indexOf('@MainActor final class HealthEventDelivery {'))
  .replaceAll('UserDefaults.standard','TestEnvironment.settings')
  .replace(/let dir = try FileManager.default.url\(for:[^\n]+/,'let dir = URL(fileURLWithPath: CommandLine.arguments[1])')
  .replaceAll('attributes: [.protectionKey: FileProtectionType.complete]','attributes: nil')
  .replaceAll('options: [.atomic, .completeFileProtection]','options: [.atomic]');
 const dir=mkdtempSync(join(tmpdir(),'along-health-outbox-'));
 try {
  writeFileSync(join(dir,'Check.swift'),`import Foundation
import CryptoKit
@MainActor enum TestEnvironment {static let settings=UserDefaults(suiteName:CommandLine.arguments[2])!}
@MainActor final class UIApplication {
 enum State {case active,background};static let shared=UIApplication();var applicationState=State.background;var isProtectedDataAvailable=true
}
enum AgentBridgeError:Error {case invalidConfiguration; case receipt([String:Any])}
@MainActor enum AlongConnectionStore {
 static var pair=["baseURL":"https://192.0.2.1:4176","token":String(repeating:"b",count:64)]
 static let systemTrustPolicy="system-pki-v1"
 static func load()->[String:String]? {
  guard let base=pair["baseURL"],let token=pair["token"],let scope=bindingScopeId(baseURL:base,token:token) else {return nil}
  return pair.merging(["bindingScopeId":scope]) { _, value in value }
 }
 ${bindingScope}
}
@MainActor final class HealthKitReader {
 static var reads=0;static var steps=1000
 func observeChanges(_ s:Set<HealthMetric>,onChange:@escaping(@escaping()->Void)->Void){}
 func updateBackgroundDelivery(_ s:Set<HealthMetric>){}
 func read(_ s:Set<HealthMetric>,requestPermission:Bool,includeContext:Bool)async throws->HealthSummary {
  precondition(!requestPermission&&includeContext);Self.reads+=1
  return HealthSummary(selected:HealthMetric.allCases.filter { s.contains($0) },capturedAt:Date(),steps:Self.steps)
 }
}
@MainActor enum AlongWebView {enum Coordinator {
 static var fail=true, wrong=false, reject=false;static var ids=[String]()
 static func agentRequest(_ input:[String:Any],background:Bool)async throws->[String:Any] {
  if input["path"] as? String=="/connection/status" {return ["eventProtocol":1,"along":true,"ready":true,"userId":"synthetic-user"]}
  let event=input["body"] as! [String:Any], id=event["event_id"] as! String
  let file=URL(fileURLWithPath:CommandLine.arguments[1]).appendingPathComponent("AlongHealthEvents/outbox.json")
  let saved=try JSONSerialization.jsonObject(with:Data(contentsOf:file)) as! [String:Any]
  precondition((saved["pending"] as! [[String:Any]]).contains{$0["event_id"] as? String==id},"must persist before send")
  let payload=event["payload"] as! [String:Any], summaries=payload["summaries"] as! [[String:Any]]
  precondition(Set(summaries.compactMap{$0["type"] as? String})==Set(["steps","workout","active_energy","weight","resting_heart_rate","wrist_temperature","sleep"]))
  ids.append(id)
  if fail {throw AgentBridgeError.invalidConfiguration}
  if reject {throw AgentBridgeError.receipt(["status":"rejected","event_id":id])}
  return ["status":"accepted","event_id":wrong ? "wrong" : id,"completed_reminders":[["goalId":"g","taskId":"walk","occurrenceId":"today"]]]
 }
}}
@MainActor final class EventTaskNotifications {
 static let shared=EventTaskNotifications()
 var withdrawn=[[String:String]]()
 func withdrawCompleted(_ rows:[[String:String]],connection:[String:String],user:String) async {
  precondition(user=="synthetic-user" && connection==AlongConnectionStore.load())
  withdrawn += rows
 }
}
${collectors}
${core}
@main struct Fixture {
 @MainActor static func settle()async {for _ in 0..<40 {try? await Task.sleep(for:.milliseconds(5))}}
 @MainActor static func main()async throws {
  let settings=TestEnvironment.settings;defer {settings.removePersistentDomain(forName:CommandLine.arguments[2])}
  settings.set(true,forKey:"along.health.contextReview.v1");settings.set(HealthMetric.allCases.map{$0.rawValue},forKey:"along.health.selectedTypes")
  let mgr=HealthEventDelivery.shared
  _=try await mgr.configure();await settle()
  precondition(AlongWebView.Coordinator.ids.count==1)
  let first=AlongWebView.Coordinator.ids[0]
  // A second manager loads exactly the same protected file, as a relaunched process would.
  let restarted=HealthEventDelivery();AlongWebView.Coordinator.fail=false;AlongWebView.Coordinator.wrong=true
  restarted.request();await settle();precondition(AlongWebView.Coordinator.ids.last==first)
  precondition(EventTaskNotifications.shared.withdrawn.isEmpty)
  AlongWebView.Coordinator.wrong=false;restarted.request();await settle()
  precondition(EventTaskNotifications.shared.withdrawn==[["goalId":"g","taskId":"walk","occurrenceId":"today"]])
  precondition(AlongWebView.Coordinator.ids.count==3 && Set(AlongWebView.Coordinator.ids).count==1)
  let file=URL(fileURLWithPath:CommandLine.arguments[1]).appendingPathComponent("AlongHealthEvents/outbox.json")
  let saved=try JSONSerialization.jsonObject(with:Data(contentsOf:file)) as! [String:Any]
  precondition((saved["pending"] as! [[String:Any]]).isEmpty)
  restarted.request();await settle();precondition(AlongWebView.Coordinator.ids.count==3,"same facts stay quiet")
  HealthKitReader.steps=2000;AlongWebView.Coordinator.reject=true
  restarted.request();await settle()
  AlongWebView.Coordinator.reject=false;HealthKitReader.steps=3000
  restarted.request();await settle()
  precondition(AlongWebView.Coordinator.ids.count==5,"a rejected snapshot must not block a later valid update")
  let current=try JSONSerialization.jsonObject(with:Data(contentsOf:file)) as! [String:Any]
  precondition((current["held"] as! [[String:Any]]).count==1 && (current["pending"] as! [[String:Any]]).isEmpty)
  UIApplication.shared.isProtectedDataAvailable=false;let reads=HealthKitReader.reads
  restarted.request();await settle();precondition(reads==HealthKitReader.reads)
  UIApplication.shared.isProtectedDataAvailable=true;AlongConnectionStore.pair["token"]=String(repeating:"c",count:64)
  restarted.request();await settle();precondition(AlongWebView.Coordinator.ids.count==5,"must not send to a changed pairing")
  print("durable outbox invariants passed")
 }
}`);
  const bin=join(dir,'check');
  execFileSync('swiftc',['-parse-as-library',fileURLToPath(new URL('../ios/AlongHealth/Sources/DeviceEventQueue.swift',import.meta.url)),fileURLToPath(new URL('../ios/AlongHealth/Sources/HealthModels.swift',import.meta.url)),join(dir,'Check.swift'),'-o',bin],{timeout:120000});
  assert.match(execFileSync(bin,[dir,`along-health-event-${Date.now()}`],{encoding:'utf8',timeout:10000}),/durable outbox invariants passed/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
