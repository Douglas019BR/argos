import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { archiveSessionDir } from '../src/notify/session-reset.js';

describe('archiveSessionDir', () => {
  it('moves the stale session aside and creates an empty session directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'argos-session-'));
    const sessionDir = join(root, 'session');
    mkdirSync(sessionDir);
    writeFileSync(join(sessionDir, 'creds.json'), '{"registered":true}');

    const backup = archiveSessionDir(sessionDir, () => new Date('2026-01-02T03:04:05.000Z'));

    expect(backup).toBe(`${sessionDir}-logged-out-2026-01-02T03-04-05-000Z`);
    expect(readFileSync(join(backup, 'creds.json'), 'utf8')).toBe('{"registered":true}');
    expect(existsSync(sessionDir)).toBe(true);
    expect(existsSync(join(sessionDir, 'creds.json'))).toBe(false);
  });
});
