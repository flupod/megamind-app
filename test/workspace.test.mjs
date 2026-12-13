import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { applyPatch, baseline, eligible, preparePatch, resolveProject, writeSnapshot } from '../src/project.mjs';
import { lineDiff } from '../src/diff.mjs';
import { Workspace, demoPrompt } from '../src/queue.mjs';
import { commandLine, decodeEvent } from '../src/provider.mjs';
import { startServer } from '../src/server.mjs';

async function temp(t) {
  const parent = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(parent, 'megamind-test-'));
  t.after(async () => {
    assert.equal(path.dirname(root), parent);
    assert.match(path.basename(root), /^megamind-test-/);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

async function fixture(t) {
  const root = await temp(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe', windowsHide: true });
  git('init', '-q');
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, '.env'), 'DEMO_SECRET=synthetic\n');
  await writeFile(path.join(root, 'src', 'demo.mjs'), 'export const answer = 1;\n');
  await writeFile(path.join(root, 'image.png'), Buffer.from([0, 2, 9]));
  git('-c', 'core.autocrlf=false', 'add', '.env', 'src/demo.mjs', 'image.png');
  await writeFile(path.join(root, 'untracked.txt'), 'local draft\n');
  return root;
}

async function settled(workspace, task, until = ['ready', 'failed', 'completed', 'stopped']) {
  for (let i = 0; i < 180; i++) {
    const result = workspace.list().tasks.find(({ id }) => id === task.id);
    if (until.includes(result.state)) return result;
    await pause(20);
  }
  throw new Error('Task did not finish.');
}

test('eligible tracked source reflects the current working tree', async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, 'src', 'demo.mjs'), 'export const answer = 3;\n');
  const contents = await baseline(root);
  assert.deepEqual([...contents.files.keys()], ['src/demo.mjs']);
  assert.match(contents.files.get('src/demo.mjs').toString(), /answer = 3/);
  assert.equal(contents.tracked.size, 3);
  await assert.rejects(resolveProject(path.join(root, 'src')), /root/);
});

test('path rules reject traversal, hidden paths, and dependency directories', () => {
  for (const candidate of ['../escape.js', '/absolute.js', 'C:/outside.js', 'folder\\hidden.js', '.git/config',
    '.env', 'token.p12', 'credentials.json', 'data/private/a.txt', 'node_modules/demo/index.js', 'LPT1.js']) {
    assert.equal(eligible(candidate), false, candidate);
  }
  assert.equal(eligible('test/spec.mjs'), true);
  assert.equal(eligible('src/test case.txt'), true);
});

