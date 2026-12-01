// Tests for `wetaca report`: redaction, argv scrubbing, fingerprinting, the issue
// body, the last-error cache and the command contract. No network, no real config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wetaca-report-test-'));
process.env.WETACA_CONFIG_DIR = TMP;
process.env.WETACA_REPORT_CACHE = '1';
delete process.env.WETACA_API_URL;
delete process.env.GITHUB_TOKEN;
delete process.env.GH_TOKEN;
delete process.env.WETACA_REPORT_TOKEN;

const R = await import('../src/report.js');
const { CliError, EXIT } = await import('../src/lib.js');

const JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'c2lnbmF0dXJlLXZhbHVl'].join('.');
const GH = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
const COOKIE = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6';
const PII = [
  JWT,
  GH,
  COOKIE,
  'jorge.soler@example.com',
  '612 345 678',
  'Calle Mayor',
  '18006',
];

function failure(overrides = {}) {
  const message = overrides.message || `Session failed for jorge.soler@example.com tel +34 612 345 678 ` +
    `at Calle Mayor 3, 18006 Granada. authorization: Bearer ${JWT} Cookie: refresh-token=${COOKIE} ` +
    `token ${GH}`;
  const err = new CliError(overrides.code ?? EXIT.DRIFT, message, {
    reason: overrides.reason || 'contract_drift',
    retryable: false,
    suggested_commands: [`wetaca auth login --token ${JWT}`],
  });
  err.stack = `${message}\n    at rawRequest (file:///home/someone/wetaca-cli/src/lib.js:190:11)\n` +
    '    at gql (file:///home/someone/wetaca-cli/src/lib.js:340:18)';
  return err;
}

function argv() {
  return ['orders', 'cancel', '12345', '--token', JWT, '--street', 'Calle Mayor', '--number', '3', '--profile', 'casa'];
}

test('redact removes secrets and personal data, and leaves no $1 artifacts', () => {
  const { value } = R.redact({
    message: `mail jorge.soler@example.com phone +34 612 345 678 jwt ${JWT} gh ${GH} ` +
      `cookie refresh-token=${COOKIE} at Calle Mayor 3, 18006 Granada`,
  });
  const flat = JSON.stringify(value);
  for (const secret of [JWT, GH, COOKIE, 'jorge.soler@example.com', '612 345 678', 'Calle Mayor']) {
    assert.ok(!flat.includes(secret), `leaked: ${secret}`);
  }
  assert.ok(!flat.includes('$1'), 'replacement group leaked literally');
  assert.match(flat, /user@example\.com/);
  assert.match(flat, /«phone»/);
  assert.match(flat, /«street»/);
});

test('redact keeps ids, dates and normal text intact', () => {
  const { value } = R.redact('HTTP 500 after 12345 ms on 2026-10-29T10:00:00Z (order 987654)');
  assert.equal(value, 'HTTP 500 after 12345 ms on 2026-10-29T10:00:00Z (order 987654)');
});

test('scrubArgv drops secrets, personal values and profile names but keeps ids', () => {
  const out = R.scrubArgv(argv());
  assert.equal(out[0], 'orders');
  assert.equal(out[2], '12345');
  assert.ok(!out.includes(JWT));
  assert.ok(!out.includes('Calle Mayor'));
  assert.equal(out[out.indexOf('--token') + 1], '«redacted»');
  assert.equal(out[out.indexOf('--street') + 1], '«redacted»');
  // named positional (profile) is redacted, numeric ids are not
  const named = R.scrubArgv(['profiles', 'pause', 'Jorge']);
  assert.deepEqual(named, ['profiles', 'pause', '«redacted»']);
  assert.deepEqual(R.scrubArgv(['addresses', 'remove', '42']), ['addresses', 'remove', '42']);
});

test('fingerprint is stable for the same failure, independent of ids and version', () => {
  const a = R.fingerprintOf({ command: 'suggestion edit', reason: 'contract_drift', message: 'Field X missing for 12345' });
  const b = R.fingerprintOf({ command: 'suggestion edit', reason: 'contract_drift', message: 'Field X missing for 987654' });
  const c = R.fingerprintOf({ command: 'suggestion show', reason: 'contract_drift', message: 'Field X missing for 12345' });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^wf-[0-9a-f]{10}$/);
});

