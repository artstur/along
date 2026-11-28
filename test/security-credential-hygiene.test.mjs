import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readBridgeToken} from '../host/along-bridge.mjs';

const TOKEN='b'.repeat(64);

test('readBridgeToken：0600 返回 token；0644/0666 等同未配置返回 null；无文件 null',()=>{
  const directory=mkdtempSync(join(tmpdir(),'cred-hygiene-bridge-'));
  try {
    const file=join(directory,'bridge-token');
    writeFileSync(file,`${TOKEN}\n`);
    chmodSync(file,0o600);
    assert.equal(readBridgeToken(file),TOKEN,'0600 是唯一可用形态，末尾换行照旧裁掉');
    chmodSync(file,0o644);
    assert.equal(readBridgeToken(file),null,'0644 fail-closed：等同未配置');
    chmodSync(file,0o666);
    assert.equal(readBridgeToken(file),null,'0666 fail-closed：等同未配置');
    assert.equal(readBridgeToken(join(directory,'no-such-file')),null,'无文件返回 null');
    // 权限过宽与「env 没指向任何文件」在门上是同一个值——这里锁定两者的返回值逐字节一致。
    assert.equal(readBridgeToken(file),readBridgeToken(join(directory,'no-such-file')),'权限过宽的返回值必须与未配置完全一致');
  } finally { rmSync(directory,{recursive:true,force:true}); }
});
