'use strict';
// What's on screen (the window in front, every open window of a tracked app) and the "one tracker" lock.
// Plain Windows calls through koffi, which ships ready-built for Windows: nothing to compile.
const koffi = require('koffi');
const path = require('path');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');

const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()');
const GetWindowTextLengthW = user32.func('int __stdcall GetWindowTextLengthW(void *hWnd)');
const GetWindowTextW = user32.func('int __stdcall GetWindowTextW(void *hWnd, _Out_ uint8_t *buf, int max)');
const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(void *hWnd, _Out_ uint32_t *pid)');
const IsWindowVisible = user32.func('int __stdcall IsWindowVisible(void *hWnd)');
const EnumWindowsProc = koffi.proto('int __stdcall EnumWindowsProc(void *hWnd, intptr_t lParam)');
const EnumWindows = user32.func('int __stdcall EnumWindows(EnumWindowsProc *cb, intptr_t lParam)');
const OpenProcess = kernel32.func('void * __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)');
const CloseHandle = kernel32.func('int __stdcall CloseHandle(void *h)');
const QueryFullProcessImageNameW = kernel32.func('int __stdcall QueryFullProcessImageNameW(void *h, uint32_t flags, _Out_ uint8_t *buf, _Inout_ uint32_t *size)');
const CreateMutexW = kernel32.func('void * __stdcall CreateMutexW(void *attrs, int owner, str16 name)');
const OpenMutexW = kernel32.func('void * __stdcall OpenMutexW(uint32_t access, int inherit, str16 name)');

const QUERY_LIMITED = 0x1000, SYNCHRONIZE = 0x00100000;

function titleOf(hwnd) {
  const n = GetWindowTextLengthW(hwnd);
  if (!n) return '';
  const buf = Buffer.alloc((n + 1) * 2);
  const len = GetWindowTextW(hwnd, buf, n + 1);
  return buf.toString('utf16le', 0, len * 2);
}

function pidOf(hwnd) { const pid = [0]; GetWindowThreadProcessId(hwnd, pid); return pid[0]; }

const exeCache = new Map();   // pid -> exe name (a pid's exe never changes; cleared now and then)
function exeOf(pid) {
  if (exeCache.has(pid)) return exeCache.get(pid);
  let exe = null;
  const h = OpenProcess(QUERY_LIMITED, 0, pid);
  if (h) {
    const buf = Buffer.alloc(2048), size = [1024];
    if (QueryFullProcessImageNameW(h, 0, buf, size)) exe = path.win32.basename(buf.toString('utf16le', 0, size[0] * 2));
    CloseHandle(h);
  }
  if (exeCache.size > 500) exeCache.clear();
  exeCache.set(pid, exe);
  return exe;
}

/** {exe, title, pid} of the window in front. */
function foreground() {
  const hwnd = GetForegroundWindow();
  if (!hwnd) return { exe: null, title: null, pid: 0 };
  const pid = pidOf(hwnd);
  return { exe: exeOf(pid), title: titleOf(hwnd), pid };
}

/** [app, title] for every visible window of a tracked app, in front or not. */
function appWindows(apps) {
  const found = [];
  EnumWindows((hwnd) => {
    if (IsWindowVisible(hwnd)) {
      const t = titleOf(hwnd);
      if (t) {
        const app = apps[(exeOf(pidOf(hwnd)) || '').toLowerCase()];
        if (app) found.push([app, t]);
      }
    }
    return 1;
  }, 0);
  return found;
}

// Windows' own bits that have windows but aren't apps you'd time
const NOT_APPS = new Set(['explorer.exe', 'applicationframehost.exe', 'textinputhost.exe', 'systemsettings.exe', 'searchhost.exe',
  'startmenuexperiencehost.exe', 'shellexperiencehost.exe', 'lockapp.exe', 'taskmgr.exe', 'work timer.exe', 'electron.exe',
  'python.exe', 'pythonw.exe', 'conhost.exe', 'dwm.exe', 'nvidia overlay.exe', 'widgets.exe', 'gamebar.exe',
  'steamwebhelper.exe', 'edgegameassist.exe', 'msedgewebview2.exe', 'crashpad_handler.exe', 'nvcontainer.exe', 'rtkuwp.exe']);
/** Programs with a visible window right now: [{exe, title}] (one each), for picking an app to count. */
function runningApps() {
  const seen = new Map();
  EnumWindows((hwnd) => {
    if (IsWindowVisible(hwnd)) {
      const t = titleOf(hwnd), exe = (exeOf(pidOf(hwnd)) || '').toLowerCase();
      if (t && exe && !NOT_APPS.has(exe) && !seen.has(exe)) seen.set(exe, t);
    }
    return 1;
  }, 0);
  return [...seen].map(([exe, title]) => ({ exe, title })).sort((a, b) => a.exe.localeCompare(b.exe));
}

let lock = null;
/** true if no other tracker (a second copy of this app) is running for this data folder. Held until exit. */
function takeLock(name) {
  const other = OpenMutexW(SYNCHRONIZE, 0, name);
  if (other) { CloseHandle(other); return false; }
  lock = CreateMutexW(null, 0, name);
  return true;
}

module.exports = { foreground, appWindows, runningApps, takeLock };
