import {createInterface} from 'node:readline';

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const NGINX_ACCESS_TIME = /^[^[]*\[(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})\]/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseInstant(value) {
  const parts = ISO_TIMESTAMP.exec(value);
  if (!parts) return NaN;
  const localClock = new Date(parts[1] + 'Z');
  if (!Number.isFinite(localClock.getTime()) || localClock.toISOString().slice(0, 19) !== parts[1]) return NaN;
  return Date.parse(value);
}

function logInstant(line, format) {
  if (format === 'iso') return parseInstant(line.split(/\s/, 1)[0]);

  const parts = NGINX_ACCESS_TIME.exec(line);
  if (!parts) return NaN;
  const [, day, month, year, clock, offsetHour, offsetMinute] = parts;
  const monthNumber = String(MONTHS.indexOf(month) + 1).padStart(2, '0');
  return parseInstant(year + '-' + monthNumber + '-' + day + 'T' + clock + offsetHour + ':' + offsetMinute);
}

async function main(args) {
  const [cutoff, format] = args;
  const end = parseInstant(cutoff);
  if (!Number.isFinite(end) || cutoff.includes('.')) {
    throw new Error('cutoff must include seconds and an explicit timezone (Z or ±HH:MM)');
  }
  const start = end - DAY_MS;
  if (args.length === 1) {
    const isoSecond = time => new Date(time).toISOString().replace('.000Z', 'Z');
    process.stdout.write(isoSecond(start) + '\t' + isoSecond(end) + '\n');
    return;
  }
  if (args.length !== 2 || !['iso', 'nginx-access'].includes(format)) {
    throw new Error('usage: node deploy/audit-window.mjs <cutoff> [iso|nginx-access]');
  }

  const lines = createInterface({input: process.stdin, crlfDelay: Infinity});
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber++;
    const time = logInstant(line, format);
    if (!Number.isFinite(time)) throw new Error('invalid ' + format + ' timestamp at line ' + lineNumber);
    if (start <= time && time < end) process.stdout.write(new Date(time).toISOString() + '\t' + line + '\n');
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
