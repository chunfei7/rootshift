import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import { requestJson, startIsolatedBackend } from './orchestratorHarness.mjs';

const MIXED_LEDGER_ID = 'L0120';

/**
 * The desk's background endpoints have a different lifecycle from /run.
 * Keep the real Node backend and SQLite, but simulate the local Python service
 * so CI can exercise a service restart without Qwen credentials.
 */
async function startBatchStub() {
  const jobs = new Map();
  const starts = [];
  let nextId = 1;
  let lastJobId;
  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const reply = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    try {
      if (req.method === 'POST' && url.pathname === '/orchestrate-batch/start') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const { cases } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const useQwen = url.searchParams.get('use_qwen') === 'true';
        const jobId = String(nextId++);
        lastJobId = jobId;
        starts.push({ useQwen, total: cases.length });
        jobs.set(jobId, { cases, useQwen, done: false });
        return reply(200, { job_id: jobId, status: 'running', total: cases.length });
      }

      if (req.method === 'GET' && url.pathname.startsWith('/orchestrate-batch/jobs/')) {
        const job = jobs.get(url.pathname.split('/').at(-1));
        // This is how a restarted AI service responds for an in-memory job it lost.
        if (!job) return reply(404, { detail: 'No such morning run' });
        const total = job.cases.length;
        if (!job.done) return reply(200, { status: 'running', total, done: 1 });

        const mode = job.useQwen ? 'qwen-route' : 'rule-based';
        const cases = job.cases.map(c => {
          const mixed = c.ledger.reference === 'TRX38304646';
          const specialists = mixed ? ['reference', 'amount'] : [];
          const handoffs = specialists.flatMap(specialist => [
            { from: 'orchestrator', to: specialist, message: 'Review the evidence' },
            { from: specialist, to: 'orchestrator', message: 'Mismatch remains', status: 'done' },
          ]);
          // Deliberately suggest a match to verify the backend owns the outcome.
          return { case_id: c.case_id, specialists, handoffs, trace: [], mode, outcome: 'matched' };
        });
        return reply(200, {
          status: 'done', total, done: total,
          result: { cases, qwen_routed: job.useQwen ? total : 0, qwen_investigated: 0 },
        });
      }
      return reply(404, { detail: 'Unexpected test request' });
    } catch (error) {
      return reply(500, { detail: error.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    starts,
    loseJobs: () => jobs.clear(),
    finish: () => { jobs.get(lastJobId).done = true; },
    stop: () => new Promise((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve())),
  };
}


test('background morning run saves results and allows a rules-only retry after the AI loses its job',
  { timeout: 30000 },
  async t => {
    const ai = await startBatchStub();
    t.after(() => ai.stop());
    const { base, stop } = await startIsolatedBackend({ aiServiceUrl: ai.url });
    t.after(stop);

    const api = (route, options) => requestJson(base + '/api/orchestrator/' + route, options);
    const post = { method: 'POST', body: {} };
    assert.equal((await api('progress')).body.status, 'idle');
    assert.equal((await api('run')).status, 404);

    const first = await api('start', post);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.status, 'running');
    assert.equal(first.body.total, 85);
    assert.equal((await api('start', post)).status, 409, 'do not start twice while active');
    assert.equal((await api('progress')).body.done, 1);

    ai.finish();
    const completed = await api('progress');
    assert.equal(completed.status, 200);
    assert.equal(completed.body.status, 'done');
    assert.equal(Object.hasOwn(completed.body, 'result'), false);
    const saved = await api('run');
    assert.equal(saved.status, 200);
    assert.equal(saved.body.mode, 'qwen-agent'); // simulated provider output
    assert.equal(saved.body.summary.total, 204);

    assert.equal((await api('start', post)).status, 200);
    ai.loseJobs();
    const failed = await api('progress');
    assert.equal(failed.status, 200, JSON.stringify(failed.body));
    assert.equal(failed.body.status, 'failed');
    assert.match(failed.body.error, /no such morning run/i);
    assert.deepEqual((await api('progress')).body, failed.body, 'failure stays visible until retry');
    assert.deepEqual((await api('run')).body, saved.body, 'keep the last successful run');

    const retry = await api('start?use_qwen=false', post);
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.status, 'running');
    assert.deepEqual(ai.starts, [
      { useQwen: true, total: 85 },
      { useQwen: true, total: 85 },
      { useQwen: false, total: 85 },
    ]);

    ai.finish();
    assert.equal((await api('progress')).body.status, 'done');
    const recovered = await api('run');
    assert.equal(recovered.status, 200);
    assert.equal(recovered.body.mode, 'rule-based');
    const mixed = recovered.body.cases.filter(c => c.ledger_id === MIXED_LEDGER_ID);
    assert.equal(mixed.length, 1);
    assert.equal(mixed[0].risk.level, 'high');
    assert.equal(mixed[0].outcome, 'needs_person');
    assert.equal(mixed[0].execution_authorized, false);
    assert.notEqual(mixed[0].status, 'Resolved');
    assert.deepEqual(mixed[0].handoffs.filter(h => h.to === 'orchestrator').map(h => h.from),
      ['reference', 'amount']);
  });