test('snapshot and apply refuse a linked directory', async (t) => {
  const root = await fixture(t);
  const target = await temp(t);
  await writeFile(path.join(target, 'note.js'), 'outside\n');
  const link = path.join(root, 'linked');
  await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(applyPatch(root, [{ label: 'linked/note.js', before: Buffer.from('outside\n'), after: Buffer.from('change\n') }]), /outside/);
  assert.equal(await readFile(path.join(target, 'note.js'), 'utf8'), 'outside\n');
  const copy = await temp(t);
  await symlink(target, path.join(copy, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(preparePatch(copy, { files: new Map(), tracked: new Set() }), /link/i);
});

test('patch preflight protects newer edits and untracked files', async (t) => {
  const root = await fixture(t);
  const copy = await temp(t);
  const base = await baseline(root);
  await writeSnapshot(copy, base.files);
  const original = path.join(root, 'src', 'demo.mjs');
  await writeFile(path.join(copy, 'src', 'demo.mjs'), 'export const answer = 2;\n');
  await writeFile(path.join(copy, 'untracked.txt'), 'would replace draft\n');
  const proposed = await preparePatch(copy, base);
  await assert.rejects(applyPatch(root, proposed), /changed/);
  assert.equal(await readFile(original, 'utf8'), 'export const answer = 1;\n');
  await writeFile(original, 'export const answer = 9;\n');
  await assert.rejects(applyPatch(root, proposed.slice(0, 1)), /changed/);
  assert.equal(await readFile(original, 'utf8'), 'export const answer = 9;\n');
});

test('three modes call the intended providers and require explicit apply', async (t) => {
  const root = await fixture(t);
  const called = [];
  const workspace = new Workspace({ provider: async (name, stage, { cwd, prompt, emit }) => {
    assert.notEqual(cwd, root);
    assert.equal((await readFile(path.join(cwd, 'src', 'demo.mjs'), 'utf8')).includes('answer'), true);
    called.push(name + ':' + stage);
    if (stage === 'edit') await writeFile(path.join(cwd, 'src', 'demo.mjs'), 'export const answer = 2;\n');
    else assert.match(prompt, /answer = 2/);
    emit('note', 'Finished stage');
  } });
  const project = await workspace.add(root);
  assert.throws(() => workspace.submit({ projectId: project.id, mode: 'codex', prompt: 'task' }), /Confirm/);
  for (const mode of ['codex', 'claude', 'pair']) {
    const task = workspace.submit({ projectId: project.id, mode, prompt: 'Change the answer', approved: true });
    const result = await settled(workspace, task);
    assert.equal(result.state, 'ready', result.error);
    assert.equal(workspace.getPatch(task.id).files[0].after, 'export const answer = 2;\n');
    assert.equal(await readFile(path.join(root, 'src', 'demo.mjs'), 'utf8'), 'export const answer = 1;\n');
    if (mode === 'pair') {
      for (let attempt = 0; attempt < 40; attempt++) {
        try { await workspace.apply(task.id); break; }
        catch (error) { if (!/current task/.test(error.message)) throw error; await pause(20); }
      }
      assert.equal(workspace.getPatch(task.id).state, 'applied');
    }
  }
  assert.deepEqual(called, ['codex:edit', 'claude:edit', 'codex:edit', 'claude:review']);
  assert.equal(await readFile(path.join(root, 'src', 'demo.mjs'), 'utf8'), 'export const answer = 2;\n');
});

test('reviewer changes and provider errors do not stop unrelated jobs', async (t) => {
  const root = await fixture(t);
  const workspace = new Workspace({ provider: async (name, stage, { cwd, prompt }) => {
    if (name === 'claude' && stage === 'edit') throw new Error('Provider unavailable');
    const target = path.join(cwd, 'src', 'demo.mjs');
    await writeFile(target, stage === 'review' ? '' : 'export const answer = 5;\n');
    assert.match(prompt, /change/i);
  } });
  const project = await workspace.add(root);
  const queue = ['pair', 'claude', 'codex'].map((mode) => workspace.submit({ projectId: project.id, mode, prompt: 'Change the answer', approved: true }));
  assert.match((await settled(workspace, queue[0])).error, /reviewer changed/);
  assert.match((await settled(workspace, queue[1])).error, /Provider unavailable/);
  assert.equal((await settled(workspace, queue[2])).state, 'ready');
  assert.equal(workspace.getPatch(queue[0].id).files.length, 0);
  assert.equal(workspace.getPatch(queue[1].id).files.length, 0);
});

test('Stop aborts the active provider and Cancel skips a queued task', async (t) => {
  const root = await fixture(t);
  let starts = 0;
  const workspace = new Workspace({ provider: async (_name, _stage, { signal }) => {
    starts++;
    await pause(20000, null, { signal });
  } });
  const project = await workspace.add(root);
  const start = () => workspace.submit({ projectId: project.id, mode: 'codex', prompt: 'Wait', approved: true });
  const first = start();
  const second = start();
  await settled(workspace, first, ['running']);
  for (let attempt = 0; !starts && attempt < 60; attempt++) await pause(20);
  assert.equal(starts, 1);
  workspace.stop(second.id);
  workspace.stop(first.id);
  assert.equal((await settled(workspace, first)).state, 'stopped');
  assert.equal((await settled(workspace, second)).state, 'stopped');
  assert.equal(starts, 1);
});

test('offline demo edits the sample and runs real fixture checks', async () => {
  const workspace = new Workspace({ demo: true, provider: () => assert.fail('Demo called an external provider.') });
  const task = workspace.submit({ projectId: 'demo', mode: 'pair', prompt: demoPrompt });
  const view = await settled(workspace, task);
  assert.equal(view.state, 'ready', view.error);
  assert.equal(view.changeCount, 2);
  assert.equal(view.events.filter((event) => event.type === 'check').length, 1);
  assert.equal(view.events.find((event) => event.type === 'check').exitCode, 0);
  await assert.rejects(workspace.apply(task.id), /regular session/);
});

test('HTTP session rejects unauthenticated and cross-origin requests', async (t) => {
  const app = await startServer({ demo: true });
  t.after(() => app.close());
  const headers = { Authorization: 'Bearer ' + app.secret };
  const open = await fetch(app.origin);
  assert.equal(open.status, 200);
  assert.match(open.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await fetch(app.origin + '/api/state')).status, 401);
  assert.equal((await fetch(app.origin + '/api/state', { headers: { ...headers, Origin: 'https://external.example' } })).status, 403);
  const result = await fetch(app.origin + '/api/state', { headers });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).projects[0].name, 'Tiny Metrics');
  assert.equal((await fetch(app.origin + '/api/tasks', { method: 'POST', headers, body: '{}' })).status, 400);
});

test('provider adapters use fixed permissions and parse structured events', () => {
  const codex = commandLine('codex', 'edit');
  assert.ok(codex.includes('workspace-write'));
  assert.ok(codex.includes('never'));
  assert.ok(!codex.includes('--yolo'));
  assert.ok(commandLine('codex', 'review').includes('read-only'));
  const claude = commandLine('claude', 'edit');
  assert.ok(claude.includes('--restricted'));
  assert.ok(claude.includes('dontAsk'));
  assert.ok(!claude.some((arg) => /Bash|bypassPermissions/.test(arg)));
  assert.equal(commandLine('claude', 'review').includes('Read,Glob,Grep'), true);
  const events = [];
  assert.equal(decodeEvent('codex', { type: 'turn.completed' }, () => {}), 'complete');
  decodeEvent('codex', { type: 'item.completed', item: { type: 'command_execution', command: 'node --test', exit_code: 1 } }, (...args) => events.push(args));
  assert.equal(decodeEvent('claude', { type: 'result', subtype: 'success', result: 'Done' }, (...args) => events.push(args)), 'complete');
  assert.deepEqual(events, [['check', 'node --test', 1], ['summary', 'Done']]);
  assert.equal(decodeEvent('claude', { type: 'result', subtype: 'error_max_turns' }, () => {}), 'failed');
});

test('line preview highlights changes and bounds work for large files', () => {
  assert.deepEqual(lineDiff('one\nold', 'one\nnew').map(({ kind }) => kind), ['equal', 'removed', 'added']);
  assert.deepEqual(lineDiff(null, 'new'), [{ kind: 'added', b: 1, text: 'new' }]);
  assert.equal(lineDiff('x\n'.repeat(1500), 'x\n'.repeat(1500)), null);
});
