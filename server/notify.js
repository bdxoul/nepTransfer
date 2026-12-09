'use strict';

/**
 * Desktop/phone notifications for the host ("Someone downloaded X", "New file in your inbox").
 *
 *   Termux   termux-notification (needs the Termux:API app + `pkg install termux-api`)
 *   Linux    notify-send
 *   macOS    osascript
 *   Windows  PowerShell balloon tip
 *   Any      NEP_NOTIFY_CMD="your command"  (gets NEP_TITLE and NEP_BODY in its environment)
 *
 * Turned on/off in the Host page (stored in shares/settings.json) or with `node nep.js notify on|off`.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let settingsFile = null;
function init(dataDir) { settingsFile = path.join(dataDir, 'settings.json'); }

function settings() {
  try { return Object.assign({ notify: true }, JSON.parse(fs.readFileSync(settingsFile, 'utf8'))); } catch (e) { return { notify: true }; }
}
function setSettings(patch) {
  const s = Object.assign(settings(), patch);
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, JSON.stringify(s, null, 1));
  return s;
}

function which(name) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      try { if (fs.statSync(path.join(dir, name + ext)).isFile()) return path.join(dir, name + ext); } catch (e) { /* next */ }
    }
  }
  return null;
}

function method() {
  if (process.env.NEP_NOTIFY_CMD) return 'custom';
  if (which('termux-notification')) return 'termux';
  if (process.platform === 'darwin') return 'macos';
  if (process.platform === 'win32') return 'windows';
  if (which('notify-send')) return 'linux';
  return null;
}

function run(cmd, args, env) {
  try {
    const c = spawn(cmd, args, { stdio: 'ignore', env: Object.assign({}, process.env, env || {}), windowsHide: true });
    // termux-notification waits forever if the Termux:API app is missing
    const t = setTimeout(() => { try { c.kill(); } catch (e) { /* gone */ } }, 15000);
    t.unref();
    c.on('exit', () => clearTimeout(t));
    c.on('error', () => clearTimeout(t));
  } catch (e) { /* ignore */ }
}

let seq = 0;
const recent = new Map();

/** Fire-and-forget. Identical messages within 10 s are sent once. */
function notify(title, body) {
  if (process.env.NEP_NO_NOTIFY || !settings().notify) return false;
  const key = title + '\n' + body;
  const now = Date.now();
  if (recent.get(key) > now - 10000) return false;
  recent.set(key, now);
  if (recent.size > 200) recent.clear();
  console.log('[notify] ' + title + ' - ' + body);
  switch (method()) {
    case 'custom': run(process.platform === 'win32' ? 'cmd' : 'sh', process.platform === 'win32' ? ['/c', process.env.NEP_NOTIFY_CMD] : ['-c', process.env.NEP_NOTIFY_CMD], { NEP_TITLE: title, NEP_BODY: body }); break;
    case 'termux': run('termux-notification', ['--title', title, '--content', body, '--group', 'nepTransfer', '--id', 'nep' + (++seq % 50), '--priority', 'high']); break;
    case 'linux': run('notify-send', ['-a', 'nepTransfer', title, body]); break;
    case 'macos': run('osascript', ['-e', 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run', title, body]); break;
    case 'windows': {
      const ps = '$t=$env:NEP_TITLE;$b=$env:NEP_BODY;Add-Type -AssemblyName System.Windows.Forms;$n=New-Object System.Windows.Forms.NotifyIcon;' +
        '$n.Icon=[System.Drawing.SystemIcons]::Information;$n.Visible=$true;$n.ShowBalloonTip(8000,$t,$b,"Info");Start-Sleep 9;$n.Dispose()';
      run('powershell', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { NEP_TITLE: title, NEP_BODY: body });
      break;
    }
    default: return false;
  }
  return true;
}

module.exports = { init, notify, settings, setSettings, method };
