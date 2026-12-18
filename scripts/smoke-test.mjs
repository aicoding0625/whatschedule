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

  for (const legacyScript of ['gcp-deploy.sh', 'oci-deploy.sh', 'vm-setup.sh']) {
    const sRes = await fetch(`${base}/install/${legacyScript}`);
    assert(sRes.status === 404, `Removed legacy installer /install/${legacyScript} returns 404`);
  }

  const cfg = await fetch(`${base}/api/auth/config`).then((r) => r.json());
  assert(
    cfg.firstTimeSetup === true && cfg.registrationOpen === true && cfg.defaultUsername === 'ws',
    'Zero-env first-time setup: firstTimeSetup=true, registrationOpen=true, defaultUsername=ws'
  );

  const weakReg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ws', password: 'password123' }),
  });
  assert(weakReg.status === 400, 'Password policy rejects weak password missing uppercase/symbol (400)');

  const firstReg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'ws', password: 'Password123!' }),
  });
  assert(firstReg.status === 201, 'Zero-env first-time setup allows creating initial owner (201)');

  const secondReg = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'hijacker', password: 'password123' }),
  });
  assert(secondReg.status === 403, 'Single-owner lock: subsequent public registration rejected (403)');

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

  const sRes = await fetch(`${srv.base}/api/shortcut`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert(sRes.status === 404, 'Removed /api/shortcut endpoint returns 404');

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

  // Web Push (PWA) API auth, VAPID key generation, subscribe & unsubscribe
  const pushUnauth = await fetch(`${srv.base}/api/push/status`);
  assert(pushUnauth.status === 401, '/api/push/status requires owner session auth');

  const updUnauth = await fetch(`${srv.base}/api/system/self-update`, { method: 'POST' });
  assert(updUnauth.status === 401, '/api/system/self-update requires owner session auth');

  const diagUnauth = await fetch(`${srv.base}/api/whatsapp/diagnostics`);
  assert(diagUnauth.status === 401, '/api/whatsapp/diagnostics requires owner session auth');

  // Forgot password via WhatsApp OTP validation
  const otpReqOffline = await fetch(`${srv.base}/api/auth/forgot-password/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner' }),
  });
  assert(otpReqOffline.status === 400, 'Forgot-password OTP request returns 400 when WhatsApp disconnected');

  const otpResetWeak = await fetch(`${srv.base}/api/auth/forgot-password/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', otp: '123456', newPassword: 'weakpassword' }),
  });
  const otpResetWeakBody = await otpResetWeak.json();
  assert(
    otpResetWeak.status === 400 && String(otpResetWeakBody.error || '').includes('大寫英文'),
    'Forgot-password OTP reset validates strong password BEFORE checking/consuming OTP (400)'
  );

  const otpResetBad = await fetch(`${srv.base}/api/auth/forgot-password/reset`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', otp: '123456', newPassword: 'StrongPassword99!' }),
  });
  assert(otpResetBad.status === 400, 'Forgot-password OTP reset rejects invalid/missing OTP (400)');

  const pushSt1 = await fetch(`${srv.base}/api/push/status`, {
    headers: { Cookie: cookie1 },
  }).then((r) => r.json());
  assert(
    typeof pushSt1.publicKey === 'string' && pushSt1.publicKey.length > 40 && pushSt1.subscriptionCount === 0,
    '/api/push/status returns persistent VAPID publicKey and 0 initial subscriptions'
  );

  const pushBadSub = await fetch(`${srv.base}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ endpoint: 'http://insecure.example/push', keys: { p256dh: 'a', auth: 'b' } }),
  });
  assert(pushBadSub.status === 400, '/api/push/subscribe rejects non-HTTPS endpoint (400)');

  const pushGoodSub = await fetch(`${srv.base}/api/push/subscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({
      endpoint: 'https://web.push.apple.com/fake-sub-1',
      keys: { p256dh: 'fake-p256dh-key', auth: 'fake-auth-key' },
    }),
  }).then((r) => r.json());
  assert(pushGoodSub.ok === true && pushGoodSub.subscriptionCount === 1, '/api/push/subscribe saves HTTPS subscription');

  const pushUnsub = await fetch(`${srv.base}/api/push/unsubscribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ endpoint: 'https://web.push.apple.com/fake-sub-1' }),
  }).then((r) => r.json());
  assert(pushUnsub.ok === true && pushUnsub.subscriptionCount === 0, '/api/push/unsubscribe removes subscription');

  // Change password + session invalidation
  const chg = await fetch(`${srv.base}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1 },
    body: JSON.stringify({ currentPassword: SPECIAL_PWD, newPassword: 'ChangedPass2!' }),
  });
  const cookie2 = chg.headers.get('set-cookie')?.split(';')[0] || '';
  assert(chg.status === 200 && cookie2 !== cookie1, 'change-password rotates session');
  const oldMe = await fetch(`${srv.base}/api/auth/me`, { headers: { Cookie: cookie1 } });
  assert(oldMe.status === 401, 'Old session invalidated after change-password');

  // WAL-safe backup export -> mutate data -> restore & verify recovery
  const evCreate = await fetch(`${srv.base}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
    body: JSON.stringify({
      title: 'Backup Target Event',
      startTime: '2026-12-20T10:00:00+08:00',
      endTime: '2026-12-20T11:00:00+08:00',
    }),
  }).then((r) => r.json());
  assert(Boolean(evCreate.event?.id), 'Create event before backup export succeeds');

  const todoCreate = await fetch(`${srv.base}/api/todos`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
    body: JSON.stringify({ title: 'Backup Target Todo', priority: 'high', dueDate: '2026-12-25' }),
  }).then((r) => r.json());
  assert(
    Boolean(todoCreate.todo?.id) && todoCreate.todo?.dueDate === '2026-12-25',
    'Create todo with dueDate before backup export succeeds'
  );

  const exp = await fetch(`${srv.base}/api/backup/export`, { headers: { Cookie: cookie2 } });
  const expBuf = Buffer.from(await exp.arrayBuffer());
  assert(exp.status === 200 && expBuf.length > 100, 'WAL-safe backup export returns .tar.gz');

  // Mutate data after export (delete original event + add extra event)
  const delBeforeRestore = await fetch(`${srv.base}/api/events/${evCreate.event.id}`, {
    method: 'DELETE',
    headers: { Cookie: cookie2 },
  });
  assert(delBeforeRestore.status === 200, 'Delete event after export succeeds');
  await fetch(`${srv.base}/api/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
    body: JSON.stringify({
      title: 'Post-Export Polluted Event',
      startTime: '2026-12-21T10:00:00+08:00',
      endTime: '2026-12-21T11:00:00+08:00',
    }),
  });

  // Restore exported backup (server clears sessions and exits with code 1 to trigger restart)
  const exitAfterImport = new Promise((resolve) => srv.child.once('exit', (code) => resolve(code)));
  const impRes = await fetch(`${srv.base}/api/backup/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/gzip', Cookie: cookie2 },
    body: expBuf,
  });
  assert(impRes.status === 200, 'Backup import accepts valid exported .tar.gz (200)');
  const impExitCode = await exitAfterImport;
  assert(impExitCode === 1, 'Server exits cleanly with code 1 after successful backup import');

  // Restart server and verify original data restored & polluted data gone
  srv = await startServer(3472, dir2, {
    OWNER_USERNAME: 'owner',
    OWNER_PASSWORD: SPECIAL_PWD,
    RESET_OWNER_PASSWORD: '',
  });
  const loginAfterRestore = await fetch(`${srv.base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'owner', password: 'ChangedPass2!' }),
  });
  const cookieRestored = loginAfterRestore.headers.get('set-cookie')?.split(';')[0] || '';
  assert(loginAfterRestore.status === 200, 'Login succeeds after backup restore');

  const eventsAfterRestore = await fetch(
    `${srv.base}/api/events?start=2026-12-01T00:00:00Z&end=2026-12-31T23:59:59Z`,
    { headers: { Cookie: cookieRestored } }
  ).then((r) => r.json());
  const eventTitles = (eventsAfterRestore.events || []).map((e) => e.title);
  assert(
    eventTitles.includes('Backup Target Event') && !eventTitles.includes('Post-Export Polluted Event'),
    'Backup restore recovers pre-export event and removes post-export mutation'
  );

  const todosAfterRestore = await fetch(`${srv.base}/api/todos`, {
    headers: { Cookie: cookieRestored },
  }).then((r) => r.json());
  assert(
    (todosAfterRestore.todos || []).some(
      (t) => t.title === 'Backup Target Todo' && t.dueDate === '2026-12-25'
    ),
    'Backup restore recovers pre-export todo with dueDate'
  );

  // Test legacy wtscheduler.db compatibility via scripts/backup-data.mjs + direct wtscheduler.db archive import
  const legacyWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-legacy-mig-'));
  try {
    const legacySrcDir = path.join(legacyWorkDir, 'legacy-data');
    fs.mkdirSync(legacySrcDir, { recursive: true });
    execFileSync('tar', ['-xzf', '-', '-C', legacySrcDir], { input: expBuf });
    fs.renameSync(path.join(legacySrcDir, 'whatschedule.db'), path.join(legacySrcDir, 'wtscheduler.db'));

    const cliOutTar = path.join(legacyWorkDir, 'cli-legacy-backup.tar.gz');
    execFileSync('node', ['scripts/backup-data.mjs', legacySrcDir, cliOutTar], { stdio: 'pipe' });
    const stat = fs.statSync(cliOutTar);
    assert(
      (stat.mode & 0o777) === 0o600,
      'scripts/backup-data.mjs reads legacy wtscheduler.db and writes 0600 .tar.gz'
    );

    // Also verify direct import of an archive containing legacy wtscheduler.db filename
    const rawLegacyTar = path.join(legacyWorkDir, 'raw-legacy.tar.gz');
    execFileSync('tar', ['-czf', rawLegacyTar, '-C', legacySrcDir, 'wtscheduler.db']);
    const exitLegacyImport = new Promise((resolve) => srv.child.once('exit', (code) => resolve(code)));
    const legImpRes = await fetch(`${srv.base}/api/backup/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/gzip', Cookie: cookieRestored },
      body: fs.readFileSync(rawLegacyTar),
    });
    assert(legImpRes.status === 200, 'Backup import accepts legacy wtscheduler.db archive (200)');
    await exitLegacyImport;

    srv = await startServer(3472, dir2, {
      OWNER_USERNAME: 'owner',
      OWNER_PASSWORD: SPECIAL_PWD,
      RESET_OWNER_PASSWORD: '',
    });
    const loginAfterLegacy = await fetch(`${srv.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'owner', password: 'ChangedPass2!' }),
    });
    const cookieLegacy = loginAfterLegacy.headers.get('set-cookie')?.split(';')[0] || '';
    const eventsAfterLegacy = await fetch(
      `${srv.base}/api/events?start=2026-12-01T00:00:00Z&end=2026-12-31T23:59:59Z`,
      { headers: { Cookie: cookieLegacy } }
    ).then((r) => r.json());
    assert(
      (eventsAfterLegacy.events || []).some((e) => e.title === 'Backup Target Event'),
      'Legacy wtscheduler.db restore recovers events into whatschedule.db'
    );
    // Keep cookie2 pointing to active valid session for subsequent rejection tests
    var activeCookie = cookieLegacy;
  } finally {
    fs.rmSync(legacyWorkDir, { recursive: true, force: true });
  }

  // Reject symlink inside wa-auth/ (Anti-Symlink Zip Slip)
  const symDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-sym-'));
  try {
    fs.mkdirSync(path.join(symDir, 'wa-auth'), { recursive: true });
    fs.symlinkSync('/etc/passwd', path.join(symDir, 'wa-auth', 'escape'));
    const symTar = path.join(symDir, 'sym.tar.gz');
    execFileSync('tar', ['-czf', symTar, '-C', symDir, 'wa-auth']);
    const symRes = await fetch(`${srv.base}/api/backup/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/gzip', Cookie: activeCookie },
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
      headers: { 'Content-Type': 'application/gzip', Cookie: activeCookie },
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
  const afterResetOld = await fetch(`${srv.base}/api/auth/me`, { headers: { Cookie: activeCookie } });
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
    body: JSON.stringify({ currentPassword: 'resetpassword3', newPassword: 'FinalPass4!' }),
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
    body: JSON.stringify({ username: 'owner', password: 'FinalPass4!' }),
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
  "config get-value project") echo "mock-project-123"; exit 0 ;;
  "services enable compute.googleapis.com") exit 0 ;;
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
      if [[ "$arg" == *"whatschedule-init.status"* ]]; then
        if [ -f "${mockDir}/force_fail" ]; then
          echo "FAILED:line_22"
          exit 0
        fi
        echo "READY"
        exit 0
      fi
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

  // Fourth run: simulate startup-script FAILED marker -> must fail fast with clear error instead of waiting for timeout
  fs.writeFileSync(path.join(mockDir, 'force_fail'), '1');
  let failFastErr = '';
  try {
    execFileSync('bash', ['scripts/gcp-docker-deploy.sh'], {
      env: {
        ...process.env,
        PATH: `${mockDir}:${process.env.PATH}`,
        WTS_SSH_TIMEOUT_SEC: '30',
      },
      stdio: 'pipe',
    });
  } catch (err) {
    failFastErr = String(err.stdout || '') + String(err.stderr || '');
  }
  assert(
    failFastErr.includes('FAILED:line_22'),
    'GCP script fails fast and reports startup-script FAILED marker immediately'
  );
} finally {
  fs.rmSync(mockDir, { recursive: true, force: true });
}

// 4. Unit tests: Pending destructive action confirmation (confirm / cancel / other-message invalidation)
//    & Fake-socket WhatsApp pairing code lifecycle (QR rotation preserves code, close invalidates code)
const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wts-unit-'));
try {
  execFileSync(
    'node',
    [
      '--input-type=module',
      '-e',
      `
import { EventEmitter } from 'node:events';
import {
  createEvent,
  createUser,
  deleteEvent,
  getEventById,
  getPendingActions,
  listEvents,
  pushUndoBatch,
  savePendingActions,
  closeDatabase,
} from './dist/server/db.js';
import { processAssistantMessage, stripUndoHint } from './dist/server/ai.js';
import { WhatsAppPool, WhatsAppSession, normalizePairingPhone } from './dist/server/whatsapp.js';

const assert = (cond, msg) => {
  if (!cond) throw new Error('UNIT ASSERTION FAILED: ' + msg);
  console.log('✅ ' + msg);
};

// --- Pending confirmation tests ---
const user = createUser('pendingtester', 'Password123!', 'Tester');
const evConfirm = createEvent(user.id, {
  title: 'Event To Confirm Delete',
  startTime: '2026-12-22T09:00:00+08:00',
  endTime: '2026-12-22T10:00:00+08:00',
});
const evCancel = createEvent(user.id, {
  title: 'Event To Cancel Delete',
  startTime: '2026-12-22T11:00:00+08:00',
  endTime: '2026-12-22T12:00:00+08:00',
});
const evInvalidate = createEvent(user.id, {
  title: 'Event To Keep On Other Message',
  startTime: '2026-12-22T13:00:00+08:00',
  endTime: '2026-12-22T14:00:00+08:00',
});

// Case 1: "確認" executes pending deletion programmatically without AI
savePendingActions(
  user.id,
  JSON.stringify([{ type: 'delete_event', eventId: evConfirm.id }]),
  '刪除行程',
  5 * 60 * 1000
);
const rConfirm = await processAssistantMessage(user.id, '確認', 'whatsapp');
assert(
  rConfirm.mutated === true && !getEventById(user.id, evConfirm.id) && !getPendingActions(user.id),
  'Pending action: "確認" executes destructive action and clears pending'
);

// Case 2: "取消" cancels pending deletion and preserves event
savePendingActions(
  user.id,
  JSON.stringify([{ type: 'delete_event', eventId: evCancel.id }]),
  '刪除行程',
  5 * 60 * 1000
);
const rCancel = await processAssistantMessage(user.id, '取消', 'whatsapp');
assert(
  rCancel.mutated === false && Boolean(getEventById(user.id, evCancel.id)) && !getPendingActions(user.id),
  'Pending action: "取消" preserves event and clears pending'
);

// Case 3: Any other message invalidates pending; subsequent "確認" does NOT delete
savePendingActions(
  user.id,
  JSON.stringify([{ type: 'delete_event', eventId: evInvalidate.id }]),
  '刪除行程',
  5 * 60 * 1000
);
await processAssistantMessage(user.id, '隨便聊一句話', 'whatsapp');
assert(
  Boolean(getEventById(user.id, evInvalidate.id)) && !getPendingActions(user.id),
  'Pending action: unrelated message immediately invalidates pending'
);
const rAfterInvalid = await processAssistantMessage(user.id, '確認', 'whatsapp');
assert(
  rAfterInvalid.mutated === false && Boolean(getEventById(user.id, evInvalidate.id)),
  'Pending action: later "確認" after invalidation does not execute old deletion'
);

// --- Undo snapshot & "回退" restore test ---
const evUndo = createEvent(user.id, {
  title: 'Event For Undo Restore',
  startTime: '2026-12-23T15:00:00+08:00',
  endTime: '2026-12-23T16:00:00+08:00',
});
pushUndoBatch(user.id, JSON.stringify([{ kind: 'event', op: 'delete', before: evUndo }]));
deleteEvent(user.id, evUndo.id);
assert(!getEventById(user.id, evUndo.id), 'Undo test: event deleted before rollback');
const rUndo = await processAssistantMessage(user.id, '回退', 'whatsapp');
const restoredEv = getEventById(user.id, evUndo.id);
assert(
  rUndo.mutated === true && Boolean(restoredEv) && restoredEv.title === 'Event For Undo Restore',
  'Undo test: replying "回退" restores deleted event from saved snapshot'
);

// Newly created events/todos can be undone too, including ones executed through "確認"
savePendingActions(
  user.id,
  JSON.stringify([
    { type: 'create_event', title: 'Undo Created Event', startTime: '2026-12-24T09:00:00+08:00', endTime: '2026-12-24T10:00:00+08:00' },
    { type: 'create_todo', title: 'Undo Created Todo' },
  ]),
  '新增行程與待辦',
  5 * 60 * 1000
);
const rCreate = await processAssistantMessage(user.id, '確認', 'whatsapp');
const createdEv = listEvents(user.id, '2026-12-24T00:00:00+08:00', '2026-12-24T23:59:59+08:00').find((e) => e.title === 'Undo Created Event');
assert(rCreate.mutated === true && Boolean(createdEv), 'Undo create: confirmed creation exists');
assert(rCreate.reply.includes('回退'), 'Undo create: reply offers 回退 after a creation');
const rUndoCreate = await processAssistantMessage(user.id, '回退', 'whatsapp');
assert(
  rUndoCreate.mutated === true &&
    !getEventById(user.id, createdEv.id) &&
    rUndoCreate.reply.includes('已撤銷新增的行程') &&
    rUndoCreate.reply.includes('已撤銷新增的待辦'),
  'Undo create: replying "回退" removes the created event and todo'
);
// The deletion executed earlier through "確認" is on the undo stack as well
const rUndoConfirmed = await processAssistantMessage(user.id, '回退', 'whatsapp');
assert(
  rUndoConfirmed.mutated === true && getEventById(user.id, evConfirm.id)?.title === 'Event To Confirm Delete',
  'Undo confirmed: "回退" restores an event deleted through "確認"'
);

assert(
  stripUndoHint('已幫你取消 Driving Range 行程！\\n(如需還原剛剛的修改 / 刪除，直接回覆「回退」即可)') === '已幫你取消 Driving Range 行程！' &&
    stripUndoHint('完成\\n（如需還原剛剛的修改／刪除，直接回覆「回退」即可）') === '完成' &&
    stripUndoHint('已回退上一筆異動：\\n- Gym (12/18)') === '已回退上一筆異動：\\n- Gym (12/18)',
  'Undo hint: echoed copies are stripped, other text is untouched'
);

// --- Fake-socket WhatsApp pairing code lifecycle tests ---
const pool = new WhatsAppPool();
let fakeEv = null;
const fakeSocketFactory = () => {
  fakeEv = new EventEmitter();
  const sock = {
    ev: fakeEv,
    requestPairingCode: async () => '12345678',
    end: () => {},
  };
  setTimeout(() => {
    fakeEv.emit('connection.update', { qr: 'fake-qr-initial-1' });
  }, 20);
  return sock;
};

const session = new WhatsAppSession(user.id, pool, {
  socketFactory: fakeSocketFactory,
  skipVersionFetch: true,
});
const st1 = await session.requestPairingCode('85291234567');
assert(
  st1.state === 'qr' && st1.pairingCode === '1234-5678' && Boolean(st1.qrDataUrl),
  'Fake-socket pairing: generates formatted 8-digit pairingCode on QR readiness'
);
const qr1 = st1.qrDataUrl;

assert(
  st1.pairingPhone === '85291234567' && st1.pairingExpiresAt > Date.now(),
  'Fake-socket pairing: status carries the number and expiry of the code'
);
const rejectsPhone = (p) => {
  try {
    normalizePairingPhone(p);
    return false;
  } catch {
    return true;
  }
};
assert(
  ['64113232', '912345678', '7123456789', '4407123456789', '8526411323'].every(rejectsPhone),
  'Pairing phone: rejects missing country code, trunk 0 and wrong length'
);
assert(
  ['85264113232', '886912345678', '447123456789', '+1 (415) 555-0100', '4915123456789'].every((p) => !rejectsPhone(p)),
  'Pairing phone: accepts valid international numbers'
);

// Emit a second QR rotation and verify pairingCode is preserved
fakeEv.emit('connection.update', { qr: 'fake-qr-rotated-2' });
await new Promise((r) => setTimeout(r, 80));
const st2 = session.getStatus();
assert(
  st2.pairingCode === '1234-5678' && st2.qrDataUrl !== qr1,
  'Fake-socket pairing: subsequent QR rotation preserves active pairingCode'
);

// Emit unexpected close and verify pairingCode is invalidated
fakeEv.emit('connection.update', {
  connection: 'close',
  lastDisconnect: { error: new Error('socket closed') },
});
await new Promise((r) => setTimeout(r, 40));
const st3 = session.getStatus();
assert(
  st3.pairingCode === null && st3.state === 'connecting',
  'Fake-socket pairing: socket close invalidates active pairingCode'
);

// A timed-out socket leaves a readable notice, and disconnect() drops a live code
const expiring = new WhatsAppSession(user.id, pool, { socketFactory: fakeSocketFactory, skipVersionFetch: true });
assert(expiring.getDiagnosis().title.includes('還沒有配對記錄'), 'Diagnosis: no attempt yet');
await expiring.requestPairingCode('85291234567');
assert(expiring.getDiagnosis().title.includes('配對碼有效'), 'Diagnosis: waiting for the phone');
const oldEv = fakeEv;
oldEv.emit('connection.update', {
  connection: 'close',
  lastDisconnect: { error: Object.assign(new Error('QR refs attempts ended'), { output: { statusCode: 408 } }) },
});
assert(
  (expiring.getStatus().lastError || '').includes('配對碼已失效'),
  'Fake-socket pairing: expired code shows a readable notice'
);
const expiredDiag = expiring.getDiagnosis();
assert(
  expiredDiag.level === 'problem' && expiredDiag.title.includes('配對碼已失效'),
  'Diagnosis: expired code never accepted by the phone'
);
assert(
  !JSON.stringify(expiredDiag).includes('85291234567') && !JSON.stringify(expiredDiag).includes('1234-5678'),
  'Diagnosis: report contains neither the full number nor the code'
);
await expiring.disconnect();

const accepted = new WhatsAppSession(user.id, pool, { socketFactory: fakeSocketFactory, skipVersionFetch: true });
await accepted.requestPairingCode('85291234567');
fakeEv.emit('creds.update', { registered: true });
fakeEv.emit('connection.update', {
  connection: 'close',
  lastDisconnect: { error: Object.assign(new Error('Connection Failure'), { output: { statusCode: 401 } }) },
});
assert(accepted.getDiagnosis().title.includes('手機已接受，但之後連線失敗'), 'Diagnosis: accepted then refused');
await accepted.disconnect();

const replaced = new WhatsAppSession(user.id, pool, { socketFactory: fakeSocketFactory, skipVersionFetch: true });
await replaced.requestPairingCode('85291234567');
const staleEv = fakeEv;
await replaced.disconnect();
assert(replaced.getStatus().pairingCode === null, 'Fake-socket pairing: disconnect clears the code');
await replaced.connect();
await new Promise((r) => setTimeout(r, 80));
staleEv.emit('connection.update', { connection: 'close', lastDisconnect: { error: undefined } });
assert(replaced.getStatus().state === 'qr', 'Fake-socket pairing: late close of a replaced socket is ignored');
await replaced.disconnect();

await session.disconnect();
closeDatabase();
`,
    ],
    {
      env: { ...process.env, WHATSCHEDULE_DATA_DIR: unitDir },
      stdio: 'inherit',
    }
  );
} finally {
  fs.rmSync(unitDir, { recursive: true, force: true });
}

console.log('\n🎉 ALL REPRODUCIBLE SMOKE TESTS PASSED!');
