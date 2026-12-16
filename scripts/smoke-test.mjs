#!/usr/bin/env node
/**
 * Reproducible P0 security, backup/restore, special-char password, and GCP deploy script test suite.
 * Run after building: npm run build:server && node scripts/smoke-test.mjs
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const assert = (cond, msg) => {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
  console.log(`✅ ${msg}`);
};

async function startServer(port, dataDir, extraEnv = {}) {
  const child = spawn('node', ['dist/server/index.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      WHATSCHEDULE_DATA_DIR: dataDir,
      SINGLE_OWNER_MODE: 'true',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) return { child, base };
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  child.kill('SIGKILL');
  throw new Error('Server failed to start');
}

async function stopServer(child) {
  return await new Promise((resolve) => {
    child.on('exit', (code) => resolve(code));
    child.kill('SIGTERM');
  });
}

// 1. Anti-hijack lock & paused legacy bundle download
const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-smoke-1-'));
try {
  const { child, base } = await startServer(3471, dir1, {
    OWNER_PASSWORD: '',
    SETUP_CODE: '',
    RESET_OWNER_PASSWORD: '',
  });
  const bRes = await fetch(`${base}/install/whatschedule-bundle.tar.gz`);
  assert(bRes.status === 404, 'Legacy bundle download route returns 404');

  const cfg = await fetch(`${base}/api/auth/config`).then((r) => r.json());
  assert(
    cfg.setupRequired === true && cfg.registrationOpen === false,
    'Anti-hijack: setupRequired=true & registrationOpen=false when unconfigured'
  );

  const reg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'hijacker', password: 'password123' }),
  });
  assert(reg.status === 403, 'Anti-hijack: unconfigured instance rejects public registration (403)');

  const exitCode = await stopServer(child);
  assert(exitCode === 0, 'SIGTERM exits cleanly with code 0');
} finally {
  fs.rmSync(dir1, { recursive: true, force: true });
}

// 2. Special-char OWNER_PASSWORD, secret masking, shortcut header, change-password, reset-password, backup export & symlink/corrupt DB rejection
const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-smoke-2-'));
const SPECIAL_PWD = `p$ss"w'rd\\# 123`;
try {
  let srv = await startServer(3472, dir2, {
    OWNER_USERNAME: 'owner',
    OWNER_PASSWORD: SPECIAL_PWD,
    RESET_OWNER_PASSWORD: '',
  });

  const login1 = await fetch(`${srv.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: SPECIAL_PWD }),
  });
  const cookie1 = login1.headers.get('set-cookie')?.split(';')[0] || '';
  assert(login1.status === 200 && cookie1.includes('='), 'Special-char OWNER_PASSWORD login succeeds');

  const saved = await fetch(`${srv.base}/api/settings`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ openaiApiKey: 'sk-or-v1-test9988' }),
  }).then((r) => r.json());
  assert(saved.settings.openaiApiKey === '****9988', 'Settings API masks OpenRouter API key');

  const token = saved.settings.shortcutToken;
  const qRes = await fetch(`${srv.base}/api/shortcut?token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert(qRes.status === 401, '/api/shortcut rejects ?token= query param');

  const hRes = await fetch(`${srv.base}/api/shortcut`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shortcut-Token': token },
    body: JSON.stringify({}),
  });
  assert(hRes.status === 400, '/api/shortcut accepts X-Shortcut-Token header');

  // Pairing code auth & E.164 phone validation
  const pairUnauth = await fetch(`${srv.base}/api/whatsapp/pairing-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: '85291234567' }),
  });
  assert(pairUnauth.status === 401, '/api/whatsapp/pairing-code requires owner session auth');

  const pairLocalZero = await fetch(`${srv.base}/api/whatsapp/pairing-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ phoneNumber: '0912345678' }),
  });
  assert(pairLocalZero.status === 400, '/api/whatsapp/pairing-code rejects local number starting with 0');

  const pairShort = await fetch(`${srv.base}/api/whatsapp/pairing-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ phoneNumber: '12345' }),
  });
  assert(pairShort.status === 400, '/api/whatsapp/pairing-code rejects short invalid phone number');

  // Change password + session invalidation
  const chg = await fetch(`${srv.base}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ currentPassword: SPECIAL_PWD, newPassword: 'changedpassword2' }),
  });
  const cookie2 = chg.headers.get('set-cookie')?.split(';')[0] || '';
  assert(chg.status === 200 && cookie2 !== cookie1, 'change-password rotates session');
  const oldMe = await fetch(`${srv.base}/api/auth/me`, { headers: { Cookie: cookie1 } });
  assert(oldMe.status === 401, 'Old session invalidated after change-password');

  // WAL-safe backup export
  const exp = await fetch(`${srv.base}/api/backup/export`, { headers: { Cookie: cookie2 } });
  const expBuf = Buffer.from(await exp.arrayBuffer());
  assert(exp.status === 200 && expBuf.length > 100, 'WAL-safe backup export returns .tar.gz');

  // Reject symlink inside wa-auth/ (Anti-Symlink Zip Slip)
  const symDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-sym-'));
  try {
    fs.mkdirSync(path.join(symDir, 'wa-auth'), { recursive: true });
    fs.symlinkSync('/etc/passwd', path.join(symDir, 'wa-auth', 'escape'));
    const symTar = path.join(symDir, 'sym.tar.gz');
    execFileSync('tar', ['-czf', symTar, '-C', symDir, 'wa-auth']);
    const symRes = await fetch(`${srv.base}/api/backup/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/gzip', Cookie: cookie2 },
      body: fs.readFileSync(symTar),
    });
    assert(symRes.status === 400, 'Backup import rejects symlink inside wa-auth/ (400)');
  } finally {
    fs.rmSync(symDir, { recursive: true, force: true });
  }

  // Reject corrupted SQLite DB
  const badDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-baddb-'));
  try {
    fs.writeFileSync(path.join(badDbDir, 'whatschedule.db'), 'not a sqlite db');
    const badTar = path.join(badDbDir, 'bad.tar.gz');
    execFileSync('tar', ['-czf', badTar, '-C', badDbDir, 'whatschedule.db']);
    const badRes = await fetch(`${srv.base}/api/backup/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/gzip', Cookie: cookie2 },
      body: fs.readFileSync(badTar),
    });
    assert(badRes.status === 400, 'Backup import rejects corrupted whatschedule.db (400)');
  } finally {
    fs.rmSync(badDbDir, { recursive: true, force: true });
  }

  await stopServer(srv.child);

  // RESET_OWNER_PASSWORD + idempotency
  srv = await startServer(3472, dir2, {
    OWNER_USERNAME: 'owner',
    RESET_OWNER_PASSWORD: 'resetpassword3',
  });
  const afterResetOld = await fetch(`${srv.base}/api/auth/me`, { headers: { Cookie: cookie2 } });
  assert(afterResetOld.status === 401, 'RESET_OWNER_PASSWORD invalidates prior sessions');
  const loginReset = await fetch(`${srv.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'resetpassword3' }),
  });
  const cookie3 = loginReset.headers.get('set-cookie')?.split(';')[0] || '';
  assert(loginReset.status === 200, 'Login with RESET_OWNER_PASSWORD succeeds');

  const chg2 = await fetch(`${srv.base}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie3 },
    body: JSON.stringify({ currentPassword: 'resetpassword3', newPassword: 'finalpassword4' }),
  });
  assert(chg2.status === 200, 'Change password after reset succeeds');
  await stopServer(srv.child);

  srv = await startServer(3472, dir2, {
    OWNER_USERNAME: 'owner',
    RESET_OWNER_PASSWORD: 'resetpassword3',
  });
  const loginFinal = await fetch(`${srv.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'finalpassword4' }),
  });
  assert(loginFinal.status === 200, 'Same RESET_OWNER_PASSWORD does not overwrite password on redeploy');
  await stopServer(srv.child);
} finally {
  fs.rmSync(dir2, { recursive: true, force: true });
}

// 3. Test scripts/gcp-docker-deploy.sh with mocked gcloud (special-char password + idempotent rerun + zero metadata leak)
execFileSync('bash', ['-n', 'scripts/gcp-docker-deploy.sh']);
console.log('✅ scripts/gcp-docker-deploy.sh passes bash -n syntax check');

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-gcloud-mock-'));
try {
  const stateFile = path.join(mockDir, 'vm_created');
  const envOut = path.join(mockDir, 'captured.env');
  const metaOut = path.join(mockDir, 'captured.startup');
  const fakeGcloud = path.join(mockDir, 'gcloud');

  fs.writeFileSync(
    fakeGcloud,
    `#!/usr/bin/env bash
set -euo pipefail
CMD="$1 $2 $3"
case "$CMD" in
  "compute firewall-rules describe") exit 0 ;;
  "compute instances describe")
    if [ -f "${stateFile}" ]; then
      echo "203.0.113.10"
      exit 0
    fi
    exit 1
    ;;
  "compute instances create")
    for arg in "$@"; do
      case "$arg" in
        --metadata-from-file=startup-script=*)
          cp "\${arg#--metadata-from-file=startup-script=}" "${metaOut}"
          ;;
      esac
    done
    touch "${stateFile}"
    exit 0
    ;;
  "compute ssh"*)
    for arg in "$@"; do
      if [[ "$arg" == *"test -s /opt/whatschedule/.env"* ]]; then
        [ -s "${envOut}" ] && exit 0 || exit 1
      fi
      if [[ "$arg" == *"tee /opt/whatschedule/.env.tmp"* ]]; then
        cat > "${envOut}"
      fi
    done
    exit 0
    ;;
esac
exit 0
`,
    { mode: 0o755 }
  );

  // First run: creates VM, writes literal special-char password to .env, keeps startup-script password-free
  execFileSync('bash', ['scripts/gcp-docker-deploy.sh'], {
    env: {
      ...process.env,
      PATH: `${mockDir}:${process.env.PATH}`,
      OWNER_PASSWORD: SPECIAL_PWD,
      WTS_SSH_TIMEOUT_SEC: '10',
    },
    stdio: 'pipe',
  });

  const startupContent = fs.readFileSync(metaOut, 'utf8');
  assert(!startupContent.includes(SPECIAL_PWD), 'GCP startup-script metadata contains ZERO password plaintext');
  const envContent = fs.readFileSync(envOut, 'utf8');
  assert(
    envContent.includes(`OWNER_PASSWORD=${SPECIAL_PWD}\n`),
    'GCP .env receives exact literal special-char OWNER_PASSWORD without quotes/expansion'
  );

  // Second run (idempotent rerun when VM already exists AND .env exists): must succeed without error
  execFileSync('bash', ['scripts/gcp-docker-deploy.sh'], {
    env: {
      ...process.env,
      PATH: `${mockDir}:${process.env.PATH}`,
      WTS_SSH_TIMEOUT_SEC: '10',
    },
    stdio: 'pipe',
  });
  console.log('✅ scripts/gcp-docker-deploy.sh is idempotent on existing VM');

  // Third run: simulate first-run timeout recovery (VM exists, but .env missing!) -> rerun creates .env & succeeds
  fs.rmSync(envOut, { force: true });
  execFileSync('bash', ['scripts/gcp-docker-deploy.sh'], {
    env: {
      ...process.env,
      PATH: `${mockDir}:${process.env.PATH}`,
      OWNER_PASSWORD: SPECIAL_PWD,
      WTS_SSH_TIMEOUT_SEC: '10',
    },
    stdio: 'pipe',
  });
  const recoveredEnv = fs.readFileSync(envOut, 'utf8');
  assert(
    recoveredEnv.includes(`OWNER_PASSWORD=${SPECIAL_PWD}\n`),
    'GCP rerun recovers missing .env after prior timeout'
  );
} finally {
  fs.rmSync(mockDir, { recursive: true, force: true });
}

console.log('\n🎉 ALL REPRODUCIBLE SMOKE TESTS PASSED!');
