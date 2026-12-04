// Salin logika bisnis (rules.ts & koding.ts) dari aplikasi ke Edge Function
// agar server MCP menghitung "Langkah Berikutnya", status, dan kelompok
// koding persis sama dengan aplikasi. Jalankan: npm run mcp:sync
//
// Deno butuh ekstensi file pada import relatif, jadi './rules' → './rules.ts'.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const SHARED_FILES = ['rules.ts', 'koding.ts'];
export const SHARED_DIR = join(root, 'supabase', 'functions', '_shared');

const HEADER = '// DIBUAT OTOMATIS dari src/lib oleh scripts/sync-mcp-shared.mjs — jangan diedit langsung.\n';

export function toDeno(source) {
  return HEADER + source.replace(/from '\.\/(\w+)';/g, "from './$1.ts';");
}

export function expected(file) {
  return toDeno(readFileSync(join(root, 'src', 'lib', file), 'utf8'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  mkdirSync(SHARED_DIR, { recursive: true });
  for (const f of SHARED_FILES) writeFileSync(join(SHARED_DIR, f), expected(f));
  console.log(`Disalin ke ${SHARED_DIR}: ${SHARED_FILES.join(', ')}`);
}
