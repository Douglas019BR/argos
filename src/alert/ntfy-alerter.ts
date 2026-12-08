import type { Logger } from '../logging/logger.js';
import type { Alerter, AttachmentProvider } from './alerter.js';

export class NtfyAlerter implements Alerter {
  private timer: ReturnType<typeof setInterval> | null = null;
  private message = '';
  private attachment: AttachmentProvider | undefined;

  constructor(
    private readonly serverUrl: string,
    private readonly topic: string,
    private readonly repeatMs: number,
    private readonly logger: Logger,
  ) {}

  async urgent(message: string, attachment?: AttachmentProvider): Promise<void> {
    this.message = message;
    this.attachment = attachment;

    if (this.timer !== null) {
      return;
    }

    this.timer = setInterval(() => void this.send(), this.repeatMs);
    await this.send();
  }

  async clear(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }

    this.message = '';
    this.attachment = undefined;
  }

  private async send(): Promise<void> {
    try {
      const url = `${this.serverUrl.replace(/\/$/, '')}/${this.topic}`;
      const headers: Record<string, string> = {
        'X-Title': 'Argos: WhatsApp session needs attention',
        'X-Priority': '5',
        'X-Tags': 'warning',
      };
      const attachment = await this.attachment?.();

      if (attachment !== undefined) {
        headers['Content-Type'] = attachment.mimeType;
        headers['X-Filename'] = attachment.filename;
        headers['X-Message'] = this.message;

        const response = await fetch(url, {
          method: 'PUT',
          headers,
          body: attachment.data,
          signal: AbortSignal.timeout(5000),
        });

        if (!response.ok) {
          throw new Error(`ntfy responded with ${response.status}`);
        }

        this.logger.info('Urgent alert with attachment delivered');
        return;
      }

      await this.sendMessage(url, headers);
    } catch (error) {
      this.logger.warn({ err: error }, 'Failed to deliver urgent alert');
    }
  }

  private async sendMessage(url: string, headers: Record<string, string>): Promise<void> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
      body: this.message,
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      throw new Error(`ntfy responded with ${response.status}`);
    }

    this.logger.info('Urgent alert delivered');
  }
}
