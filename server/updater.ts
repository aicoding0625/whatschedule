import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const REPO_OWNER = 'aicoding0625';
const REPO_NAME = 'whatschedule';
const REPO_BRANCH = 'main';
const COMMIT_MARKER_FILE = '.build-commit';

export interface UpdateStatus {
  currentCommit: string | null;
  latestCommit: string | null;
  latestMessage: string | null;
  latestDate: string | null;
  hasUpdate: boolean;
  isDocker: boolean;
  canSelfUpdate: boolean;
  updating: boolean;
  lastError: string | null;
}

let updateInProgress = false;
let lastUpdateError: string | null = null;
let restartHandler: (() => void) | null = null;

export function registerRestartHandler(fn: () => void): void {
  restartHandler = fn;
}

export function getRestartHandler(): (() => void) | null {
  return restartHandler;
}

export function isRunningInDocker(): boolean {
  try {
    if (fs.existsSync('/.dockerenv')) return true;
    const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8');
    return /docker|containerd|kubepods/i.test(cgroup);
  } catch {
    return false;
  }
}

export function getCurrentCommit(): string | null {
  const cwd = process.cwd();
  const markerPath = path.join(cwd, COMMIT_MARKER_FILE);
  try {
    if (fs.existsSync(markerPath)) {
      const val = fs.readFileSync(markerPath, 'utf8').trim();
      if (val) return val.slice(0, 7);
    }
  } catch {
    // ignore
  }
  try {
    const headPath = path.join(cwd, '.git', 'HEAD');
    if (fs.existsSync(headPath)) {
      const head = fs.readFileSync(headPath, 'utf8').trim();
      if (head.startsWith('ref: ')) {
        const refPath = path.join(cwd, '.git', head.slice(5).trim());
        if (fs.existsSync(refPath)) {
          return fs.readFileSync(refPath, 'utf8').trim().slice(0, 7);
        }
      } else if (/^[0-9a-f]{7,40}$/i.test(head)) {
        return head.slice(0, 7);
      }
    }
  } catch {
    // ignore
  }
  return null;
}

