#!/usr/bin/env node
/**
 * WAL-safe backup script for migrating WhatSchedule (or legacy Wtscheduler) to Docker / PaaS.
 * Supports both whatschedule.db and legacy wtscheduler.db, and outputs a .tar.gz archive
 * directly importable via Web UI (POST /api/backup/import) with mode 0600.
 *
 * Usage:
 *   node scripts/backup-data.mjs [sourceDataDir] [outputArchive.tar.gz]
 * Example:
 *   node scripts/backup-data.mjs /opt/whatschedule/data ./whatschedule-backup.tar.gz
 */
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sourceDir = path.resolve(process.argv[2] || process.env.WHATSCHEDULE_DATA_DIR || './data');
const rawOutArg =
  process.argv[3] || `./whatschedule-backup-${new Date().toISOString().slice(0, 10)}.tar.gz`;
const outArchive = path.resolve(
  rawOutArg.endsWith('.tar.gz') || rawOutArg.endsWith('.tgz') ? rawOutArg : `${rawOutArg}.tar.gz`
);

const newDbPath = path.join(sourceDir, 'whatschedule.db');
const legacyDbPath = path.join(sourceDir, 'wtscheduler.db');
const dbFile = fs.existsSync(newDbPath)
  ? newDbPath
  : fs.existsSync(legacyDbPath)
    ? legacyDbPath
    : null;

if (!dbFile) {
  console.error(
    `❌ 找不到資料庫檔案：在 ${sourceDir} 中找不到 whatschedule.db 或 wtscheduler.db`
  );
  process.exit(1);
}

const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whatschedule-backup-'));
try {
  const destDb = path.join(stageDir, 'whatschedule.db');
  console.log(`📦 正在使用 SQLite WAL-safe backup 備份 ${path.basename(dbFile)} → whatschedule.db ...`);
  const db = new Database(dbFile, { readonly: true });
  await db.backup(destDb);
  db.close();

  const tarEntries = ['whatschedule.db'];
  const waAuthSrc = path.join(sourceDir, 'wa-auth');
  const waAuthDest = path.join(stageDir, 'wa-auth');
  if (fs.existsSync(waAuthSrc)) {
    console.log(`📱 正在複製 WhatsApp 登入憑證（略過符號連結）...`);
    fs.cpSync(waAuthSrc, waAuthDest, {
      recursive: true,
      filter: (src) =>
        !fs.lstatSync(src).isSymbolicLink() && !path.basename(src).startsWith('message-'),
    });
    tarEntries.push('wa-auth');
  }

  fs.mkdirSync(path.dirname(outArchive), { recursive: true });
  execFileSync('tar', ['-czf', outArchive, '-C', stageDir, ...tarEntries]);
  fs.chmodSync(outArchive, 0o600);

  console.log(`\n✅ 備份完成：${outArchive}（權限 0600，可直接於新版網頁「匯入備份」還原）`);
  console.log('⚠️ 搬遷硬性順序提醒：');
  console.log('   1. 先於舊主機停用服務與開機自啟（systemctl disable --now <舊服務名>），避免重開機互踢');
  console.log('   2. 再執行本腳本匯出 .tar.gz 並匯入新機');
  console.log('   3. 新機穩定運行前保留舊機不刪，確認穩定後請刪除含憑證的 .tar.gz 備份檔');
} finally {
  fs.rmSync(stageDir, { recursive: true, force: true });
}
