import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const windows = process.platform === 'win32';
const limit = 2 * 1024 * 1024;
const integration = {
  codex: { name: 'Codex', entry: 'MEGAMIND_CODEX_EXE' },
  claude: { name: 'Claude Code', entry: 'MEGAMIND_CLAUDE_EXE' }
};
const providerLabel = (name) => integration[name].name;

function executable(provider) {
  const configured = process.env[integration[provider].entry];
  if (configured) {
    if (path.isAbsolute(configured) && (!windows || configured.toLowerCase().endsWith('.exe')) && existsSync(configured)) return configured;
    return null;
  }
  const suffix = windows ? '.exe' : '';
  const name = provider + suffix;
  const candidates = [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin')];
  return candidates.filter((directory) => path.isAbsolute(directory)).map((directory) => path.join(directory, name)).find(existsSync) ?? null;
}

function environment(provider) {
  const runtime = /^(PATH|PATHEXT|HOME|USERPROFILE|LOCALAPPDATA|APPDATA|SystemRoot|SystemDrive|ComSpec|WINDIR|LANG|LANGUAGE|LC_[A-Z_]+|TZ|TERM|XDG_[A-Z_]+)$/i;
  const providerVars = provider === 'codex' ? /^(CODEX_HOME|OPENAI_API_KEY)$/i
    : /^(ANTHROPIC_API_KEY|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)|AWS_(REGION|DEFAULT_REGION|PROFILE)|GOOGLE_(CLOUD_PROJECT|APPLICATION_CREDENTIALS)|ANTHROPIC_(VERTEX_PROJECT_ID|FOUNDRY_RESOURCE))$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => runtime.test(name) || providerVars.test(name)));
}

function claudeAuthentication(env) {
  return Boolean(env.ANTHROPIC_API_KEY || env.CLAUDE_CODE_USE_BEDROCK === '1' ||
    env.CLAUDE_CODE_USE_VERTEX === '1' || env.CLAUDE_CODE_USE_FOUNDRY === '1');
}

export async function doctor() {
  const results = {};
  for (const provider of Object.keys(integration)) {
    const command = executable(provider);
    const env = environment(provider);
    const version = command ? spawnSync(command, ['--version'], { env, encoding: 'utf8', timeout: 6000, windowsHide: true }) : null;
    const verified = version?.status === 0;
    const configured = provider === 'codex' || claudeAuthentication(env);
    const authentication = provider === 'claude' ? (configured ? 'Provider environment configured' : 'Needs API key or supported cloud access')
      : 'Sign in through the official Codex CLI';
    results[provider] = { installed: verified, ready: verified && configured, version: verified ? scrub(version.stdout, 120) : null, authentication };
  }
  return results;
}

export function commandLine(provider, stage) {
  const readOnly = stage === 'review';
  if (provider === 'codex') return ['-a', 'never', '--disable', 'hooks', '--disable', 'plugins', '-c', 'web_search="disabled"',
    '-c', 'sandbox_workspace_write.network_access=false',
    ...(windows ? ['--enable', 'prefer_mxc', '-c', 'windows.sandbox="unelevated"'] : []),
    'exec', '--ignore-user-config', '--ephemeral',
    '--sandbox', readOnly ? 'read-only' : 'workspace-write', '--json', '--skip-git-repo-check', '-'];
  if (provider === 'claude') {
    const tools = readOnly ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write';
    return ['--print', '--restricted', '--no-chrome', '--no-session-persistence', '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}', '--disallowedTools', 'mcp__*',
      '--permission-mode', 'dontAsk', '--tools', tools, '--allowedTools', tools,
      '--output-format', 'stream-json', '--verbose'];
  }
  throw new Error('Unknown coding assistant.');
}

export function scrub(text, max = 2200) {
  return String(text ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1f]/g, '')
    .replace(/\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16})\b/g, '[redacted]')
    .trim().slice(0, max);
}

export function decodeEvent(provider, event, emit) {
  if (provider === 'codex') {
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      emit('note', event.item.text);
    } else if (event.type === 'item.completed' && event.item?.type === 'command_execution') {
      const item = event.item;
      emit('check', item.command, item.exit_code);
    } else if (event.type === 'turn.failed' || event.type === 'error') {
      emit('error', event.error?.message ?? event.message ?? 'Codex reported a failure.');
    } else if (event.type === 'turn.completed') {
      return 'complete';
    }
  } else if (event.type === 'assistant') {
    for (const content of event.message?.content ?? []) {
      if (content.type === 'text') emit('note', content.text);
      if (content.type === 'tool_use' && ['Read', 'Grep', 'Glob', 'Edit', 'Write'].includes(content.name)) {
        emit('tool', content.name);
      }
    }
  } else if (event.type === 'result') {
    if (event.is_error || event.subtype !== 'success') {
      emit('error', event.result ?? event.errors?.join('\n') ?? 'Claude Code reported a failure.');
      return 'failed';
    }
    if (event.result) emit('summary', event.result);
    return 'complete';
  }
  return null;
}

function stopProcess(child) {
  if (!child.pid) return;
  if (windows) {
    const system = process.env.SystemRoot ?? 'C:\\Windows';
    const kill = spawn(path.join(system, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true, stdio: 'ignore'
    });
    kill.on('error', () => child.kill());
    kill.on('close', (code) => { if (code !== 0) child.kill(); });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

export async function runProvider(provider, stage, { cwd, prompt, signal, emit }) {
  const command = executable(provider);
  const label = providerLabel(provider);
  const env = environment(provider);
  if (!command) throw new Error('Install the official ' + label + ' CLI and restart MegaMind.');
  if (provider === 'claude' && !claudeAuthentication(env)) {
    throw new Error('Set up Claude Code with your own Anthropic API key or supported cloud access before launching MegaMind.');
  }
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'megamind-provider-'));
  try {
    await new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Error('Stopped.'));
      const child = spawn(command, commandLine(provider, stage), {
        cwd, env: { ...env, TEMP: runtime, TMP: runtime, TMPDIR: runtime },
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !windows
      });
      let done = false;
      let failed = false;
      let tooMuch = false;
      let buffer = '';
      let stderr = '';
      let read = 0;
      const abort = () => stopProcess(child);
      const timer = setTimeout(abort, 12 * 60 * 1000);
      signal.addEventListener('abort', abort, { once: true });
      const finish = (error) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        error ? reject(error) : resolve();
      };
      const line = (record) => {
        let data;
        try { data = JSON.parse(record); } catch { return; }
        const result = decodeEvent(provider, data, (type, value, exitCode) => {
          if (type === 'error') failed = true;
          emit(type, scrub(value, type === 'check' ? 250 : 2200), exitCode);
        });
        if (result === 'complete') done = true;
        if (result === 'failed') failed = true;
      };
      child.on('error', () => finish(new Error('Could not start ' + label + '. Check the CLI installation.')));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (tooMuch) return;
        read += Buffer.byteLength(chunk);
        if (read > limit) {
          tooMuch = true;
          abort();
          return;
        }
        const lines = (buffer + chunk).split('\n');
        buffer = lines.pop();
        for (const value of lines) line(value);
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-1600); });
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
      child.on('close', (code) => {
        if (buffer) line(buffer);
        if (signal.aborted) return finish(new Error('Stopped.'));
        if (tooMuch) return finish(new Error(label + ' produced too much output.'));
        if (code !== 0 || !done || failed) {
          const detail = scrub(stderr, 300);
          return finish(new Error(label + ' did not finish the task.' + (detail ? ' ' + detail : ' Check its sign-in and version.')));
        }
        finish();
      });
    });
  } finally {
    await rm(runtime, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
