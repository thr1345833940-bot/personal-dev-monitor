import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import EmbeddedPostgres from 'embedded-postgres';
import { startGateway } from '../src/gateway.mjs';
import { startAgentInbox } from '../src/agent-inbox.mjs';
import { snapshotFromEvent, validateAgent } from '../src/agent.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = value => createHash('sha256').update(value).digest('hex');
const event = (overrides = {}) => ({ eventId: randomUUID(), observedAt: new Date().toISOString(), agent: 'codex', session: hash('one'), project: '项目甲', event: 'turn_start', turn: hash('turn1'), ...overrides });
function capture(directory, root, agent, hook, payload) {
  return new Promise((resolve, reject) => {
    const p = spawn('/usr/bin/python3', ['hooks/agent_hook.py', '--agent', agent, '--directory', directory, '--root', root, '--hook', hook], { stdio: ['pipe', 'pipe', 'pipe'] });
    p.on('error', reject);
    p.on('exit', code => code === 0 ? resolve() : reject(new Error(`hook exit ${code}`)));
    p.stdin.end(JSON.stringify(payload));
  });
}
async function until(predicate, timeout = 8000) {
  const start = performance.now();
  while (performance.now() - start < timeout) {
    if (await predicate()) return performance.now() - start;
    await sleep(100);
  }
  throw Error('timed out');
}

test('hook mapping is local, fail-open, privacy-filtered and concurrent', async () => {
  const root = await mkdtemp(join(tmpdir(), 'monitor-hook-project-'));
  const directory = join(root, 'inbox');
  const payload = { hook_event_name: 'PreToolUse', cwd: root, session_id: 'session-secret', turn_id: 'turn-raw', tool_use_id: 'tool-raw', tool_name: 'Bash', tool_input: { command: 'secret-token' }, transcript_path: '/private/transcript', prompt: 'private-prompt' };
  const begin = performance.now();
  await Promise.all(Array.from({ length: 20 }, () => capture(directory, root, 'codex', 'PreToolUse', payload)));
  console.log('20 concurrent hook calls ms:', Math.round(performance.now() - begin));
  const files = await readdir(directory);
  assert.equal(files.length, 20);
  const records = await Promise.all(files.map(async file => {
    const raw = await readFile(join(directory, file), 'utf8');
    for (const sensitive of ['session-secret', 'turn-raw', 'tool-raw', 'secret-token', 'private-prompt', 'transcript', root]) assert.ok(!raw.includes(sensitive));
    return validateAgent(JSON.parse(raw));
  }));
  assert.equal(new Set(records.map(record => record.eventId)).size, 20);
  assert.equal(new Set(records.map(record => record.session)).size, 1);
  assert.equal(records[0].category, 'shell');
  await capture(directory, root, 'codex', 'PreToolUse', { ...payload, cwd: '/tmp/unrelated-project' });
  assert.equal((await readdir(directory)).length, 20);
  const agy = { hookEventName: 'PostToolUse', cwd: root, conversationId: 'agy-secret', toolCall: { name: 'run_command', id: 'tool-id', args: { password: 'secret' } }, stepIdx: 12 };
  await capture(directory, root, 'antigravity', 'PostToolUse', agy);
  const agyRecord = (await Promise.all((await readdir(directory)).map(async f => JSON.parse(await readFile(join(directory, f), 'utf8'))))).find(a => a.agent === 'antigravity');
  assert.equal(agyRecord.event, 'tool_end');
  assert.equal(agyRecord.category, 'shell');
  assert.throws(() => validateAgent({ ...agyRecord, prompt: 'secret' }));
  // Missing/invalid input is ignored and returns normally, including a non-writable destination.
  await writeFile(join(root, 'not-directory'), 'fixture');
  await capture(join(root, 'not-directory'), root, 'codex', 'PreToolUse', payload);
});

test('session state separates turns and terminal events', () => {
  const start = event();
  const running = snapshotFromEvent(null, start);
  const wait = snapshotFromEvent(running, event({ event: 'approval_request' }));
  assert.equal(wait.state, 'approval');
  const resume = snapshotFromEvent(wait, event({ event: 'tool_start' }));
  assert.equal(resume.state, 'running');
  assert.equal(resume.startedAt, start.observedAt);
  const next = snapshotFromEvent(resume, event({ turn: hash('turn2') }));
  assert.equal(snapshotFromEvent(next, event({ event: 'turn_stop' })), null);
  const stop = snapshotFromEvent(next, event({ turn: hash('turn2'), event: 'turn_stop' }));
  assert.equal(stop.state, 'idle');
  assert.equal(snapshotFromEvent(stop, event({ event: 'session_end' })).state, 'ended');
});

