import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, readFileSync, mkdtempSync, writeFileSync, rmSync, mkdirSync, chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseDocument} from 'yaml';
import {copyTokens, copyWebFiles, hostWebDependencies} from './helpers/dockerfile-web-dependencies.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const DEPLOY_DIR=join(ROOT,'deploy');
const COMPOSE_FILE=join(DEPLOY_DIR,'docker-compose.yml');
const compose=readFileSync(COMPOSE_FILE,'utf8');
const composeDoc=parseDocument(compose).toJS();
const envExample=readFileSync(join(DEPLOY_DIR,'env.example'),'utf8');
const dockerHost=readFileSync(join(DEPLOY_DIR,'Dockerfile.host'),'utf8');
const dockerSuperagent=readFileSync(join(DEPLOY_DIR,'Dockerfile.superagent'),'utf8');
const dshManifest=JSON.parse(readFileSync(join(DEPLOY_DIR,'agent-dsh','package.json'),'utf8'));
const ADJACENT=resolve(DEPLOY_DIR,'../../along-superagent');
const bundleCopies=dockerSuperagent.split('\n').filter(line=>line.startsWith('COPY --from=along '))
  .map(line=>line.trim().split(/\s+/).slice(2));

const webClosureSet=hostWebDependencies(ROOT);

// compose CLI 探测：优先 ALONG_COMPOSE_BIN（standalone 二进制），再 docker compose 插件，再 docker-compose。
function probeCompose() {
  if (process.env.ALONG_COMPOSE_BIN) {
    const bin=process.env.ALONG_COMPOSE_BIN;
    if (spawnSync(bin,['version'],{timeout:20_000,encoding:'utf8'}).status===0) return [bin];
    return null;
  }
  if (spawnSync('docker',['compose','version'],{timeout:20_000,encoding:'utf8'}).status===0) return ['docker','compose'];
  if (spawnSync('docker-compose',['version'],{timeout:20_000,encoding:'utf8'}).status===0) return ['docker-compose'];
  return null;
}
const composeCli=probeCompose();

// ---- compose 结构与路径基准（§3.1，验收 #5 静态部分） ------------------------------------------

test('server Compose services use Shanghai local time',()=>{
  const serviceSets={
    'docker-compose.yml':['host','superagent'],
    'docker-compose.cloud.yml':['anchor','host','superagent'],
    'docker-compose.tier2.yml':['netns'],
    'docker-compose.public-ip.yml':['edge','acme'],
  };
  for (const [file, names] of Object.entries(serviceSets)) {
    const {services}=parseDocument(readFileSync(join(DEPLOY_DIR,file),'utf8')).toJS();
    for (const name of names) assert.equal(services[name].environment.TZ,'Asia/Shanghai',`${file} ${name}`);
  }
});

test('base Compose exposes only the Host and gives both services the same bridge secret',()=>{
  const {host,superagent}=composeDoc.services;
  assert.deepEqual(Object.keys(composeDoc.services).sort(),['host','superagent']);
  assert.deepEqual(host.ports,['443:4176']);
  assert.equal(superagent.ports,undefined);
  assert.equal(superagent.network_mode,'service:host');
  assert.equal(host.environment.ALONG_TLS_MODE,'ca');
  assert.equal(host.environment.ALONG_SUPERAGENT_URL,'http://127.0.0.1:3082');
  assert.equal(host.environment.ALONG_BRIDGE_TOKEN_FILE,'/run/secrets/bridge-token');
  assert.equal(superagent.environment.ALONG_BRIDGE_TOKEN_FILE,host.environment.ALONG_BRIDGE_TOKEN_FILE);
  assert.ok(host.secrets.includes('bridge-token')&&superagent.secrets.includes('bridge-token'));
  assert.equal(composeDoc.secrets['bridge-token'].file,'../../secrets/bridge-token');
  assert.deepEqual(host.volumes,['../../data/host:/data']);
  assert.match(host.healthcheck.test.join(' '),/https:\/\/127\.0\.0\.1:4176\/health/);
  assert.match(superagent.healthcheck.test.join(' '),/http:\/\/127\.0\.0\.1:3082/);
});

// ---- Dockerfile.host：基础镜像、openssl、host→web 完整 import 闭包（§4-M5） ---------------------

