// wetaca-cli — `report`: turn a failure into a ready-to-send GitHub issue.
// Design rules for this module:
//   - never send a secret (token, cookie, refresh-token) — redact before anything is stored;
//   - never send personal data (email, phone, address, profile name) — redact + scrub argv;
//   - never need a Wetaca session: `report` works offline, from the last stored error;
//   - never publish without consent: `create` confirms and requires a GitHub credential.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import child_process from 'node:child_process';
import { createRequire } from 'node:module';
import { CliError, EXIT, VERSION, configDir, loadCreds, usageError } from './lib.js';

const require = createRequire(import.meta.url);
const PKG = require('../package.json');
const REPO_DEFAULT = (() => {
  const m = String(PKG.repository?.url || '').match(/github\.com[:/]([^/]+)\/([^/.]+)/);
  return m ? `${m[1]}/${m[2]}` : 'gorgueugr/wetaca-cli';
})();

const MARKER = 'wetaca-report-fingerprint';
const REDACTED = '«redacted»';
const MAX_BODY = 14000;

// ---------- redaction ----------

// Long strings that look like credentials in any shape we have seen in the wild:
// session JWTs, authorization headers, GitHub/npm tokens, cookie pairs, and the
// values of the flags that carry secrets or personal data. Several entries are
// functions because a replacer *function* does not expand `$1` in its return value.
const REDACTIONS = [
  [/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, () => REDACTED],
  [/authorization:\s*(?:bearer|token)\s+\S+/gi, () => `authorization: ${REDACTED}`],
  [/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (m, p1) => `${p1} ${REDACTED}`],
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|npm_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, () => REDACTED],
  [/\b((?:refresh-token|auth-token|customer-token|token-voucher-pending)=)[^;\s"']+/gi, (m, p1) => `${p1}${REDACTED}`],
  [/(--(?:token|refresh-token|cookies|password|code)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, (m, p1) => `${p1}${REDACTED}`],
  [/(--(?:street|number|floor|zipcode|city|notes|firstname|lastname|phone|email)=)[^\s]+/gi, (m, p1) => `${p1}${REDACTED}`],
  [/[\w.+-]+@[\w-]+\.[\w.-]{2,}/g, () => 'user@example.com'],
  // phone numbers with or without separators (+34 612 345 678)
  [/(?:\+34[\s.-]?)?\b[6789]\d{2}[\s.-]?\d{3}[\s.-]?\d{3}\b/g, () => '«phone»'],
  // Spanish street lines: "Calle Mayor 3", "Av. de la Constitución 12"
  [/\b(?:Calle|C\/|Avenida|Av\.|Plaza|Paseo|Camino|Rúa|Carrer|Ctra\.)\s+[^,.;\n«»]{2,40}/gi, () => '«street»'],
  // postal code followed by a city name ("18006 Granada")
  [/\b\d{5}\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]{2,}/g, () => '«zip city»'],
  [/\b[A-Za-z0-9_-]{40,}\b/g, () => REDACTED],
];

function scrubPaths(s) {
  const home = os.homedir();
  if (home && home.length > 3) s = s.split(home).join('~');
  return s.replace(/\b[A-Za-z]:\\Users\\[^\\\s"']+/gi, 'C:\\Users\\~');
}

// Redacts one string; returns { value, count }.
function redactString(input) {
  let s = String(input);
  let count = 0;
  for (const [re, to] of REDACTIONS) {
    s = s.replace(re, (...args) => {
      count++;
      return typeof to === 'function' ? to(...args) : to;
    });
  }
  return { value: scrubPaths(s), count };
}

// Deep redaction with a size cap. Returns { value, count }.
export function redact(input) {
  let count = 0;
  const walk = (v, depth) => {
    if (v == null) return v;
    if (typeof v === 'string') {
      const r = redactString(v.length > 4000 ? v.slice(0, 4000) + '…' : v);
      count += r.count;
      return r.value;
    }
    if (typeof v === 'number' || typeof v === 'boolean') return v;
    if (depth > 5) return '«deep»';
    if (Array.isArray(v)) return v.slice(0, 40).map((x) => walk(x, depth + 1));
    if (typeof v === 'object') {
      const out = {};
      for (const [k, x] of Object.entries(v).slice(0, 60)) out[k] = walk(x, depth + 1);
      return out;
    }
    return String(v);
  };
  const value = walk(input, 0);
  return { value, count };
}

// ---------- argv scrubbing ----------

const SECRET_FLAGS = new Set(['token', 'refresh-token', 'cookies', 'password', 'code',
  'street', 'number', 'floor', 'zipcode', 'city', 'notes', 'firstname', 'lastname', 'phone', 'email']);
// Positional args that are not ids but names / codes.
const NAME_POSITIONALS = {
  profiles: ['pause', 'resume'],
  vouchers: ['apply'],
  giftcards: ['redeem'],
};

// Rebuild the failing command with secrets and personal values removed, so the
// report can be pasted in a public issue.
export function scrubArgv(argv = []) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = (eq === -1 ? a.slice(2) : a.slice(2, eq)).toLowerCase();
      if (SECRET_FLAGS.has(key)) {
        if (eq !== -1) { out.push(`${a.slice(0, eq + 1)}${REDACTED}`); continue; }
        out.push(a);
        if (i + 1 < argv.length && !String(argv[i + 1]).startsWith('--')) { out.push(REDACTED); i++; }
        continue;
      }
    }
    out.push(a);
  }
  const [noun, verb] = out;
  if (NAME_POSITIONALS[noun]?.includes(verb)) {
    for (let i = 2; i < out.length; i++) {
      if (String(out[i]).startsWith('-')) continue;
      if (!/^-?\d+$/.test(String(out[i]))) out[i] = REDACTED;
      break;
    }
  }
  return out.map((x) => redactString(x).value);
}