export async function checkUpdateStatus(): Promise<UpdateStatus> {
  const isDocker = isRunningInDocker();
  const currentCommit = getCurrentCommit();
  let latestCommit: string | null = null;
  let latestMessage: string | null = null;
  let latestDate: string | null = null;

  try {
    const resp = await fetch(
      `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/commits/${REPO_BRANCH}`,
      {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'WhatSchedule-Updater',
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (resp.ok) {
      const data = (await resp.json()) as {
        sha?: string;
        commit?: { message?: string; committer?: { date?: string } };
      };
      if (data.sha) latestCommit = data.sha.slice(0, 7);
      if (data.commit?.message) latestMessage = data.commit.message.split('\n')[0].slice(0, 100);
      if (data.commit?.committer?.date) latestDate = data.commit.committer.date;
    }
  } catch {
    // network error -> leave latestCommit null
  }

  const hasUpdate = Boolean(latestCommit && currentCommit && latestCommit !== currentCommit);

  return {
    currentCommit,
    latestCommit,
    latestMessage,
    latestDate,
    hasUpdate,
    isDocker,
    canSelfUpdate: !isDocker,
    updating: updateInProgress,
    lastError: lastUpdateError,
  };
}

export function triggerSelfUpdate(onRestartReady: () => void): { started: boolean; message: string } {
  if (isRunningInDocker()) {
    return {
      started: false,
      message:
        '目前為 Docker 環境，請在雲端平台點擊 Redeploy 或重跑 bash gcp-docker-deploy.sh 即可升級（資料完整保留）。',
    };
  }
  if (updateInProgress) {
    return { started: false, message: '系統正在更新中，請稍候約 30～60 秒...' };
  }

  updateInProgress = true;
  lastUpdateError = null;

  void (async () => {
    const appDir = process.cwd();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatschedule-update-'));
    try {
      console.log('[Updater] 開始從 GitHub main 下載最新 WhatSchedule...');
      const latestInfo = await checkUpdateStatus();
      const tarballPath = path.join(tmpDir, 'src.tar.gz');
      const dlResp = await fetch(
        `https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${REPO_BRANCH}.tar.gz`,
        { signal: AbortSignal.timeout(30_000) }
      );
      if (!dlResp.ok) {
        throw new Error(`下載原始碼失敗 (HTTP ${dlResp.status})`);
      }
      const buf = Buffer.from(await dlResp.arrayBuffer());
      fs.writeFileSync(tarballPath, buf);

      await execFileAsync('tar', ['-xzf', tarballPath, '-C', tmpDir]);
      const extracted = fs
        .readdirSync(tmpDir)
        .find((name) => name.startsWith(`${REPO_NAME}-`) && fs.statSync(path.join(tmpDir, name)).isDirectory());
      if (!extracted) {
        throw new Error('解壓縮後找不到原始碼目錄');
      }
      const srcDir = path.join(tmpDir, extracted);
      const buildEnv = {
        ...process.env,
        NODE_ENV: 'development',
        NODE_OPTIONS: '--max-old-space-size=768',
      };

      console.log('[Updater] 安裝建置依賴並編譯前後端...');
      await execFileAsync('npm', ['ci', '--include=dev'], { cwd: srcDir, env: buildEnv, timeout: 240_000 });
      await execFileAsync('npm', ['run', 'build:client'], { cwd: srcDir, env: buildEnv, timeout: 180_000 });
      await execFileAsync('npm', ['run', 'build:server'], { cwd: srcDir, env: buildEnv, timeout: 120_000 });

      // Check if production dependencies changed
      const oldLockPath = path.join(appDir, 'package-lock.json');
      const newLockPath = path.join(srcDir, 'package-lock.json');
      const oldLock = fs.existsSync(oldLockPath) ? fs.readFileSync(oldLockPath, 'utf8') : '';
      const newLock = fs.existsSync(newLockPath) ? fs.readFileSync(newLockPath, 'utf8') : '';
      const depsChanged = oldLock !== newLock;

      // Backup current dist/ before swapping
      const distDir = path.join(appDir, 'dist');
      const distBak = path.join(appDir, 'dist.bak');
      if (fs.existsSync(distBak)) fs.rmSync(distBak, { recursive: true, force: true });
      if (fs.existsSync(distDir)) fs.renameSync(distDir, distBak);

      try {
        await fs.promises.cp(path.join(srcDir, 'dist'), distDir, { recursive: true });
        fs.copyFileSync(path.join(srcDir, 'package.json'), path.join(appDir, 'package.json'));
        fs.copyFileSync(newLockPath, oldLockPath);

        if (depsChanged) {
          console.log('[Updater] 套件清單有更新，執行 npm ci --omit=dev...');
          await execFileAsync('npm', ['ci', '--omit=dev'], {
            cwd: appDir,
            env: buildEnv,
            timeout: 240_000,
          });
        }
      } catch (swapErr) {
        console.error('[Updater] 檔案替換失敗，自動還原 dist.bak...', swapErr);
        if (fs.existsSync(distDir)) fs.rmSync(distDir, { recursive: true, force: true });
        if (fs.existsSync(distBak)) fs.renameSync(distBak, distDir);
        throw swapErr;
      }

      if (fs.existsSync(distBak)) fs.rmSync(distBak, { recursive: true, force: true });
      if (latestInfo.latestCommit) {
        fs.writeFileSync(path.join(appDir, COMMIT_MARKER_FILE), `${latestInfo.latestCommit}\n`);
      }

      console.log('[Updater] 更新完成！正在優雅重啟服務以套用最新版...');
      fs.rmSync(tmpDir, { recursive: true, force: true });
      updateInProgress = false;
      onRestartReady();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastUpdateError = msg.slice(0, 200);
      console.error('[Updater] 更新失敗：', err);
      fs.rmSync(tmpDir, { recursive: true, force: true });
      updateInProgress = false;
    }
  })();

  return {
    started: true,
    message: '已開始下載並建置最新版（保留所有資料與 WhatsApp 連線），約 30～60 秒後自動重啟生效...',
  };
}
