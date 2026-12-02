import { readFileSync } from 'node:fs';

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const bundleIdPattern = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function buildParts(build) {
  if (typeof build !== 'string' || !/^[0-9]+(?:\.[0-9]+){0,2}$/.test(build)) {
    throw new Error('invalid CFBundleVersion');
  }
  const parts = build.split('.').map(BigInt);
  return [parts[0], parts[1] ?? 0n, parts[2] ?? 0n];
}

function readCoreBuild(payload, bundleId) {
  const apps = payload?.result?.apps;
  if (payload?.info?.outcome !== 'success' || !Array.isArray(apps) || apps.length > 1) {
    throw new Error('invalid CoreDevice app list');
  }
  if (apps.length === 0) return 'absent';
  const app = apps[0];
  if (typeof app?.bundleIdentifier !== 'string' || app.bundleIdentifier.toLowerCase() !== bundleId) {
    throw new Error('unexpected CoreDevice bundle identifier');
  }
  const build = app.bundleVersion;
  buildParts(build);
  return build;
}

function readUsbBuild(payload, bundleId) {
  if (!isRecord(payload)) throw new Error('invalid usbmux app list');
  const apps = Object.entries(payload);
  // An unfiltered iPhone inventory includes built-in apps even before Along is installed.
  const validEntry = ([id, app]) => bundleIdPattern.test(id) && isRecord(app) && Object.keys(app).length > 0;
  if (apps.length === 0 || !apps.every(validEntry)) {
    throw new Error('invalid usbmux app entry');
  }
  const matches = apps.filter(([id]) => id.toLowerCase() === bundleId);
  if (matches.length === 0) return 'absent';
  if (matches.length !== 1) throw new Error('ambiguous usbmux bundle identifier');
  const build = matches[0][1].CFBundleVersion;
  buildParts(build);
  return build;
}

function compareBuilds(installed, candidate) {
  const current = buildParts(installed);
  const next = buildParts(candidate);
  const differingPart = current.findIndex((part, index) => part !== next[index]);
  if (differingPart === -1) return 'same';
  return current[differingPart] > next[differingPart] ? 'newer' : 'older';
}

const [mode, value, candidate] = process.argv.slice(2);
try {
  if (mode === 'validate') {
    buildParts(value);
  } else if (mode === 'compare') {
    console.log(compareBuilds(value, candidate));
  } else if (mode === 'core' || mode === 'usbmux') {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    const readBuild = mode === 'core' ? readCoreBuild : readUsbBuild;
    console.log(readBuild(payload, value.toLowerCase()));
  } else {
    throw new Error('invalid parser mode');
  }
} catch {
  process.exitCode = 1;
}