test('Dockerfile.host：node:22-slim+openssl（digest pin），COPY 的 web 文件与当次实测的 host→web import 闭包完全一致',()=>{
  assert.match(dockerHost,/FROM node:22-bookworm-slim@sha256:[0-9a-f]{64}$/m,'node:22 系按 digest pin（G-8，浮动 tag 禁止）');
  assert.match(dockerHost,/apt-get install[^\n]*openssl/,'slim 无 openssl，而 host 启动即 execFileSync openssl 生成证书（host/agent-host.mjs:46）');
  assert.match(dockerHost,/COPY package\.json package-lock\.json \.\/\nRUN npm ci --omit=dev --ignore-scripts/,'按锁文件安装 Host 运行依赖');
  assert.ok(dockerHost.split('\n').some(line=>line==='COPY host/ host/'),'放行的 Host 模块与 schema 保留相对路径');
  assert.match(dockerHost,/CMD \["node", "host\/agent-host\.mjs"\]/,'容器入口 = agent-host');
  // 闭包以当次代码实测为准（§4-M5「闭包随代码演进会变，改 host→web 引用后同步改这里」）
  const copied=copyWebFiles(dockerHost).sort();
  assert.deepEqual(copied,[...webClosureSet].sort(),
    `Dockerfile.host 的 web COPY 列表必须等于当次实测闭包（实测 ${[...webClosureSet].sort().join(', ')}）`);
  for (const file of webClosureSet) {
    assert.ok(existsSync(join(ROOT,'web',file)),`闭包文件真实存在：web/${file}`);
    assert.ok(readFileSync(join(ROOT,'tools','build.mjs'),'utf8').includes(`'${file}'`),
      `web/${file} 已登记在 tools/build.mjs 白名单（§4-M5）`);
  }
  // 镜像里也不得 COPY 闭包之外的 web 文件（镜像不携带前端页面，web 静态页由 GitHub Pages/App 提供，§3.1）
  const allCopied=copyTokens(dockerHost).filter(token=>token!=='web/'&&token!=='host/');
  assert.deepEqual(allCopied.filter(token=>token.startsWith('web/')).map(token=>token.slice(4)).sort(),
    [...webClosureSet].sort(),'COPY 的 web 文件恰好是闭包，不多不少');
  for (const token of allCopied) {
    assert.ok(existsSync(join(ROOT,token)),`Dockerfile.host COPY 的源路径真实存在：${token}`);
  }
});

// ---- deploy/agent-dsh 锁文件：dsh pin 与传递依赖全部锁定（G-8，§3.3-(3) 验收 4） --------------

