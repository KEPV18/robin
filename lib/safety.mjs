// Guard rails. Two layers:
//   1. blockedReason()  — hard no. Never runs, no approval can unlock it.
//   2. requiresApproval() — runs only after the user clicks approve in the UI.
import path from 'node:path';
import os from 'node:os';

const DENIED_PATH_PARTS = [
  '.ssh', '.gnupg', '.aws', '.password-store', '.kube', '.docker/config.json',
  '.netrc', '.git-credentials', 'id_rsa', 'id_ed25519', '.mozilla', '.config/BraveSoftware',
  '.config/google-chrome', '.local/share/keyrings',
];

const DENIED_COMMANDS = [
  /\brm\s+(-[a-z]*\s+)*\/(\s|$)/i,          // rm / ...
  /\brm\s+-[a-z]*[rf]/i,                     // rm -rf
  /\bmkfs(\.\w+)?\b/i,
  /\bdd\s+[^\n]*of=\/dev\//i,
  /\bsudo\b|\bsu\s+-\b|\bdoas\b/i,
  /\bshutdown\b|\breboot\b|\bpoweroff\b|\bhalt\b|\binit\s+0\b/i,
  /\bchmod\s+-R\s+777\b/i,
  /\bchown\b/i,
  /\b(useradd|userdel|passwd|visudo)\b/i,
  /:\s*\(\s*\)\s*\{/,                        // fork bomb
  /\bcurl\b[^\n|]*\|\s*(ba|z|fi)?sh/i,
  /\bwget\b[^\n|]*\|\s*(ba|z|fi)?sh/i,
  /\b(mv|cp)\b[^\n]*\/etc\//i,
  /\btruncate\b|\bshred\b|\bwipefs\b/i,
  />\s*\/dev\/(sd|nvme|disk)/i,
  /\bgit\s+push\b[^\n]*--force/i,
  /\bsystemctl\s+(stop|disable|mask)\b/i,
];

const SAFE_COMMANDS = new Set([
  'ls', 'cat', 'head', 'tail', 'wc', 'file', 'stat', 'tree',
  'df', 'du', 'free', 'uptime', 'uname', 'whoami', 'id', 'date', 'cal', 'hostname',
  'ps', 'pgrep', 'pidof', 'lscpu', 'lsblk', 'lsusb', 'lspci', 'sensors', 'nvidia-smi',
  'ip', 'ss', 'nmcli', 'ping', 'dig', 'host',
  'which', 'whereis', 'type', 'echo', 'printf', 'pwd', 'env',
  'git', 'node', 'npm', 'python3', 'ollama', 'rg', 'grep', 'find', 'sort', 'uniq', 'cut',
  'journalctl', 'systemctl',
]);

const SHELL_META = /[;&|><`$(){}\n]/;

function expandHome(p) {
  const s = String(p || '').trim();
  if (!s) return os.homedir();
  if (s === '~') return os.homedir();
  if (s.startsWith('~/')) return path.join(os.homedir(), s.slice(2));
  return s;
}

export function resolveInside(p, root) {
  const abs = path.resolve(root, expandHome(p));
  return abs;
}

function pathDenied(abs) {
  const lower = abs.toLowerCase();
  return DENIED_PATH_PARTS.some((part) => lower.includes(part.toLowerCase()));
}

export function blockedReason(name, args = {}, root = os.homedir()) {
  if (['read_file', 'write_file', 'list_dir', 'search_files'].includes(name)) {
    const target = resolveInside(args.path || '.', root);
    if (!target.startsWith(path.resolve(root))) {
      return `That path is outside the allowed folder (${root}).`;
    }
    if (pathDenied(target)) return 'That path holds secrets and is never allowed.';
  }

  if (name === 'run_command') {
    const cmd = String(args.command || '');
    if (!cmd.trim()) return 'Empty command.';
    for (const re of DENIED_COMMANDS) {
      if (re.test(cmd)) return 'That command is destructive. It will not run here, even with approval.';
    }
  }

  if (name === 'open_url') {
    const u = String(args.url || '');
    if (!/^https?:\/\//i.test(u)) return 'Only http and https links.';
  }

  return null;
}

export function requiresApproval(name, args = {}) {
  if (name === 'write_file') return true;
  if (name === 'run_command') {
    const cmd = String(args.command || '').trim();
    if (SHELL_META.test(cmd)) return true;           // pipes, redirects, chaining
    const first = cmd.split(/\s+/)[0].replace(/^.*\//, '');
    if (!SAFE_COMMANDS.has(first)) return true;
    if (first === 'systemctl' && /\b(start|restart|enable)\b/.test(cmd)) return true;
    if (first === 'git' && /\b(push|reset|clean|checkout|commit)\b/.test(cmd)) return true;
    if (first === 'find' && /-delete|-exec/.test(cmd)) return true;
    return false;
  }
  return false;
}

export function describeRisk(name, args = {}) {
  if (name === 'write_file') {
    return `Write to ${args.path} (${String(args.content || '').length} chars)`;
  }
  if (name === 'run_command') return `Run shell command: ${String(args.command || '').slice(0, 160)}`;
  return `${name}`;
}
