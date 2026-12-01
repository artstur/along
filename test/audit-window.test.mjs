import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../deploy/audit-window.mjs', import.meta.url));
const zones = ['UTC', 'Asia/Shanghai'];
const cutoffs = ['2026-12-01T03:30:00Z', '2026-12-01T11:30:00+08:00'];
const nginxLine = stamp => '127.0.0.1 - - [' + stamp + '] "GET /health HTTP/1.1" 200 2';

function audit(tz, args, records = []) {
  return spawnSync(process.execPath, [script, ...args], {
    env: {...process.env, TZ: tz},
    encoding: 'utf8',
    input: records.length ? records.join('\n') + '\n' : '',
  });
}

test('UTC and Shanghai cutoffs select the same 24 hours across both midnights', () => {
  const instants = [
    ['30/Nov/2026:11:29:59 +0800', null],
    ['30/Nov/2026:11:30:00 +0800', '2026-11-30T03:30:00.000Z'],
    ['30/Nov/2026:23:59:59 +0800', '2026-11-30T15:59:59.000Z'],
    ['01/Dec/2026:00:00:00 +0800', '2026-11-30T16:00:00.000Z'],
    ['01/Dec/2026:00:00:00 +0000', '2026-12-01T00:00:00.000Z'],
    ['01/Dec/2026:11:29:59 +0800', '2026-12-01T03:29:59.000Z'],
    ['01/Dec/2026:11:30:00 +0800', null],
  ];
  const expected = instants.filter(([, utc]) => utc)
    .map(([stamp, utc]) => utc + '\t' + nginxLine(stamp) + '\n').join('');
  for (const tz of zones) {
    for (const cutoff of cutoffs) {
      const bounds = audit(tz, [cutoff]);
      assert.equal(bounds.status, 0, bounds.stderr);
      assert.equal(bounds.stdout, '2026-11-30T03:30:00Z\t2026-12-01T03:30:00Z\n');
      const filtered = audit(tz, [cutoff, 'nginx-access'], instants.map(([stamp]) => nginxLine(stamp)));
      assert.equal(filtered.status, 0, filtered.stderr);
      assert.equal(filtered.stdout, expected, tz);
    }
  }
});

test('Docker and journal timestamps respect the half-open window', () => {
  const records = [
    '2026-11-30T03:29:59.999999999Z before start',
    '2026-11-30T03:30:00.000000000Z start',
    '2026-11-30T16:00:00.000000+00:00 journal at Shanghai midnight',
    '2026-12-01T00:00:00.000000000Z Docker at UTC midnight',
    '2026-12-01T03:29:59.999999999Z before end',
    '2026-12-01T03:30:00.000000+00:00 end',
  ];
  const utc = ['2026-11-30T03:30:00.000Z', '2026-11-30T16:00:00.000Z',
    '2026-12-01T00:00:00.000Z', '2026-12-01T03:29:59.999Z'];
  const expected = records.slice(1, -1).map((line, i) => utc[i] + '\t' + line + '\n').join('');
  for (const tz of zones) {
    const filtered = audit(tz, [cutoffs[0], 'iso'], records);
    assert.equal(filtered.status, 0, filtered.stderr);
    assert.equal(filtered.stdout, expected, tz);
  }
});

test('an offsetless cutoff or record fails instead of depending on the host timezone', () => {
  for (const tz of zones) {
    const ambiguous = audit(tz, ['2026-12-01T11:30:00']);
    assert.equal(ambiguous.status, 1);
    assert.match(ambiguous.stderr, /cutoff/);
    const malformed = audit(tz, [cutoffs[0], 'nginx-access'], [nginxLine('01/Dec/2026:00:00:00')]);
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /line 1/);
  }
});
