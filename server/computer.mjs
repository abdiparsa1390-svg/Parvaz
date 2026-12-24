import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PS1 = path.join(__dirname, 'ps', 'ctrl.ps1');
const PS_ARGS = ['-Sta', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS1];

let daemon = null;
let daemonBuffer = '';
let daemonErr = '';
const pending = [];

export function isWindows() {
  return process.platform === 'win32';
}

function rejectAllPending(message) {
  while (pending.length) {
    const req = pending.shift();
    clearTimeout(req.timer);
    req.reject(new Error(message));
  }
}

function startDaemon() {
  if (daemon) return daemon;
  daemonErr = '';
  daemonBuffer = '';
  const child = spawn('powershell.exe', PS_ARGS, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  daemon = child;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    daemonBuffer += chunk;
    let idx;
    while ((idx = daemonBuffer.indexOf('\n')) >= 0) {
      const line = daemonBuffer.slice(0, idx).trim();
      daemonBuffer = daemonBuffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      const req = pending.shift();
      if (!req) continue;
      clearTimeout(req.timer);
      if (msg.ok) req.resolve(String(msg.out ?? '').trim());
      else req.reject(new Error(String(msg.error || 'خطا در اجرای فرمان کنترل کامپیوتر.')));
    }
  });
  child.stderr.on('data', (chunk) => {
    daemonErr += chunk;
    if (daemonErr.length > 4000) daemonErr = daemonErr.slice(-4000);
  });
  child.on('error', (err) => {
    if (daemon === child) daemon = null;
    rejectAllPending(String(err?.message || 'خطا در اجرای PowerShell.'));
  });
  child.on('exit', () => {
    if (daemon === child) daemon = null;
    rejectAllPending(
      String(daemonErr || '').replace(/\r/g, '').trim() || 'پردازش کنترل کامپیوتر بسته شد. دوباره تلاش کن.'
    );
  });
  child.stdin.on('error', () => {});
  return child;
}

process.on('exit', () => {
  try {
    daemon?.kill();
  } catch {}
});

// Keep one PowerShell process warm; each action is a single JSON line on stdin.
function daemonRequest(action, params = {}) {
  return new Promise((resolve, reject) => {
    const child = startDaemon();
    const req = { resolve, reject, timer: null };
    const timeoutMs = Math.max(30000, Number(params.timeoutMs) || 0);
    req.timer = setTimeout(() => {
      const i = pending.indexOf(req);
      if (i >= 0) pending.splice(i, 1);
      try {
        child.kill();
      } catch {}
      reject(new Error('زمان اجرای فرمان کنترل کامپیوتر تمام شد.'));
    }, timeoutMs);
    pending.push(req);
    try {
      child.stdin.write(JSON.stringify({ action, ...params }) + '\n', 'utf8');
    } catch (e) {
      const i = pending.indexOf(req);
      if (i >= 0) pending.splice(i, 1);
      clearTimeout(req.timer);
      reject(new Error(String(e?.message || e)));
    }
  });
}

// One-shot fallback: starts PowerShell with arguments in an env var.
function oneShot(action, params = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, PARVAZ_ARGS: JSON.stringify({ action, ...params }) };
    execFile(
      'powershell.exe',
      PS_ARGS,
      { env, timeout: 25000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          const msg = String(stderr || err.message || '').replace(/\r/g, '').trim();
          reject(new Error(msg || 'خطا در اجرای فرمان کنترل کامپیوتر.'));
          return;
        }
        resolve(String(stdout || '').trim());
      }
    );
  });
}

export async function runPs(action, params = {}) {
  if (!isWindows()) {
    throw new Error('کنترل موس و کیبورد فقط روی ویندوز پشتیبانی می‌شود.');
  }
  try {
    return await daemonRequest(action, params);
  } catch (err) {
    const msg = String(err?.message || err);
    // If the long-lived helper failed to start, try one isolated run.
    if (/بسته شد|PowerShell|spawn|ENOENT|EPIPE/i.test(msg) && !msg.includes('Unknown')) {
      return await oneShot(action, params);
    }
    throw err;
  }
}
