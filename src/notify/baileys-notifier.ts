import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { DisconnectReason, type WASocket } from '@whiskeysockets/baileys';
import qrcode from 'qrcode-terminal';

import type { Alerter } from '../alert/alerter.js';
import type { Logger } from '../logging/logger.js';
import type { Notifier } from './notifier.js';
import { createQrAttachment } from './qr-svg.js';
import { openWhatsAppSocket } from './whatsapp-connection.js';
import { archiveSessionDir } from './session-reset.js';

const RECONNECT_DELAY_MS = 5_000;
const DEFAULT_SEND_DELAY_MS = 1_500;
const PAIRING_ATTEMPTS = 3;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function statusCodeFrom(error: unknown): number | undefined {
  return (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
}

/**
 * Sends messages over WhatsApp using Baileys and a persisted multi-file session.
 * A logged-out session is archived and relinked with a pairing code.
 */
export class BaileysNotifier implements Notifier {
  private socket: WASocket | null = null;
  private readonly connectionOpened: Promise<void>;
  private resolveOpened!: () => void;
  private rejectOpened!: (error: Error) => void;
  private connected = false;
  private stopped = false;
  private generation = 0;
  private reconnecting = false;
  private recovering = false;
  private pairingRequested = false;
  private pairingInProgress = false;
  private pairingEnabled = true;
  private latestQr: string | null = null;

  constructor(
    private readonly sessionDir: string,
    private readonly logger: Logger,
    private readonly sendDelayMs = DEFAULT_SEND_DELAY_MS,
    private readonly alerter?: Alerter,
    private readonly phoneNumber?: string,
    private readonly reconnectDelayMs = RECONNECT_DELAY_MS,
  ) {
    this.connectionOpened = new Promise((resolve, reject) => {
      this.resolveOpened = resolve;
      this.rejectOpened = reject;
    });
  }

  async start(): Promise<void> {
    const hadSession = existsSync(join(this.sessionDir, 'creds.json'));
    mkdirSync(this.sessionDir, { recursive: true });
    this.recovering = hadSession;
    await this.connect();
    await this.connectionOpened;
  }

  async send(to: string, message: string): Promise<void> {
    if (this.socket === null) {
      throw new Error('BaileysNotifier is not started');
    }

    await this.socket.sendMessage(to, { text: message });
    await delay(this.sendDelayMs);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    this.connected = false;
    await this.socket?.end(undefined);
    this.socket = null;
    await this.alerter?.clear();
  }

  private async connect(): Promise<void> {
    const generation = ++this.generation;
    this.connected = false;
    const freshSession = !existsSync(join(this.sessionDir, 'creds.json'));
    const socket = await openWhatsAppSocket(this.sessionDir, this.logger);

    if (this.stopped || generation !== this.generation) {
      await socket.end(undefined);
      return;
    }

    this.socket = socket;
    socket.ev.on('connection.update', (update) => this.handleConnectionUpdate(update, generation));

    if (
      freshSession &&
      this.pairingEnabled &&
      this.alerter !== undefined &&
      this.phoneNumber !== undefined
    ) {
      void this.requestPairingCode(socket, generation);
    }
  }

  private async requestPairingCode(socket: WASocket, generation: number): Promise<void> {
    const alerter = this.alerter;

    if (alerter === undefined || this.phoneNumber === undefined) {
      return;
    }

    this.pairingInProgress = true;

    for (let attempt = 1; attempt <= PAIRING_ATTEMPTS; attempt += 1) {
      try {
        const code = await socket.requestPairingCode(this.phoneNumber);
        this.pairingInProgress = false;

        if (this.stopped || generation !== this.generation || this.connected) {
          return;
        }

        this.pairingRequested = true;
        const message = this.recovering
          ? `Argos WhatsApp session expired. In WhatsApp: Linked devices -> Link with phone number -> enter code ${code}. This alert repeats until reconnected.`
          : `Argos needs WhatsApp linking. In WhatsApp: Linked devices -> Link with phone number -> enter code ${code}. This alert repeats until connected.`;
        await alerter.urgent(message);
        return;
      } catch (error) {
        this.logger.warn({ err: error, attempt }, 'Pairing code request failed');
        await delay(this.reconnectDelayMs);
      }
    }

    this.pairingInProgress = false;

    if (this.stopped || generation !== this.generation || this.connected) {
      return;
    }

    this.logger.warn('Pairing by code failed; reopening without a code to enter QR mode');
    this.pairingEnabled = false;

    try {
      this.generation += 1;
      await this.socket?.end(undefined);
      this.socket = null;
      await this.connect();
    } catch (error) {
      this.logger.error({ err: error }, 'Failed to start QR mode');
      await alerter.urgent('Pairing by code failed and QR mode could not start. Check the logs.');
    }
  }

  private async qrAttachment(): Promise<
    Awaited<ReturnType<typeof createQrAttachment>> | undefined
  > {
    if (this.latestQr === null) {
      return undefined;
    }

    try {
      return await createQrAttachment(this.latestQr, this.sessionDir);
    } catch (error) {
      this.logger.warn({ err: error }, 'Failed to build QR attachment');
      return undefined;
    }
  }

  private handleConnectionUpdate(
    update: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } },
    generation: number,
  ): void {
    if (this.stopped || generation !== this.generation) {
      return;
    }

    if (update.qr !== undefined) {
      this.latestQr = update.qr;
      qrcode.generate(update.qr, { small: true });
      this.logger.info('Scan the QR code above to link the WhatsApp account');

      if (!this.pairingRequested && !this.pairingInProgress && this.alerter !== undefined) {
        void this.alerter.urgent(
          'Argos needs WhatsApp linking. The QR code SVG is attached; also saved as data/qr.svg.',
          () => this.qrAttachment(),
        );
      }
    }

    if (update.connection === 'open') {
      this.logger.info('Connected to WhatsApp');
      this.connected = true;
      this.recovering = false;
      this.pairingEnabled = true;
      this.latestQr = null;
      this.pairingRequested = false;
      this.pairingInProgress = false;
      void this.alerter?.clear();
      this.resolveOpened();
      return;
    }

    if (update.connection === 'close') {
      this.connected = false;
      this.handleClose(statusCodeFrom(update.lastDisconnect?.error));
    }
  }

  private handleClose(statusCode: number | undefined): void {
    if (statusCode === DisconnectReason.loggedOut) {
      this.logger.error('WhatsApp session logged out; a new QR scan is required');
      void this.relink();
      return;
    }

    this.logger.warn({ statusCode }, 'WhatsApp connection closed, reconnecting');
    void this.reconnect();
  }

  private async reconnect(): Promise<void> {
    if (this.reconnecting || this.stopped) {
      return;
    }

    this.reconnecting = true;

    try {
      while (!this.stopped) {
        await delay(this.reconnectDelayMs);

        try {
          await this.connect();
          return;
        } catch (error) {
          this.logger.error({ err: error }, 'Reconnect failed; retrying');
          await this.alerter?.urgent('Argos lost WhatsApp connection and is retrying.');
        }
      }
    } finally {
      this.reconnecting = false;
    }
  }

  private async relink(): Promise<void> {
    if (this.reconnecting || this.stopped) {
      return;
    }

    this.reconnecting = true;
    this.recovering = true;

    try {
      try {
        const backup = archiveSessionDir(this.sessionDir);
        this.logger.warn({ backup }, 'Archived logged-out WhatsApp session');
      } catch (error) {
        this.logger.error({ err: error }, 'Failed to archive logged-out session');
        this.rejectOpened(new Error('Failed to archive logged-out WhatsApp session'));
        await this.alerter?.urgent(
          'Argos could not archive the stale WhatsApp session. Delete data/session manually and restart.',
        );
        return;
      }

      while (!this.stopped) {
        await delay(this.reconnectDelayMs);

        try {
          await this.connect();
          return;
        } catch (error) {
          this.logger.error({ err: error }, 'Relink failed; retrying');
          await this.alerter?.urgent('Argos could not relink WhatsApp yet and is retrying.');
        }
      }
    } finally {
      this.reconnecting = false;
    }
  }
}
