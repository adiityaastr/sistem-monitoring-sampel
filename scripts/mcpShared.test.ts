import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expected, SHARED_DIR, SHARED_FILES } from './sync-mcp-shared.mjs';

describe('logika bersama server MCP', () => {
  it.each(SHARED_FILES as string[])('%s di Edge Function sama dengan src/lib (jalankan `npm run mcp:sync` bila gagal)', (file) => {
    expect(readFileSync(join(SHARED_DIR, file), 'utf8')).toBe(expected(file));
  });
});