test('deploy/agent-dsh 锁文件存在，锁定 @deepseek-ai/dsh@0.2.2-rc.5 且 packages 含传递依赖条目',()=>{
  assert.equal(dshManifest.dependencies['@deepseek-ai/dsh'],'0.2.2-rc.5','清单 pin（与 compose ALONG_DSH_VERSION 一致，前测已断言）');
  assert.equal(dshManifest.private,true,'private 标记（不该被误发布）');
  const lock=JSON.parse(readFileSync(join(DEPLOY_DIR,'agent-dsh','package-lock.json'),'utf8'));
  assert.equal(lock.lockfileVersion,3,'npm ci（node:24 镜像 npm 10）可消费的锁文件格式');
  const dshEntry=lock.packages['node_modules/@deepseek-ai/dsh'];
  assert.ok(dshEntry,'lock.packages 含 @deepseek-ai/dsh 条目');
  assert.equal(dshEntry.version,'0.2.2-rc.5','dsh 版本被锁文件固定');
  assert.match(dshEntry.resolved??'',/^https:\/\/registry\.npmjs\.org\//,'integrity 来源为官方 registry 的固定 tarball');
  assert.ok(dshEntry.integrity,'dsh 条目带 integrity 哈希');
  // 传递依赖条目：dsh 的每个直接依赖都要在 packages 里有锁定条目，且总量远多于 root+dsh 两个
  const dshDeps=Object.keys(dshEntry.dependencies??{});
  assert.ok(dshDeps.length>0,'dsh 声明直接依赖');
  for (const dep of dshDeps) {
    assert.ok(lock.packages[`node_modules/${dep}`],`dsh 直接依赖被锁文件固定：${dep}`);
  }
  assert.ok(Object.keys(lock.packages).length>dshDeps.length+2,
    `packages 含传递依赖条目（${Object.keys(lock.packages).length} 条 > 直接依赖 ${dshDeps.length}+2）`);
});

test('the deployment environment example uses non-sensitive values and shared credential files',()=>{
  const values=Object.fromEntries(envExample.split('\n').filter(line=>/^[A-Z_]+=/.test(line)).map(line=>line.split('=')));
  assert.equal(values.ALONG_TLS_MODE,'ca');
  assert.equal(values.ALONG_BRIDGE_TOKEN_FILE,'/run/secrets/bridge-token');
  assert.ok(Object.values(values).every(value=>!/[0-9a-f]{32,}|BEGIN|PRIVATE KEY/i.test(value)));
});

test('两个 Docker 构建共享根目录白名单，目录中的任意文件不会整包放行',()=>{
  for (const {build} of Object.values(composeDoc.services)) {
    assert.equal(resolve(DEPLOY_DIR,build.context),resolve(ROOT));
    assert.ok(!existsSync(join(ROOT,build.dockerfile+'.dockerignore')),'没有覆盖根目录白名单的 Dockerfile 专用规则');
  }
  const source=readFileSync(join(ROOT,'.dockerignore'),'utf8');
  const lines=source.split('\n').map(line=>line.trim()).filter(line=>line&&!line.startsWith('#'));
  assert.deepEqual(lines,[
    '*','!package.json','!LICENSE','!package-lock.json','!host/*.mjs','!web/*.mjs',
    // 云端 Host 镜像整目录 COPY web/，静态资源也要放行（deploy/Dockerfile.host.cloud）。
    '!web/*.html','!web/*.css','!web/*.png','!web/*.webmanifest',
    '!deploy/agent-dsh/package.json','!deploy/agent-dsh/package-lock.json',
    // Tier 2 长驻镜像（deploy/Dockerfile.superagent）的启动脚本与设置播种脚本。
    '!deploy/superagent-start.sh','!deploy/superagent-seed.mjs',
    // 读取面收紧的推导脚本（审查 P1-1）。
    '!deploy/superagent-preset-lockdown.mjs',
  ]);
  // 白名单语义不变（G-8，§3.3-(3)）：`*` 打头 + 只放行具体路径——非 glob 的放行项必须真实存在，
  // 任何不含通配的「新文件」都不会命中任何放行行。
  assert.equal(lines[0],'*','默认拒绝一切，白名单只增不改');
  for (const line of lines.filter(item=>item.startsWith('!')&&!item.includes('*'))) {
    assert.ok(existsSync(join(ROOT,line.slice(1))),`白名单放行项必须真实存在的具体文件（防目录级整包放行）：${line}`);
  }
});

// ---- docker compose config（验收 #5 第 1 条；门控：本机有可用 compose CLI 才跑） --------------

function composeWithoutApns() {
  return compose.split('\n')
    .filter(line=>{
      if (/^\s*ALONG_APNS_(KEY_FILE|TEAM_ID|KEY_ID):/.test(line)) return false;
      if (/^  apns-key:\s*\{file/.test(line)) return false;
      return true;
    })
    .map(line=>line.includes('[apns-key, bridge-token]')?line.replace('[apns-key, bridge-token]','[bridge-token]'):line)
    .join('\n');
}

test('docker compose config 校验通过；按注释删除 apns-key 三处引用后的变体同样通过', {skip: composeCli?false:'本机没有可用的 docker compose CLI（可用 ALONG_COMPOSE_BIN 指定 standalone 二进制）'},()=>{
  const run=(args,label)=>{
    const result=spawnSync(composeCli[0],[...composeCli.slice(1),...args],{encoding:'utf8',timeout:120_000});
    assert.equal(result.status,0,`${label} 失败（exit ${result.status}）：${result.stderr||result.stdout}`);
    return result;
  };
  run(['-f',COMPOSE_FILE,'config','-q'],'原始 compose config 校验');
  // 完整解析输出里，卷与 additional context 必须落在真实路径（真实解析器兜底静态断言）
  const full=run(['-f',COMPOSE_FILE,'config'],'原始 compose config 解析');
  // 上游来源默认是远端 git 上下文（审查 P1-2），不是本地路径——
  // compose config 里它必须原样保留那个「远端 + 固定提交」的字面量。
  assert.ok(full.stdout.includes('github.com/artstur/along-superagent.git#'),
    'config 解析出的 additional_contexts 必须是钉住提交的远端 git 上下文');
  // 验收 #5 可选路径：删除 apns-key 三处引用后编排仍然成立（up 行为留 Runbook 第 5 步）
  const dir=mkdtempSync(join(tmpdir(),'along-deploy-noapns-'));
  try {
    const variant=join(dir,'compose-noapns.yml');
    writeFileSync(variant,composeWithoutApns());
    const stripped=composeWithoutApns();
    assert.ok(!stripped.includes('apns-key:          {file'),'变体删除了顶层 secrets.apns-key');
    assert.ok(!/^      ALONG_APNS_/m.test(stripped),'变体删除了 host 的三个 APNs env');
    assert.ok(stripped.includes('secrets: [bridge-token]'),'变体保留桥接凭证');
    run(['-f',variant,'--project-directory',DEPLOY_DIR,'config','-q'],'删除 apns-key 引用后的 compose config 校验');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('record_success refuses to record a success ledger when container image ids cannot be read',()=>{
  const dir=mkdtempSync(join(tmpdir(),'along-record-success-'));
  try {
    const script=readFileSync(join(DEPLOY_DIR,'auto-deploy.sh'),'utf8');
    const fn=name=>{
      const lines=script.split('\n');let start=lines.findIndex(line=>line===`${name}() {`);
      assert.ok(start>=0,`${name} 存在`);let end=start;while(end<lines.length&&lines[end]!=='}')end++;
      return lines.slice(start,end+1).join('\n');
    };
    const bin=join(dir,'bin');mkdirSync(bin);
    const docker=join(bin,'docker');
    writeFileSync(docker,`#!/bin/sh\nif [ "$1" = inspect ] && [ "$2" = -f ]; then\n  case "$4" in\n    c_host) [ -n "$STUB_HOST_ID" ] && printf '%s\\n' "$STUB_HOST_ID";;\n    c_sa) [ -n "$STUB_SA_ID" ] && printf '%s\\n' "$STUB_SA_ID";;\n  esac\nfi\nexit 0\n`);
    chmodSync(docker,0o700);
    const state=join(dir,'last.env'),prev=join(dir,'prev.env'),versions=join(dir,'versions');
    const harness=`log(){ printf '%s\\n' "$*" >&2; }\n${fn('state_write')}\n${fn('container_image_id')}\n${fn('version_id')}\n${fn('version_file')}\n${fn('record_success')}\nHOST_CONTAINER=c_host SUPERAGENT_CONTAINER=c_sa STATE_FILE=${JSON.stringify(state)} PREV_STATE_FILE=${JSON.stringify(prev)} VERSIONS_DIR=${JSON.stringify(versions)}\nrecord_success aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb /release /compose.yml`;
    const run=ids=>spawnSync('bash',['-c',harness],{encoding:'utf8',env:{...process.env,PATH:`${bin}:${process.env.PATH}`,...ids},timeout:20_000});
    const missing=run({});
    assert.notEqual(missing.status,0,'读不到镜像 ID 时不得登记成功');
    assert.equal(existsSync(state),false,'不得写出空的 HOST_IMAGE/SUPERAGENT_IMAGE');
    assert.equal(existsSync(prev),false);
    const ok=run({STUB_HOST_ID:'sha256:hostimage',STUB_SA_ID:'sha256:superimage'});
    assert.equal(ok.status,0,ok.stderr);
    const ledger=readFileSync(state,'utf8');
    assert.match(ledger,/^HOST_IMAGE=sha256:hostimage$/m);
    assert.match(ledger,/^SUPERAGENT_IMAGE=sha256:superimage$/m);
    const version=readFileSync(join(versions,'aaaaaaaaaaaa-bbbbbbbbbbbb.env'),'utf8');
    assert.match(version,/^HOST_TAG=along-host:rel-aaaaaaaaaaaa-bbbbbbbbbbbb$/m);
    assert.match(version,/^SUPERAGENT_TAG=along-superagent:rel-aaaaaaaaaaaa-bbbbbbbbbbbb$/m);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

// ---- along bundle 预置可从干净 checkout 构建（门控：需要相邻仓库） ----------------------------

test('along bundle 的 COPY 清单在沿用 Along Agent 的干净 checkout 时均存在', {skip: existsSync(ADJACENT)?false:'需要相邻的 along-superagent 仓库（CI 只 checkout 本仓库）'},()=>{
  const tokens=bundleCopies.flatMap(copy=>copy.slice(0,-1)).map(token=>token.replace(/^\//,''));
  const tracked=spawnSync('git',['ls-files'],{cwd:ADJACENT,encoding:'utf8'});
  assert.equal(tracked.status,0,'git ls-files 可用');
  const trackedSet=new Set(tracked.stdout.split('\n').filter(Boolean));
  for (const token of tokens) {
    assert.ok(existsSync(join(ADJACENT,token)),`bundle 源路径真实存在：${token}`);
    if (token.endsWith('/')) {
      assert.ok([...trackedSet].some(file=>file.startsWith(token)),`${token} 在相邻仓库里有 git 跟踪文件`);
    } else {
      assert.ok(trackedSet.has(token),`${token} 是相邻仓库的 git 跟踪文件（fresh clone 可构建的前提）`);
    }
  }
  const libTracked=spawnSync('git',['ls-files','lib/'],{cwd:ADJACENT,encoding:'utf8'});
  assert.equal(libTracked.stdout.trim(),'','lib/ 在相邻仓库里没有任何 git 跟踪文件（佐证不得 COPY lib/）');
});