// ---------- fingerprint ----------

const norm = (s) => String(s ?? '')
  .toLowerCase()
  .replace(/[0-9a-f]{8}-[0-9a-f-]{16,}/g, '#')
  .replace(/\d+/g, '#')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 160);

// Stable id for "the same failure": command + reason + message shape, version-independent
// so a fix released as 0.3.1 still dedupes against the 0.3.0 ticket.
export function fingerprintOf({ command, reason, message } = {}) {
  const seed = [norm(command), norm(reason), norm(message)].join('|');
  return 'wf-' + crypto.createHash('sha256').update(seed).digest('hex').slice(0, 10);
}

// ---------- environment ----------

function hostOf(url) {
  try { return new URL(url).host; } catch { return null; }
}

function npmVersion() {
  try {
    return child_process.execFileSync('npm', ['--version'], {
      encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'],
      shell: process.platform === 'win32', windowsHide: true,
    }).trim() || null;
  } catch { return null; }
}

function installMode() {
  const entry = process.argv[1] || '';
  return /[\\/]node_modules[\\/]/.test(entry) ? 'npm-global' : 'source-checkout';
}

export function collectEnvironment(ctx = {}) {
  const profile = ctx.profile || 'default';
  const creds = (() => { try { return loadCreds().profiles?.[profile] || {}; } catch { return {}; } })();
  const env = {
    cli_version: VERSION,
    install: installMode(),
    node: process.versions.node,
    npm: npmVersion(),
    os: `${process.platform} ${os.release()} (${process.arch})`,
    shell: path.basename(process.env.SHELL || process.env.ComSpec || '') || null,
    locale: process.env.LC_ALL || process.env.LANG || null,
    terminal: !!process.stdin.isTTY,
    profile,
    // booleans only: never the values
    session_token_present: !!creds.token,
    refresh_token_present: !!creds.refreshToken,
    config_dir: configDir(),
    api_url_override: process.env.WETACA_API_URL ? hostOf(process.env.WETACA_API_URL) : null,
  };
  return redact(env).value;
}

function doctorTable(checks = []) {
  if (!Array.isArray(checks) || !checks.length) return null;
  return checks.map((c) => `${c.ok ? 'ok  ' : 'FAIL'}  ${c.check}: ${c.detail ?? ''}`).join('\n');
}

function projectFrames(err) {
  const out = [];
  for (const line of String(err?.stack || '').split('\n')) {
    const m = line.match(/[\\/](src|bin)[\\/]([\w.-]+\.js):(\d+)(?::\d+)?/);
    if (!m) continue;
    out.push(`${m[2]}:${m[3]}`);
    if (out.length >= 8) break;
  }
  return out;
}

// ---------- last error cache ----------

export function lastErrorPath() { return path.join(configDir(), 'last-error.json'); }

function categoryOf(code) {
  return Object.entries(EXIT).find(([, v]) => v === code)?.[0]?.toLowerCase() || 'unexpected';
}

export function commandOf(argv = []) {
  const pos = argv.filter((a) => !String(a).startsWith('-'));
  return pos.slice(0, 2).join(' ').trim();
}

