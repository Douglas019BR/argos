import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { toString } from 'qrcode';

import type { AlertAttachment } from '../alert/alerter.js';

export async function createQrAttachment(qr: string, sessionDir: string): Promise<AlertAttachment> {
  const svg = await toString(qr, { type: 'svg', margin: 2, width: 512 });
  const data = Buffer.from(svg);
  const path = join(dirname(sessionDir), 'qr.svg');

  writeFileSync(path, data);

  return { filename: 'argos-qr.svg', mimeType: 'image/svg+xml', data };
}
