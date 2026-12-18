import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Alerter, AttachmentProvider } from '../src/alert/alerter.js';
import { createLogger } from '../src/logging/logger.js';
import { BaileysNotifier } from '../src/notify/baileys-notifier.js';

const { openMock } = vi.hoisted(() => ({ openMock: vi.fn() }));

vi.mock('../src/notify/whatsapp-connection.js', () => ({ openWhatsAppSocket: openMock }));
vi.mock('qrcode-terminal', () => ({ default: { generate: vi.fn() } }));

const logger = createLogger('silent');

class FakeAlerter implements Alerter {
  readonly messages: string[] = [];
  readonly providers: AttachmentProvider[] = [];
  clears = 0;

  async urgent(message: string, attachment?: AttachmentProvider): Promise<void> {
    this.messages.push(message);
    if (attachment !== undefined) {
      this.providers.push(attachment);
    }
  }

  async clear(): Promise<void> {
    this.clears += 1;
  }
}

function fakeSocket(requestImpl: (phone: string) => Promise<string> = async () => 'ABCD-1234') {
  const listeners: Array<(update: unknown) => void> = [];

  return {
    ev: {
      on: (_event: string, listener: (update: unknown) => void) => listeners.push(listener),
    },
    emitUpdate: (update: unknown): void => listeners.forEach((listener) => listener(update)),
    sendMessage: vi.fn(),
    end: vi.fn(),
    requestPairingCode: vi.fn(requestImpl),
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  openMock.mockReset();
});

describe('BaileysNotifier', () => {
  it('sends a pairing code on first setup and clears alerts when connected', async () => {
    const sessionDir = join(mkdtempSync(join(tmpdir(), 'argos-notify-')), 'session');
    const socket = fakeSocket();
    openMock.mockResolvedValue(socket);
    const alerter = new FakeAlerter();
    const notifier = new BaileysNotifier(sessionDir, logger, 0, alerter, '5511999999999', 10);

    const started = notifier.start();
    await vi.waitFor(() => expect(alerter.messages).toHaveLength(1));

    expect(socket.requestPairingCode).toHaveBeenCalledWith('5511999999999');
    expect(alerter.messages[0]).toContain('ABCD-1234');
    expect(alerter.messages[0]).toContain('needs WhatsApp linking');

    socket.emitUpdate({ connection: 'open' });
    await started;

    expect(alerter.clears).toBe(1);
    await notifier.stop();
  });

  it('does not alert when the pairing code arrives after the connection opened', async () => {
    const sessionDir = join(mkdtempSync(join(tmpdir(), 'argos-notify-')), 'session');
    let resolveCode!: (code: string) => void;
    const socket = fakeSocket(() => new Promise<string>((resolve) => (resolveCode = resolve)));
    openMock.mockResolvedValue(socket);
    const alerter = new FakeAlerter();
    const notifier = new BaileysNotifier(sessionDir, logger, 0, alerter, '5511999999999', 10);

    const started = notifier.start();
    await flush();
    socket.emitUpdate({ connection: 'open' });
    resolveCode('ABCD-1234');
    await flush();

    expect(alerter.messages).toHaveLength(0);
    await started;
    await notifier.stop();
  });

  it('archives a logged-out session and relays a recovery pairing code', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'argos-notify-'));
    const sessionDir = join(parent, 'session');
    mkdirSync(sessionDir);
    writeFileSync(join(sessionDir, 'creds.json'), '{"registered":true}');

    const first = fakeSocket();
    const second = fakeSocket();
    openMock.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const alerter = new FakeAlerter();
    const notifier = new BaileysNotifier(sessionDir, logger, 0, alerter, '5511999999999', 10);

    const started = notifier.start();
    await flush();
    expect(alerter.messages).toHaveLength(0);

    first.emitUpdate({
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });

    await vi.waitFor(() => expect(openMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(alerter.messages).toHaveLength(1));

    expect(alerter.messages[0]).toContain('session expired');
    expect(alerter.messages[0]).toContain('ABCD-1234');
    expect(existsSync(join(sessionDir, 'creds.json'))).toBe(false);
    expect(readdirSync(parent).some((name) => name.startsWith('session-logged-out-'))).toBe(true);

    second.emitUpdate({ connection: 'open' });
    await started;
    await notifier.stop();
  });

  it('retries a failed relink instead of hanging', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'argos-notify-'));
    const sessionDir = join(parent, 'session');
    mkdirSync(sessionDir);
    writeFileSync(join(sessionDir, 'creds.json'), '{"registered":true}');

    const first = fakeSocket();
    const second = fakeSocket();
    openMock.mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('network'));
    openMock.mockResolvedValue(second);
    const alerter = new FakeAlerter();
    const notifier = new BaileysNotifier(sessionDir, logger, 0, alerter, '5511999999999', 10);

    const started = notifier.start();
    await flush();

    first.emitUpdate({
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 } } },
    });

    await vi.waitFor(() => expect(openMock).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(alerter.messages.some((m) => m.includes('retrying'))).toBe(true));

    second.emitUpdate({ connection: 'open' });
    await started;
    await notifier.stop();
  });

  it('alerts with a QR SVG attachment when Baileys emits a QR', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'argos-notify-'));
    const sessionDir = join(parent, 'session');
    mkdirSync(sessionDir);
    writeFileSync(join(sessionDir, 'creds.json'), '{"registered":true}');
    const socket = fakeSocket();
    openMock.mockResolvedValue(socket);
    const alerter = new FakeAlerter();
    const notifier = new BaileysNotifier(sessionDir, logger, 0, alerter, undefined, 10);

    const started = notifier.start();
    await flush();
    socket.emitUpdate({ qr: 'QR-DE-TESTE' });
    await vi.waitFor(() => expect(alerter.providers).toHaveLength(1));

    const attachment = await alerter.providers[0]?.();
    expect(attachment?.filename).toBe('argos-qr.svg');
    expect(attachment?.data.toString()).toContain('<svg');
    expect(existsSync(join(dirname(sessionDir), 'qr.svg'))).toBe(true);

    socket.emitUpdate({ connection: 'open' });
    await started;
    await notifier.stop();
  });

  it('reopens in QR mode and attaches the QR when pairing by code keeps failing', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'argos-notify-'));
    const sessionDir = join(parent, 'session');
    const pairingSocket = fakeSocket(async () => {
      throw new Error('pairing unavailable');
    });
    const qrSocket = fakeSocket();
    openMock.mockResolvedValueOnce(pairingSocket).mockResolvedValueOnce(qrSocket);
    const alerter = new FakeAlerter();
    const notifier = new BaileysNotifier(sessionDir, logger, 0, alerter, '5511999999999', 10);

    const started = notifier.start();

    await vi.waitFor(() => expect(openMock).toHaveBeenCalledTimes(2));
    expect(pairingSocket.end).toHaveBeenCalled();
    expect(alerter.messages).toHaveLength(0);

    pairingSocket.emitUpdate({
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 440 } } },
    });
    await flush();
    expect(openMock).toHaveBeenCalledTimes(2);

    qrSocket.emitUpdate({ qr: 'QR-DE-FALLBACK' });
    await vi.waitFor(() => expect(alerter.providers).toHaveLength(1));

    const attachment = await alerter.providers[0]?.();
    expect(attachment?.filename).toBe('argos-qr.svg');
    expect(existsSync(join(parent, 'qr.svg'))).toBe(true);

    qrSocket.emitUpdate({ connection: 'open' });
    await started;
    await notifier.stop();
  });
});
