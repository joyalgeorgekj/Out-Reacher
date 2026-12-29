import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const mock = pathToFileURL(path.join(root, 'tester/mock.mjs')).href;
const PORT = 4399, base = `http://localhost:${PORT}`;

// Each run works in a temporary copy, so your real leads are never touched
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'or-'));
  fs.cpSync(path.join(root, 'src'), path.join(dir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'));
  for (const f of ['profile.json', 'categories.json']) fs.copyFileSync(path.join(root, 'data', f), path.join(dir, 'data', f));
  fs.writeFileSync(path.join(dir, 'data/leads.json'), '[]');
  return dir;
}
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DASH_KEY: '1', GEMINI_API_KEY: 'test', DAILY_DRAFTS: '0', UK_CH_API_KEY: '', DATA_GOV_IN_API_KEY: '', GITHUB_REPOSITORY: 'me/repo', GITHUB_REPOSITORY_OWNER: 'me', GITHUB_TOKEN: 'test' };
const get = async (p) => (await fetch(base + p, { headers: { 'X-OR': '1' } })).json();
const post = async (p, body = {}) => (await fetch(base + p, { method: 'POST', headers: { 'X-OR': '1' }, body: JSON.stringify(body) })).json();
const lead = async (id) => (await get('/api/leads')).find((l) => l.id === id);

test('dashboard server', async (t) => {
  const server = spawn(process.execPath, ['--import', mock, 'src/app.mjs'], { cwd: sandbox(), env });
  t.after(() => server.kill());
  await new Promise((ok, no) => { server.stdout.on('data', ok); server.on('exit', () => no(new Error('Server did not start'))); });
  for (let i = 0; i < 50 && (await get('/api/leads')).length < 3; i++) await new Promise((r) => setTimeout(r, 100));

  await t.test('ranks by category and skips the rest', async () => {
    const ids = (await get('/api/leads')).map((l) => l.id).sort();
    assert.deepEqual(ids, ['acme', 'bolt', 'hopper']);
    assert.ok((await lead('acme')).score > (await lead('hopper')).score);
  });
  await t.test('rejects requests without the key', async () => {
    assert.equal((await fetch(base + '/api/leads')).status, 401);
  });
  await t.test('finds a contact and drafts a message', async () => {
    await post('/api/find', { id: 'acme' });
    await post('/api/draft', { id: 'acme' });
    const l = await lead('acme');
    assert.equal(l.status, 'draft');
    assert.ok(l.message.includes('built something'));
  });
  await t.test('blocks bad targets and copy-paste messages', async () => {
    assert.match((await post('/api/approve', { id: 'bolt', platform: 'linkedin', target: 'not-a-link', message: 'x' })).error, /valid target/);
    await post('/api/approve', { id: 'acme' });
    const { message } = await lead('acme');
    assert.match((await post('/api/approve', { id: 'bolt', platform: 'email', target: 'a@bolt.example', message })).error, /Too similar/);
  });
  await t.test('queue hands out one job, then pauses for manual sending', async () => {
    assert.equal((await post('/api/job', { dry: true })).id, 'acme');
    assert.equal(await post('/api/job'), null);
    await post('/api/result', { id: 'acme', status: 'manual', kind: 'message' });
    await post('/api/now', { id: 'bolt', platform: 'email', target: 'a@bolt.example', message: 'Totally different words for the second company here' });
    assert.equal(await post('/api/job'), null);
    await post('/api/done', { id: 'acme', sent: true, kind: 'message' });
    assert.equal((await lead('acme')).status, 'sent');
    assert.equal((await post('/api/job')).id, 'bolt');
  });
  await t.test('accepts only LinkedIn results that name the company', async () => {
    await post('/api/search-result', { id: 'hopper', results: [
      { url: 'https://www.linkedin.com/in/wrong', title: 'Kim - CEO - Other Co' },
      { url: 'https://in.linkedin.com/in/right', title: 'Sam Lee - Founder - Hopper' },
    ] });
    assert.equal((await lead('hopper')).candidates.length, 1);
  });
});

test('GitHub digest lists new companies once, without contacts', () => {
  const cwd = sandbox();
  const run = () => execFileSync(process.execPath, ['--import', mock, 'src/app.mjs', 'digest'], { cwd, env, encoding: 'utf8' });
  run();
  const issue = fs.readFileSync(path.join(cwd, 'issues.log'), 'utf8');
  assert.match(issue, /@me/);
  assert.match(issue, /Acme/);
  assert.doesNotMatch(issue, /asha@/);
  assert.match(run(), /Nothing new/);
});

test('extension and dashboard files are valid', () => {
  const ext = path.join(root, 'extension');
  const m = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  for (const f of [m.background.service_worker, m.options_ui.page, ...m.content_scripts[0].js]) assert.ok(fs.existsSync(path.join(ext, f)), f);
  for (const f of ['background.js', 'content.js', 'options.js']) execFileSync(process.execPath, ['--check', path.join(ext, f)]);
  new Function(fs.readFileSync(path.join(root, 'src/dashboard.html'), 'utf8').match(/<script>([\s\S]*)<\/script>/)[1]);
});
