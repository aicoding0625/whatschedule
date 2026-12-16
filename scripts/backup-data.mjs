#!/usr/bin/env node
/**
 * WAL-safe backup script for migrating Whatschedule from /opt/whatschedule to Docker / PaaS.
 * Usage:
 *   node scripts/backup-data.mjs [sourceDataDir] [outputDir]
 * Example:
 *   node scripts/backup-data.mjs /opt/whatschedule/data ./whatschedule-backup
 */
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const sourceDir = path.resolve(process.argv[2] || process.env.WHATSCHEDULE_DATA_DIR || './data');
const outDir = path.resolve(
  process.argv[3] || `./whatschedule-backup-${new Date().toISOString().slice(0, 10)}`
);

const dbFile = path.join(sourceDir, 'whatschedule.db');
if (!fs.existsSync(dbFile)) {
  console.error(`❌ 找不到資料庫檔案：${dbFile}`);
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });

const destDb = path.join(outDir, 'whatschedule.db');
console.log(`📦 正在使用 SQLite WAL-safe backup 備份資料庫到 ${destDb} ...`);
const db = new Database(dbFile, { readonly: true });
await db.backup(destDb);
db.close();

const waAuthSrc = path.join(sourceDir, 'wa-auth');
const waAuthDest = path.join(outDir, 'wa-auth');
if (fs.existsSync(waAuthSrc)) {
  console.log(`📱 正在複製 WhatsApp 登入憑證到 ${waAuthDest} ...`);
  fs.cpSync(waAuthSrc, waAuthDest, { recursive: true });
}

console.log('\n✅ 備份完成！');
console.log('⚠️ 搬遷提醒：啟動新容器前，請務必先停止舊主機上的 whatschedule 服務，避免 WhatsApp 雙端互踢。');
