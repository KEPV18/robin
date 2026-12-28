import fs from 'node:fs';
import vault from '../lib/vault.cjs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export function initProfile(profile, runtime, soul) {
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  for (const [name, value] of [
    ['gateway.key', () => vault.pack(randomBytes(32).toString('hex') + '\n', 'gateway.key')],
    ['SOUL.md', fs.readFileSync(soul)],
    ['config.yaml', JSON.stringify({
      // Codex first once signed in, then the free OpenCode model, which needs no account.
      model: { default: 'opencode/deepseek-v4.1-flash-free', provider: 'opencode-cli' },
      fallback_providers: [{ provider: 'opencode-cli', model: 'opencode/deepseek-v4.1-flash-free' }],
      gateway: { multiplex_profiles: false, platforms: { api_server: { enabled: true } } },
      agent: { max_turns: 60 },
      // Summarise at 60K, trim big old tool results from 30K (originals kept in cache/pruned/),
      // and compact a conversation resumed after 30 idle minutes: long chats stay fast.
      compression: { threshold_tokens: 60000, proactive_prune_tokens: 30000, idle_compact_after_seconds: 1800 },
      // Big, rarely used tools are found through tool_search instead of being sent on every call.
      tools: { tool_search: { defer: ['computer_use', 'session_search', 'image_generate', 'process_manage', 'cronjob_manage',
        'browser_vault', 'text_to_speech', 'drive_preview', 'gui_tour', 'desktop_preview', 'annotate_preview', 'manage_catalog',
        'show_tip', 'desktop_project', 'close_terminal', 'set_theme', 'read_terminal', 'read_window_below', 'focus_pane',
        'delegate_task', 'manage_connections', 'browser_exec', 'execute_code', 'web_extract'] } },
      // Skills that teach another way to do what Robin's own tools do (Google, GitHub, desktop),
      // or that only work on macOS: hidden so the model goes straight to the right tool.
      skills: { disabled: ['apple-notes', 'apple-reminders', 'findmy', 'imessage', 'google-workspace', 'himalaya',
        'email-inbox-triage', 'computer-use', 'github', 'inspecting-hermes-desktop-dom', 'hermes-agent-skill-authoring'] },
      delegation: { fallback_providers: [] },
      memory: { memory_enabled: true, user_profile_enabled: true },
      approvals: { mode: 'manual' },
    }, null, 2) + '\n'],
  ]) {
    if (name === 'gateway.key' && vault.read(path.join(profile, name)) !== null) continue;
    try { fs.writeFileSync(path.join(profile, name), typeof value === 'function' ? value() : value, { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const configFile = path.join(profile,'config.yaml');
  try {
    const config = JSON.parse(fs.readFileSync(configFile,'utf8'));
    config.plugins ??= {};
    config.plugins.enabled ??= [];
    if (!config.plugins.enabled.includes('robin_workspace')) {
      config.plugins.enabled.push('robin_workspace');
      fs.writeFileSync(configFile+'.new', JSON.stringify(config,null,2)+'\n',{mode:0o600});
      fs.renameSync(configFile+'.new',configFile);
    }
  } catch {console.error('Check profile configuration. Enable robin_workspace manually in plugins.enabled.');}
  fs.writeFileSync(path.join(profile, 'runtime.path'), runtime + '\n', { mode: 0o600 });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  initProfile(...process.argv.slice(2));
}