// Called from the CLI entry point on every failure. Must never throw and never
// slow a command down: a single small atomic write.
export function recordLastError(err, argv = process.argv.slice(2), { disabled = false } = {}) {
  try {
    if (disabled || process.env.WETACA_REPORT_CACHE === '0') return;
    const command = commandOf(argv);
    if (!command || command.startsWith('report')) return;
    const code = err?.exitCode ?? EXIT.UNEXPECTED;
    const reason = err?.extra?.reason || 'unexpected';
    // Usage mistakes and declined confirmations are not bugs: they never become
    // an issue, so they must not overwrite the last real failure.
    if (code === EXIT.USAGE || reason === 'usage' || reason === 'confirmation_required' || reason === 'declined') return;
    const rec = {
      at: new Date().toISOString(),
      command,
      argv: scrubArgv(argv),
      cli_version: VERSION,
      node: process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      error: redact({
        code,
        category: categoryOf(code),
        reason: err?.extra?.reason || 'unexpected',
        retryable: !!err?.extra?.retryable,
        message: err?.message || String(err),
        suggested_commands: err?.extra?.suggested_commands || [],
        details: err?.extra?.details,
        stack_frames: projectFrames(err),
      }).value,
    };
    fs.mkdirSync(configDir(), { recursive: true });
    const tmp = lastErrorPath() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, lastErrorPath());
  } catch { /* the report cache must never break the CLI */ }
}

export function readLastError() {
  try { return JSON.parse(fs.readFileSync(lastErrorPath(), 'utf8')); } catch { return null; }
}

// ---------- issue body ----------

function mdTable(rows) {
  const body = rows.filter(([, v]) => v != null && v !== '').map(([k, v]) => `| ${k} | ${String(v).replace(/\|/g, '\\|')} |`);
  return ['| field | value |', '|---|---|', ...body].join('\n');
}

export function buildIssue({ title, failure, notes, expected, env, doctor }) {
  const e = failure?.error || {};
  const command = failure?.command || 'unknown';
  const reason = e.reason || 'unexpected';
  const fp = fingerprintOf({ command, reason, message: e.message });
  const finalTitle = (title || `[report] wetaca ${command} — ${reason} (exit ${e.code ?? 1})`).slice(0, 180);
  const repro = ['wetaca', ...(failure?.argv || [])].join(' ').trim();

  const sections = [];
  sections.push(`<!-- ${MARKER}: ${fp} -->`);
  sections.push('## What happened');
  sections.push([
    `\`wetaca ${command}\` failed with exit code \`${e.code ?? 1}\` (\`${reason}\`)${e.category ? ` — category \`${e.category}\`` : ''}.`,
    notes ? '\n' + notes : '',
  ].join('\n').trim());

  if (expected) {
    sections.push('## Expected');
    sections.push(expected);
  }

  sections.push('## Reproduce');
  sections.push(['```', `$ ${repro}`, '```'].join('\n'));

  sections.push('## Environment');
  sections.push(mdTable(Object.entries(env || {})));

  sections.push('## Error');
  sections.push('```json');
  sections.push(JSON.stringify({
    code: e.code, category: e.category, reason: e.reason, retryable: e.retryable,
    message: e.message, suggested_commands: e.suggested_commands,
    ...(e.details ? { details: e.details } : {}),
  }, null, 2));
  sections.push('```');

  if (e.stack_frames?.length) {
    sections.push('### Project frames');
    sections.push(['```', ...e.stack_frames, '```'].join('\n'));
  }

  const dt = doctorTable(doctor?.checks);
  if (dt) {
    sections.push('## `wetaca doctor`');
    sections.push(['```', dt, '```'].join('\n'));
  }

  const draft = sections.join('\n\n');
  const redactedCount = (draft.match(/«redacted»|«phone»|«street»|«zip|user@example\.com|C:\\Users\\~/g) || []).length;
  sections.push('---');
  sections.push(`Reported by \`wetaca report\` from wetaca-cli \`${VERSION}\`${failure?.cli_version && failure.cli_version !== VERSION ? ` (failed on \`${failure.cli_version}\`)` : ''} · fingerprint \`${fp}\` · ${redactedCount} value(s) redacted.`);
  sections.push('Tokens, cookies, authorization headers, e-mail addresses, phone numbers and delivery addresses are removed automatically before the report is written; the command line is scrubbed too (`--street`, `--city`, `--zipcode`, `--token`, voucher codes …).');

  const body = sections.join('\n\n');
  return { title: finalTitle, body: body.length > MAX_BODY ? body.slice(0, MAX_BODY) + '\n\n… (truncated)' : body, fingerprint: fp, redactions: redactedCount };
}

// ---------- GitHub ----------

function repoFromFlags(flags) {
  const repo = String(flags.repo || process.env.WETACA_REPORT_REPO || REPO_DEFAULT).trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw usageError(`--repo must look like owner/name (got '${repo}').`);
  return repo;
}

async function githubToken() {
  for (const k of ['GITHUB_TOKEN', 'GH_TOKEN', 'WETACA_REPORT_TOKEN']) {
    if (process.env[k]?.trim()) return process.env[k].trim();
  }
  try {
    const out = child_process.execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    }).trim();
    if (out) return out;
  } catch { /* gh missing or not logged in */ }
  return null;
}