test('real v0.1 migration, agent inbox, SSE, offline recovery and deduplication', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-agent-db-'));
  const password = randomUUID();
  const database = new EmbeddedPostgres({ databaseDir: join(dir, 'db'), user: 'monitor', password, port: 17562, persistent: true, onLog: () => {}, onError: () => {} });
  const config = { connectionString: `postgresql://monitor:${password}@127.0.0.1:17562/postgres`, port: 17563 };
  const base = 'http://127.0.0.1:17563';
  const overview = async () => (await fetch(base + '/api/v1/overview')).json();
  const post = item => fetch(base + '/api/v1/agent-events', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(item)});
  let gateway, inbox;
  try {
    await database.initialise(); await database.start();
    // Reproduce the old schema constraint and seed existing non-Agent data.
    const seed = database.getPgClient(); await seed.connect();
    await seed.query("CREATE TABLE entities(id text PRIMARY KEY,label text NOT NULL,kind text NOT NULL CHECK(kind IN ('hardware','service')))");
    await seed.query("INSERT INTO entities VALUES('mac','本机硬件','hardware')"); await seed.end();
    gateway = await startGateway(config);
    assert.ok((await overview()).snapshots.some(s => s.id === 'mac'));
    inbox = startAgentInbox({ base, directory: dir });
    const root = await mkdtemp(join(tmpdir(), 'monitor-agent-actual-'));
    const spool = join(dir, 'agent-inbox'); await mkdir(spool, {recursive:true});
    const stream = await fetch(base + '/api/v1/stream'); const reader = stream.body.getReader(); await reader.read();
    const start = performance.now();
    const input = { cwd: root, session_id: 'codex-integration-1', turn_id: 'turn-one' };
    await capture(spool, root, 'codex', 'UserPromptSubmit', { ...input, hook_event_name: 'UserPromptSubmit', prompt: 'private' });
    const notice = await Promise.race([reader.read(), sleep(2000).then(() => { throw Error('SSE timeout'); })]);
    assert.match(new TextDecoder().decode(notice.value), /event: change/); await reader.cancel();
    const latency = performance.now() - start;
    console.log('hook → local inbox → DB → SSE ms:', Math.round(latency)); assert.ok(latency < 2000);
    const result = await overview(); assert.equal(result.agents[0].payload.state, 'running');
    assert.equal(result.agentEvents.length, 1);
    assert.equal((await post(event({session: hash('other'), prompt:'secret'}))).status, 400);
    const late = event({ session: result.agents[0].payload.session, turn: result.agents[0].payload.turn, observedAt: new Date(Date.now()-60000).toISOString(), event: 'turn_stop' });
    assert.equal((await post(late)).status, 204); assert.equal((await post(late)).status, 204);
    assert.equal((await overview()).agentEvents.length, 2); assert.equal((await overview()).agents[0].payload.state, 'running');
    await gateway.close(); gateway = undefined;
    await capture(spool, root, 'codex', 'Stop', { ...input, hook_event_name:'Stop', last_assistant_message:'private' });
    assert.ok((await readdir(spool)).some(f => f.endsWith('.json')));
    await inbox.stop(); inbox = undefined;
    gateway = await startGateway(config); inbox = startAgentInbox({base,directory:dir});
    await until(async () => (await overview()).agents[0].payload.state === 'idle');
    assert.equal((await overview()).agentEvents.filter(e => e.payload.event === 'turn_stop').length, 2);
    // Another Agent session and tool category coexist, then both survive database restarts.
    await capture(spool, root, 'antigravity', 'PreInvocation', { cwd: root, conversationId: 'agy-integration', hookEventName: 'PreInvocation' });
    await until(async () => (await overview()).agents.length === 2);
    await database.stop(); await database.start();
    await until(async () => { try { return (await overview()).agents?.length === 2; } catch { return false; } });
    assert.equal((await overview()).agentEvents.length, 4);
  } finally { await inbox?.stop(); await gateway?.close(); await database.stop(); }
});
