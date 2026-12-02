import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const bundleId = 'com.artstur.along';
const coreApp = (build) => ({ bundleIdentifier: bundleId, bundleVersion: build });
const core = (...apps) => ({ info: { outcome: 'success' }, result: { apps } });
const usb = (build) => ({ [bundleId]: { CFBundleVersion: build } });
const usbWithoutAlong = { 'com.apple.Preferences': { CFBundleVersion: '1' } };

const fakeCli = `#!/usr/bin/env node
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');
const command = basename(process.argv[1]);
const args = process.argv.slice(2);
const scenario = JSON.parse(readFileSync('scenario.json', 'utf8'));
const priorCalls = readFileSync('calls', 'utf8');
const bundleId = 'com.artstur.along';
const build = scenario.build ?? '120';

switch (command) {
  case 'git':
    console.log({ 'along.iosDevice': 'test-device', 'along.iosTeam': 'test-team',
      'along.iosBundleId': bundleId }[args[3]]);
    break;
  case 'npm':
    break;
  case 'xcodebuild': {
    const app = join(args[args.indexOf('-derivedDataPath') + 1], 'Build/Products/Release-iphoneos/AlongHealth.app');
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>'
      + '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>' + bundleId
      + '</string><key>CFBundleVersion</key><string>' + build + '</string></dict></plist>');
    break;
  }
  case 'plutil':
    console.log(args[1] === 'CFBundleIdentifier' ? bundleId : build);
    break;
  case 'xcrun':
  case 'uvx': {
    const channel = command === 'xcrun' ? 'core' : 'usb';
    if (args.includes('install')) {
      appendFileSync('calls', channel + ' install\\n');
      if (scenario[channel + 'InstallFails']) process.exit(1);
      appendFileSync('calls', channel + ' installed\\n');
      break;
    }
    appendFileSync('calls', channel + ' query\\n');
    const result = priorCalls.includes(channel + ' installed')
      ? (scenario[channel + 'Readback'] ?? (channel === 'core'
        ? { info: { outcome: 'success' }, result: { apps: [{ bundleIdentifier: bundleId, bundleVersion: build }] } }
        : { [bundleId]: { CFBundleVersion: build } }))
      : scenario[channel];
    if (result == null) process.exit(1);
    const json = typeof result === 'string' ? result : JSON.stringify(result);
    const output = args[args.indexOf('--json-output') + 1];
    if (channel === 'core' && output !== '-') {
      writeFileSync(output, json);
      console.log('CoreDevice progress');
    } else {
      console.log(json);
    }
    if (scenario[channel + 'QueryFails']) process.exitCode = 1;
    break;
  }
  default:
    process.exit(2);
}
`;

function runInstaller(t, scenario) {
  const root = mkdtempSync(join(tmpdir(), 'along-install-ios-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tools'));
  mkdirSync(join(root, 'bin'));
  for (const name of ['install-ios.sh', 'ios-install-state.mjs']) {
    const source = new URL(`../tools/${name}`, import.meta.url);
    if (existsSync(source)) copyFileSync(source, join(root, 'tools', name));
  }
  for (const name of ['git', 'npm', 'xcodebuild', 'plutil', 'xcrun', 'uvx']) {
    writeFileSync(join(root, 'bin', name), fakeCli, { mode: 0o755 });
  }
  writeFileSync(join(root, 'scenario.json'), JSON.stringify(scenario));
  writeFileSync(join(root, 'calls'), '');
  const env = { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}` };
  delete env.BASH_ENV;
  const result = spawnSync('bash', [join(root, 'tools/install-ios.sh')], {
    cwd: root, env, encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(result.error);
  const calls = readFileSync(join(root, 'calls'), 'utf8').trim().split('\n').filter(Boolean);
  return { ...result, calls, installs: calls.filter((call) => call.endsWith(' install')) };
}

const cases = [
  ['both queries fail', {}, [], /无法确认/],
  ['both outputs are invalid JSON', { core: 'invalid', usb: 'invalid' }, [], /无法确认/],
  ['failed result and wrong list shape', { core: { ...core(), info: { outcome: 'failure' } }, usb: [] }, [], /无法确认/],
  ['empty unfiltered usbmux inventory', { usb: {} }, [], /无法确认/],
  ['nonzero query exits override valid payloads', { core: core(), coreQueryFails: true, usb: usbWithoutAlong, usbQueryFails: true }, [], /无法确认/],
  ['target present without a valid Build', { core: core(coreApp()), usb: usb('unknown') }, [], /无法确认/],
  ['unexpected bundle and error envelope', { core: core({ bundleIdentifier: 'com.other.app', bundleVersion: '120' }), usb: { error: 'offline' } }, [], /无法确认/],
  ['invalid candidate Build', { build: '120.abc', core: core() }, [], /构建产物/],
  ['newer CoreDevice Build blocks all attempts', { core: core(coreApp('151')), usb: usbWithoutAlong }, [], /拒绝降级/],
  ['newer usbmux Build blocks fallback', { core: core(), coreInstallFails: true, usb: usb('151') }, ['core install'], /拒绝降级/],
  ['fallback query fails after a valid CoreDevice read', { core: core(coreApp('99')), coreInstallFails: true, usb: 'invalid' }, ['core install'], /无法确认/],
  ['dotted Builds compare component by component', { core: core(coreApp('120.10')), build: '120.9' }, [], /拒绝降级/],
  ['CoreDevice confirms absence', { core: core() }, ['core install']],
  ['CoreDevice allows same Build', { core: core(coreApp('120')) }, ['core install']],
  ['CoreDevice allows older Build', { core: core(coreApp('119')) }, ['core install']],
  ['usbmux confirms absence when CoreDevice is unavailable', { usb: usbWithoutAlong }, ['usb install']],
  ['usbmux accepts an equivalent Build', { usb: usb('0120.0') }, ['usb install']],
  ['usbmux rechecks after CoreDevice installation fails', { core: core(), coreInstallFails: true, usb: usbWithoutAlong }, ['core install', 'usb install']],
  ['mismatched post-install Build is a failure', { core: core(), coreReadback: core(coreApp('119')) }, ['core install'], /设备回读/],
];

for (const [name, scenario, installs, error] of cases) {
  test(`iOS installer: ${name}`, (t) => {
    const result = runInstaller(t, scenario);
    assert.deepEqual(result.installs, installs);
    assert.equal(result.status, error ? 1 : 0, result.stderr);
    if (error) assert.match(result.stderr, error);
    else assert.match(result.stdout, /设备回读确认/);
    if (installs.includes('usb install')) {
      const installIndex = result.calls.indexOf('usb install');
      assert.equal(result.calls[installIndex - 1], 'usb query');
    }
  });
}
