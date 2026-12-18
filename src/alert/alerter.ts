export interface AlertAttachment {
  filename: string;
  mimeType: string;
  data: Buffer;
}

export type AttachmentProvider = () => Promise<AlertAttachment | undefined>;

export interface Alerter {
  urgent(message: string, attachment?: AttachmentProvider): Promise<void>;
  clear(): Promise<void>;
}
