import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, fileLog } from '../index.js';

const setup = (options = {}) => {
  const ran = [];
  const entries = [];
  const g = gate({
    tools: {
      lookup: { rule: 'allow', run: async (i) => { ran.push(['lookup', i]); return 'found'; } },
      refund: { rule: ({ amount }) => (amount <= 20 ? 'allow' : 'ask'), cost: (i) => i.amount, run: async (i) => { ran.push(['refund', i]); return 'ok'; } },
      drop: { rule: 'deny', run: async () => ran.push(['drop']) },
      forgotten: { run: async () => ran.push(['forgotten']) },
      login: { rule: 'allow', redact: ['password'], run: async () => 'in' },
      broken: { rule: 'allow', cost: 5, run: async () => { throw new Error('boom'); } },
    },
    log: (e) => { entries.push(e); },
    ...options,
  });
  return { g, ran, entries };
};

test('allowed tools run and return their result', async () => {
  const { g } = setup();
  assert.equal(await g.call('lookup', { id: 1 }), 'found');
});

test('denied tools and tools without a rule never run', async () => {
  const { g, ran } = setup();
  await assert.rejects(g.call('drop'), { code: 'denied' });
  await assert.rejects(g.call('forgotten'), { code: 'denied' });
  assert.deepEqual(ran, []);
});

test('unknown names are refused, including ones on the object prototype', async () => {
  const { g } = setup();
  await assert.rejects(g.call('nope'), { code: 'unknown_tool' });
  await assert.rejects(g.call('toString'), { code: 'unknown_tool' });
});

test('a rule can depend on the input', async () => {
  const asked = [];
  const { g } = setup({ approve: async (r) => { asked.push(r); return true; } });
  await g.call('refund', { amount: 10 });
  assert.equal(asked.length, 0);
  await g.call('refund', { amount: 50 });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].cost, 50);
});

test('a no, no approver and a timeout all stop the call and give the money back', async () => {
  for (const options of [{ approve: async () => false }, {}, { approve: () => new Promise(() => {}), approveTimeoutMs: 10 }, { approve: async () => 'yes' }]) {
    const { g, ran } = setup(options);
    await assert.rejects(g.call('refund', { amount: 50 }), { code: 'refused' });
    assert.deepEqual(ran, []);
    assert.equal(g.spent, 0);
  }
});

test('the budget holds when calls run at the same time', async () => {
  const { g, ran } = setup({ budget: 30 });
  const results = await Promise.allSettled([20, 20, 10].map((amount) => g.call('refund', { amount })));
  assert.deepEqual(results.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled']);
  assert.equal(ran.length, 2);
  assert.equal(g.spent, 30);
});

test('a negative or missing amount cannot create budget', async () => {
  const { g } = setup({ budget: 30 });
  await assert.rejects(g.call('refund', { amount: -100 }), { code: 'bad_cost' });
  await assert.rejects(g.call('refund', { amount: 'ten' }), { code: 'bad_cost' });
});

test('what was approved is what runs, even if the caller edits it while waiting', async () => {
  const input = { amount: 50, to: { name: 'Ana' } };
  const { g, ran } = setup({ approve: async () => { input.amount = 5000; input.to.name = 'Bob'; return true; } });
  await g.call('refund', input);
  assert.deepEqual(ran[0][1], { amount: 50, to: { name: 'Ana' } });
});

test('hidden fields stay out of the log', async () => {
  const { g, entries } = setup();
  await g.call('login', { user: 'a', password: 'secret' });
  assert.ok(!JSON.stringify(entries).includes('secret'));
});

test('if the log cannot be written, the tool does not run', async () => {
  const { g, ran } = setup({ log: () => { throw new Error('disk full'); } });
  await assert.rejects(g.call('refund', { amount: 10 }), /disk full/);
  assert.deepEqual(ran, []);
  assert.equal(g.spent, 0);
});

test('a tool that fails still counts as spent, because the money may be gone', async () => {
  const { g, entries } = setup();
  await assert.rejects(g.call('broken'), /boom/);
  assert.equal(g.spent, 5);
  assert.equal(entries.at(-1).decision, 'failed');
});

test('fileLog writes one JSON line per decision', async () => {
  const path = join(await mkdtemp(join(tmpdir(), 'askfirst-')), 'log.jsonl');
  const { g } = setup({ log: fileLog(path) });
  await g.call('lookup', { id: 7 });
  const lines = (await readFile(path, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.decision), ['allowed', 'done']);
});

test('a log error after the run does not look like a failed tool', async () => {
  const { g } = setup({ log: (e) => { if (e.decision === 'done') throw new Error('disk full'); } });
  assert.equal(await g.call('lookup', { id: 1 }), 'found');
});
