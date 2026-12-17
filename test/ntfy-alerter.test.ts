import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NtfyAlerter } from '../src/alert/ntfy-alerter.js';
import { createLogger } from '../src/logging/logger.js';

const logger = createLogger('silent');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('NtfyAlerter', () => {
  it('posts an urgent alert and repeats it until cleared', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const alerter = new NtfyAlerter('https://ntfy.sh/', 'argos-topic', 1000, logger);

    await alerter.urgent('code ABCD-1234');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://ntfy.sh/argos-topic');

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'X-Priority': '5', 'X-Tags': 'warning' });
    expect(init.body).toBe('code ABCD-1234');

    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await alerter.clear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends an attachment with PUT and keeps it on repeats', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const alerter = new NtfyAlerter('https://ntfy.sh', 'argos-topic', 1000, logger);
    const attachment = {
      filename: 'argos-qr.svg',
      mimeType: 'image/svg+xml',
      data: Buffer.from('<svg />'),
    };

    await alerter.urgent('QR anexado', async () => attachment);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://ntfy.sh/argos-topic');
    expect(init.method).toBe('PUT');
    expect(init.headers).toMatchObject({
      'X-Filename': 'argos-qr.svg',
      'X-Message': 'QR anexado',
    });
    expect(init.body).toEqual(attachment.data);

    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await alerter.clear();
  });

  it('sends replacement content immediately with only one repeat timer', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const alerter = new NtfyAlerter('https://ntfy.sh', 'argos-topic', 1000, logger);

    await alerter.urgent('retrying to link');
    await alerter.urgent('code ABCD-1234');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((fetchMock.mock.calls[1]?.[1] as RequestInit).body).toBe('code ABCD-1234');

    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await alerter.clear();
  });

  it('does not send an attachment invalidated by clear()', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const alerter = new NtfyAlerter('https://ntfy.sh', 'argos-topic', 1000, logger);
    let resolveProvider!: (attachment: {
      filename: string;
      mimeType: string;
      data: Buffer;
    }) => void;

    const pending = alerter.urgent(
      'old QR',
      () => new Promise((resolve) => (resolveProvider = resolve)),
    );
    await Promise.resolve();
    await alerter.clear();
    resolveProvider({
      filename: 'argos-qr.svg',
      mimeType: 'image/svg+xml',
      data: Buffer.from('x'),
    });
    await pending;

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not throw when delivery fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const alerter = new NtfyAlerter('https://ntfy.sh', 'argos-topic', 1000, logger);

    await expect(alerter.urgent('code ABCD-1234')).resolves.toBeUndefined();

    await alerter.clear();
  });
});
