import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createQrAttachment } from '../src/notify/qr-svg.js';

describe('createQrAttachment', () => {
  it('generates an SVG, saves it beside the session and returns it as an attachment', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'argos-qr-'));
    const sessionDir = join(parent, 'session');
    mkdirSync(sessionDir);

    const attachment = await createQrAttachment('conteúdo-de-teste', sessionDir);

    expect(attachment.filename).toBe('argos-qr.svg');
    expect(attachment.mimeType).toBe('image/svg+xml');
    expect(attachment.data.toString()).toContain('<svg');
    expect(existsSync(join(parent, 'qr.svg'))).toBe(true);
  });
});
