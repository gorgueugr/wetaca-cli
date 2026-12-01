// End-to-end `report create` against a local GitHub API stub: no network, no real
// issue, but the whole payload/labels/dedupe/confirmation path is exercised.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wetaca-report-create-'));
process.env.WETACA_CONFIG_DIR = TMP;
process.env.GITHUB_TOKEN = 'test-token-not-real';
process.env.WETACA_REPORT_REPO = 'acme/wetaca-cli';

const requests = [];
let server;
let base;
let created = 0;
let existingBody = null;

const R = await import('../src/report.js');
const { CliError, EXIT } = await import('../src/lib.js');

before(async () => {
  server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null });
      const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url.startsWith('/unauthorized')) return send(401, { message: 'Bad credentials' });
      if (req.method === 'GET' && req.url.startsWith('/search/issues')) {
        return send(200, { total_count: existingBody ? 1 : 0, items: existingBody ? [existingBody] : [] });
      }
      if (req.method === 'GET' && req.url.startsWith('/repos/acme/wetaca-cli/labels')) {
        return send(200, [{ name: 'bug' }, { name: 'enhancement' }]);
      }
      if (req.method === 'POST' && req.url === '/repos/acme/wetaca-cli/issues') {
        created++;
        const body = JSON.parse(raw || '{}');
        return send(201, {
          number: 100 + created, html_url: `https://github.com/acme/wetaca-cli/issues/${100 + created}`,
          state: 'open', labels: (body.labels || []).map((name) => ({ name })),
        });
      }
      send(404, { message: 'not found' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.WETACA_GITHUB_API = base;
});

after(() => server?.close());

function seed() {
  const err = new CliError(EXIT.DRIFT, 'orders returned no price field (order 12345)', { reason: 'null_field', retryable: false });
  err.stack = 'Error: x\n    at ordersShow (file:///home/x/wetaca-cli/src/commands.js:507:20)';
  R.recordLastError(err, ['orders', 'show', '12345']);
}

test('create posts a redacted issue with existing labels and a verified result', async () => {
  seed();
  requests.length = 0;
  existingBody = null;
  let summary = null;
  const confirm = async (flags, s) => { summary = s; };
  const out = await R.reportCmd('create', [], { yes: false }, { profile: 'default' }, { confirm });

  assert.equal(out.mode, 'created');
  assert.equal(out.issue.number, 101);
  assert.match(out.issue.url, /issues\/101$/);
  assert.deepEqual(out.issue.labels, ['bug']);
  assert.ok(summary.includes('acme/wetaca-cli'), 'confirmation shows the repo');
  assert.ok(summary.includes('wetaca-report-fingerprint'), 'confirmation shows the body');

  const post = requests.find((r) => r.method === 'POST');
  assert.equal(post.auth, 'Bearer test-token-not-real');
  assert.equal(post.body.title, out.title);
  assert.ok(post.body.body.includes('wetaca-report-fingerprint'));
  assert.deepEqual(post.body.labels, ['bug']);
  assert.ok(!post.body.body.includes('privacy'), 'sanity');
  // dedupe search ran before the POST
  assert.ok(requests.findIndex((r) => r.url.startsWith('/search/issues')) < requests.indexOf(post));
});

test('a second identical failure reuses the open issue instead of filing a duplicate', async () => {
  seed();
  const first = await R.reportCmd('create', [], { yes: true }, { profile: 'default' }, {});
  existingBody = { number: first.issue.number, html_url: first.issue.url, state: 'open', title: first.title, body: first.body };
  requests.length = 0;
  const before = created;
  const out = await R.reportCmd('create', [], { yes: true }, { profile: 'default' }, {});
  assert.equal(out.mode, 'existing');
  assert.equal(out.issue.number, first.issue.number);
  assert.equal(created, before, 'no POST when the fingerprint is already open');
  assert.ok(!requests.find((r) => r.method === 'POST'));
});

test('--force files a new issue even when the fingerprint exists', async () => {
  seed();
  const first = await R.reportCmd('create', [], { yes: true }, { profile: 'default' }, {});
  existingBody = { number: first.issue.number, html_url: first.issue.url, state: 'open', title: first.title, body: first.body };
  const before = created;
  const out = await R.reportCmd('create', [], { force: true, yes: true }, { profile: 'default' }, {});
  assert.equal(out.mode, 'created');
  assert.equal(created, before + 1);
});

test('a declined confirmation files nothing', async () => {
  seed();
  existingBody = null;
  const before = created;
  const confirm = async () => { throw new CliError(EXIT.USAGE, 'Cancelled by the user.', { reason: 'declined' }); };
  await assert.rejects(() => R.reportCmd('create', [], {}, { profile: 'default' }, { confirm }),
    (e) => e.exitCode === EXIT.USAGE);
  assert.equal(created, before);
});

test('a 401 from GitHub surfaces as exit 3 with actionable commands', async () => {
  process.env.WETACA_GITHUB_API = `${base}/unauthorized`;
  try {
    seed();
    await assert.rejects(() => R.reportCmd('create', [], { yes: true }, { profile: 'default' }, {}),
      (e) => e instanceof CliError && e.exitCode === EXIT.AUTH && /Bad credentials/.test(e.message));
  } finally {
    process.env.WETACA_GITHUB_API = base;
  }
});
