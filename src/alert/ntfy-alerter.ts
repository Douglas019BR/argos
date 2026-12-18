import type { Logger } from '../logging/logger.js';
import type { Alerter, AttachmentProvider } from './alerter.js';

export class NtfyAlerter implements Alerter {
  private timer: ReturnType<typeof setInterval> | null = null;
  private message = '';
  private attachment: AttachmentProvider | undefined;
  private generation = 0;

  constructor(
    private readonly serverUrl: string,
    private readonly topic: string,
    private readonly repeatMs: number,
    private readonly logger: Logger,
  ) {}

  async urgent(message: string, attachment?: AttachmentProvider): Promise<void> {
    this.message = message;
    this.attachment = attachment;
    const generation = ++this.generation;

    if (this.timer === null) {
      this.timer = setInterval(() => void this.send(this.generation), this.repeatMs);
    }

    await this.send(generation);
  }

  async clear(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }

    this.generation += 1;
    this.message = '';
    this.attachment = undefined;
  }

  private async send(generation: number): Promise<void> {
    try {
      const url = `${this.serverUrl.replace(/\/$/, '')}/${this.topic}`;
      const headers: Record<string, string> = {
        'X-Title': 'Argos: WhatsApp session needs attention',
        'X-Priority': '5',
        'X-Tags': 'warning',
      };
      const message = this.message;
      const attachment = await this.attachment?.();

      if (generation !== this.generation) {
        return;
      }

      if (attachment !== undefined) {
        headers['Content-Type'] = attachment.mimeType;
        headers['X-Filename'] = attachment.filename;
        headers['X-Message'] = message;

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

      await this.sendMessage(url, headers, message);
    } catch (error) {
      this.logger.warn({ err: error }, 'Failed to deliver urgent alert');
    }
  }

  private async sendMessage(
    url: string,
    headers: Record<string, string>,
    message: string,
  ): Promise<void> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' },
      body: message,
      signal: AbortSignal.timeout(5000),
    });

    if (!response.ok) {
      throw new Error(`ntfy responded with ${response.status}`);
    }

    this.logger.info('Urgent alert delivered');
  }
}