async function ghApi(method, url, token, body) {
  // GITHUB_API_URL is what GitHub Actions sets on GHES; WETACA_GITHUB_API lets tests
  // (and enterprise installs) point at another API without touching the code.
  const base = process.env.WETACA_GITHUB_API || process.env.GITHUB_API_URL || 'https://api.github.com';
  const target = url.replace(/^https:\/\/api\.github\.com/, base.replace(/\/+$/, ''));
  let res;
  try {
    res = await fetch(target, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: 'Bearer ' + token,
        'x-github-api-version': '2022-11-28',
        'user-agent': `wetaca-cli/${VERSION}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new CliError(EXIT.NETWORK, `Could not reach api.github.com: ${e.cause?.code || e.message}`,
      { reason: 'network', retryable: true });
  }
  const text = await res.text().catch(() => '');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (res.ok) return json;
  if (res.status === 401 || res.status === 403) {
    throw new CliError(EXIT.AUTH, `GitHub rejected the credentials (HTTP ${res.status})${json?.message ? ': ' + json.message : ''}. ` +
      'Log in with `gh auth login` (scope repo) or export GITHUB_TOKEN.',
      { reason: 'github_auth', suggested_commands: ['gh auth login', 'GITHUB_TOKEN=… wetaca report create --yes'] });
  }
  if (res.status === 404) {
    throw new CliError(EXIT.NOT_FOUND, `GitHub repo not found or the token cannot see it (HTTP 404).`,
      { reason: 'github_not_found', details: json });
  }
  throw new CliError(EXIT.API, `GitHub refused the request (HTTP ${res.status})${json?.message ? ': ' + json.message : ''}`,
    { reason: 'github_http_' + res.status, retryable: res.status >= 500, details: json });
}

async function existingIssue(repo, fp, token) {
  const q = `repo:${repo} is:issue in:body "${MARKER}: ${fp}"`;
  const url = `https://api.github.com/search/issues?q=${encodeURIComponent(q)}&per_page=5`;
  try {
    const j = await ghApi('GET', url, token);
    const hit = (j?.items || []).find((i) => String(i.body || '').includes(`${MARKER}: ${fp}`)) || (j?.items || [])[0];
    if (hit) return { number: hit.number, url: hit.html_url, state: hit.state, title: hit.title };
  } catch { /* search is best effort: never block filing the issue */ }
  return null;
}

async function labelSet(repo, token, wanted = ['bug']) {
  try {
    const j = await ghApi('GET', `https://api.github.com/repos/${repo}/labels?per_page=100`, token);
    const have = new Set((j || []).map((l) => l.name));
    const ok = wanted.filter((l) => have.has(l));
    return ok.length ? ok : [];
  } catch { return []; }
}

function issueUrl(repo, { title, body, labels }) {
  const params = new URLSearchParams({ title, body });
  if (labels?.length) params.set('labels', labels.join(','));
  return `https://github.com/${repo}/issues/new?${params.toString()}`;
}

function openInBrowser(url) {
  try {
    const { execSync } = child_process;
    if (process.platform === 'win32') execSync(`rundll32 url.dll,FileProtocolHandler ${url}`, { stdio: 'ignore', windowsHide: true });
    else if (process.platform === 'darwin') execSync(`open ${JSON.stringify(url)}`, { stdio: 'ignore' });
    else execSync(`xdg-open ${JSON.stringify(url)}`, { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

function reportFile(fp) {
  const dir = path.join(configDir(), 'reports');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `report-${fp}.md`);
}

// ---------- command ----------

function failureFromFlags(flags) {
  if (flags['error-file']) {
    let raw;
    try { raw = fs.readFileSync(String(flags['error-file']), 'utf8'); } catch (e) {
      throw usageError('Could not read --error-file: ' + e.message);
    }
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw usageError('--error-file must contain the JSON error wrapper (--error-format json).'); }
    const err = parsed?.error || parsed;
    return {
      command: flags.command ? String(flags.command) : 'unknown',
      argv: Array.isArray(parsed?.argv) ? parsed.argv : (flags.command ? String(flags.command).split(/\s+/) : []),
      cli_version: VERSION,
      error: {
        code: err?.code ?? EXIT.UNEXPECTED, category: err?.category, reason: err?.reason,
        retryable: err?.retryable, message: err?.message, suggested_commands: err?.suggested_commands,
        details: err?.details, stack_frames: [],
      },
    };
  }
  return readLastError();
}

export async function reportCmd(verb, args, flags, ctx, { doctor, confirm } = {}) {
  if (verb === 'last') {
    const rec = readLastError();
    if (!rec) return { ok: true, hasError: false, note: 'No stored failure yet. The cache fills on the next failing command.' };
    return { ok: true, hasError: true, path: lastErrorPath(), ...rec };
  }
  if (![undefined, 'show', 'create'].includes(verb)) {
    throw usageError(`Report verbs: show | last | create (got '${verb}').`, { suggested_commands: ['wetaca report show'] });
  }

  const failure = failureFromFlags(flags);
  if (!failure && !flags.title && !flags.notes) {
    throw usageError('Nothing to report: no stored failure. Run the failing command first, or pass --error-file FILE / --title T --notes "…".');
  }
  const repo = repoFromFlags(flags);
  const env = collectEnvironment(ctx);
  const doctorData = flags.doctor && typeof doctor === 'function' ? await doctor([], flags, ctx) : null;

  const issue = buildIssue({
    title: flags.title ? String(flags.title) : undefined,
    failure,
    notes: flags.notes ? String(flags.notes) : undefined,
    expected: flags.expected ? String(flags.expected) : undefined,
    env,
    doctor: doctorData,
  });
  const file = reportFile(issue.fingerprint);
  fs.writeFileSync(file, `# ${issue.title}\n\n${issue.body}\n`, { mode: 0o600 });

  const base = {
    ok: true,
    fingerprint: issue.fingerprint,
    title: issue.title,
    body: issue.body,
    redactions: issue.redactions,
    report_path: file,
    repo,
  };

  if (verb !== 'create') {
    const urlBody = issue.body.length > 6000
      ? issue.body.slice(0, 6000) + `\n\n… (body truncated in this URL — full report at ${file})`
      : issue.body;
    const url = issueUrl(repo, { title: issue.title, body: urlBody, labels: ['bug'] });
    if (flags.open) openInBrowser(url);
    return {
      ...base,
      mode: 'manual',
      issue_url: url,
      opened: !!flags.open,
      next: [
        'wetaca report create --yes   (needs gh auth login or GITHUB_TOKEN)',
        'wetaca report show --open   (pre-filled form in the browser, no credentials)',
      ],
    };
  }

  const payload = { title: issue.title, body: issue.body, labels: ['bug'] };
  if (ctx.dryRun) return { ...base, dryRun: true, wouldSend: { repo, ...payload } };

  const token = await githubToken();
  if (!token) {
    throw new CliError(EXIT.AUTH,
      'No GitHub credential found: set GITHUB_TOKEN (or GH_TOKEN), or run `gh auth login` once (scope repo). ' +
      'Without a credential, use `wetaca report show --open` to file it by hand.',
      { reason: 'github_auth_required', suggested_commands: ['gh auth login', 'wetaca report show --open'] });
  }

  const dup = flags.force ? null : await existingIssue(repo, issue.fingerprint, token);
  if (dup) {
    if (flags.open) openInBrowser(dup.url);
    return { ...base, mode: 'existing', issue: dup, note: `An issue with fingerprint ${issue.fingerprint} is already open; pass --force to file another.` };
  }

  // Confirmation shows exactly what would become public.
  const preview = issue.body.length > 2000 ? issue.body.slice(0, 2000) + '\n…' : issue.body;
  await confirmOrThrow(confirm, flags, `Open this issue on github.com/${repo}?\n\n${issue.title}\n\n${preview}\n\n(full report: ${file})`);

  const labels = await labelSet(repo, token, payload.labels);
  const created = await ghApi('POST', `https://api.github.com/repos/${repo}/issues`, token,
    { title: payload.title, body: payload.body, ...(labels.length ? { labels } : {}) });
  const out = { ...base, mode: 'created', issue: { number: created.number, url: created.html_url, state: created.state, labels: (created.labels || []).map((l) => l.name) } };
  if (flags.open) { openInBrowser(created.html_url); out.opened = true; }
  return out;
}

// `confirm` lives in commands.js; the dispatcher injects it so this module stays
// usable on its own (no import cycle, no TTY assumptions in tests).
async function confirmOrThrow(confirm, flags, summary) {
  if (typeof confirm !== 'function') {
    if (flags.yes) return;
    throw usageError('Real-effect operation; confirmation required. Repeat with --yes.');
  }
  return confirm(flags, summary);
}
