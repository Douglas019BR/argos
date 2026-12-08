import { mkdirSync, renameSync } from 'node:fs';

export function archiveSessionDir(sessionDir: string, now: () => Date = () => new Date()): string {
  const stamp = now().toISOString().replace(/[:.]/g, '-');
  const backup = `${sessionDir}-logged-out-${stamp}`;

  renameSync(sessionDir, backup);
  mkdirSync(sessionDir, { recursive: true });

  return backup;
}