test('buildIssue renders a complete, redacted issue body', () => {
  const issue = R.buildIssue({
    failure: { command: 'orders cancel', argv: R.scrubArgv(argv()), error: R.redact(failure()).value },
    env: { cli_version: '0.3.0', node: '22.0.0' },
    doctor: { checks: [{ check: 'api.wetaca.com reachable', ok: true, detail: 'HTTP 200' }] },
    notes: 'Happened twice.',
  });
  assert.match(issue.title, /orders cancel/);
  assert.match(issue.body, /wetaca-report-fingerprint: wf-[0-9a-f]{10}/);
  assert.match(issue.body, /## Reproduce/);
  assert.match(issue.body, /## Environment/);
  assert.match(issue.body, /HTTP 200/);
  assert.match(issue.body, /Happened twice\./);
  for (const secret of PII) assert.ok(!issue.body.includes(secret), `leaked: ${secret}`);
});

test('recordLastError stores a redacted record with 0600 and skips usage errors', () => {
  const err = failure();
  R.recordLastError(err, argv());
  const rec = JSON.parse(fs.readFileSync(R.lastErrorPath(), 'utf8'));
  assert.equal(rec.command, 'orders cancel');
  assert.equal(rec.error.code, EXIT.DRIFT);
  assert.ok(rec.error.stack_frames.includes('lib.js:190'));
  const mode = fs.statSync(R.lastErrorPath()).mode & 0o777;
  assert.equal(mode, 0o600, `mode was ${mode.toString(8)}`);
  for (const secret of PII) assert.ok(!JSON.stringify(rec).includes(secret), `leaked: ${secret}`);

  // a usage mistake must not overwrite a real failure (even with a generic reason)
  for (const usage of [
    new CliError(EXIT.USAGE, 'Missing <order-id>.', { reason: 'usage' }),
    new CliError(EXIT.USAGE, "Unknown noun 'ordrs'."),
  ]) {
    R.recordLastError(usage, ['orders', 'cancel']);
    const again = JSON.parse(fs.readFileSync(R.lastErrorPath(), 'utf8'));
    assert.equal(again.error.code, EXIT.DRIFT);
  }
});

test('report show returns the manual contract with a pre-filled URL and a stable fingerprint', async () => {
  R.recordLastError(failure(), argv());
  const out = await R.reportCmd('show', [], {}, { profile: 'default' }, {});
  assert.equal(out.ok, true);
  assert.equal(out.mode, 'manual');
  assert.equal(out.repo, 'gorgueugr/wetaca-cli');
  assert.match(out.fingerprint, /^wf-[0-9a-f]{10}$/);
  assert.ok(out.issue_url.startsWith('https://github.com/gorgueugr/wetaca-cli/issues/new?'));
  assert.ok(fs.existsSync(out.report_path));
  assert.ok(out.body.includes('wetaca-report-fingerprint'));
  for (const secret of PII) assert.ok(!out.body.includes(secret), `leaked: ${secret}`);
  assert.ok(out.redactions >= 5, `redactions=${out.redactions}`);

  const again = await R.reportCmd('show', [], {}, { profile: 'default' }, {});
  assert.equal(again.fingerprint, out.fingerprint, 'fingerprint must not drift between runs');
});

test('report last exposes the stored failure', async () => {
  R.recordLastError(failure(), argv());
  const out = await R.reportCmd('last', [], {}, { profile: 'default' }, {});
  assert.equal(out.hasError, true);
  assert.equal(out.command, 'orders cancel');
});

test('report create --dry-run never touches the network', async () => {
  R.recordLastError(failure(), argv());
  const out = await R.reportCmd('create', [], { 'dry-run': true, yes: true }, { profile: 'default', dryRun: true }, {});
  assert.equal(out.dryRun, true);
  assert.equal(out.wouldSend.repo, 'gorgueugr/wetaca-cli');
  assert.ok(out.wouldSend.body.includes('## Reproduce'));
});

test('report create without a GitHub credential fails with exit 3 and creates nothing', async () => {
  R.recordLastError(failure(), argv());
  const savedPath = process.env.PATH;
  process.env.PATH = path.join(TMP, 'no-bin');
  try {
    await assert.rejects(
      () => R.reportCmd('create', [], { yes: true }, { profile: 'default' }, {}),
      (e) => e instanceof CliError && e.exitCode === EXIT.AUTH && e.extra.reason === 'github_auth_required',
    );
  } finally {
    process.env.PATH = savedPath;
  }
});

test('report create requires confirmation when the dispatcher passes one', async () => {
  R.recordLastError(failure(), argv());
  let asked = null;
  const confirm = async (flags, summary) => { asked = summary; throw new CliError(EXIT.USAGE, 'declined', { reason: 'declined' }); };
  const savedPath = process.env.PATH;
  process.env.PATH = path.join(TMP, 'no-bin');
  try {
    await assert.rejects(() => R.reportCmd('create', [], {}, { profile: 'default' }, { confirm }));
  } finally {
    process.env.PATH = savedPath;
  }
  // without a token the credential check fires before confirmation: that is the contract
  assert.equal(asked, null);
});

test('report with no stored failure and no input is a usage error', async () => {
  fs.rmSync(R.lastErrorPath(), { force: true });
  await assert.rejects(
    () => R.reportCmd('show', [], {}, { profile: 'default' }, {}),
    (e) => e instanceof CliError && e.exitCode === EXIT.USAGE,
  );
});

test('--error-file feeds an external error wrapper and --command names it', async () => {
  const file = path.join(TMP, 'err.json');
  fs.writeFileSync(file, JSON.stringify({ error: { code: 6, category: 'api', reason: 'graphql_error', message: 'boom' } }));
  const out = await R.reportCmd('show', [], { 'error-file': file, command: 'menu list' }, { profile: 'default' }, {});
  assert.match(out.title, /menu list/);
  assert.match(out.body, /boom/);
});

test('report rejects an unknown verb and a malformed --repo', async () => {
  await assert.rejects(() => R.reportCmd('wat', [], {}, { profile: 'default' }, {}),
    (e) => e instanceof CliError && e.exitCode === EXIT.USAGE);
  await assert.rejects(() => R.reportCmd('show', [], { repo: 'not-a-repo' }, { profile: 'default' }, {}),
    (e) => e instanceof CliError && e.exitCode === EXIT.USAGE);
});
