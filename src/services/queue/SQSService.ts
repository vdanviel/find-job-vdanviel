import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  type Message,
  PurgeQueueCommand,
  ReceiveMessageCommand,
  SendMessageCommand,
  SQSClient,
} from "npm:@aws-sdk/client-sqs";
import { env } from "../../config/env.ts";

export type SQSMessage = Message;

export interface JobApplicationMessage {
  type: "job_application";
  /** Stable idempotency key. */
  id: string;
  jobId: string;
  job: {
    id: string;
    source: string;
    sourceId?: string;
    title: string;
    company?: string;
    description: string;
    url: string;
    applyUrl?: string;
    location?: string;
    country?: string;
    remote?: boolean;
    language?: string;
    postedAt?: string;
    contactEmail?: string;
    contactEmails?: string[];
  };
  contactEmail: string;
  recipientEmail?: string;
  subject: string;
  coverLetter: string;
  coverLetterLanguage: string;
  jobLanguage?: string;
  matchScore?: number;
  matchReasons?: string[];
  createdAt: string;
}

export class SQSService {
  readonly client: SQSClient;

  constructor(region = env.AWS_REGION) {
    // Default Credential Provider Chain. Deliberately no `credentials` property.
    this.client = new SQSClient({ region });
  }

  async sendApplication(
    application: JobApplicationMessage,
    queueUrl = env.SQS_QUEUE_URL,
  ): Promise<string | undefined> {
    return await this.sendJSON(queueUrl, application, application.id);
  }

  async sendJSON(
    queueUrl: string,
    payload: unknown,
    deduplicationId?: string,
  ): Promise<string | undefined> {
    if (!queueUrl) {
      throw new Error("SQS_QUEUE_URL or explicit queue URL is required.");
    }

    const body = JSON.stringify(payload);
    const isFifo = queueUrl.endsWith(".fifo");
    const result = await this.client.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: body,
        ...(isFifo
          ? {
            MessageGroupId: "find-job-vdanviel",
            MessageDeduplicationId: deduplicationId ?? crypto.randomUUID(),
          }
          : {}),
        MessageAttributes: {
          messageType: { DataType: "String", StringValue: "job_application" },
        },
      }),
    );
    return result.MessageId;
  }

  async receiveMessages(queueUrl = env.SQS_QUEUE_URL): Promise<SQSMessage[]> {
    if (!queueUrl) throw new Error("SQS_QUEUE_URL is required.");

    const result = await this.client.send(
      new ReceiveMessageCommand({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: Math.max(1, Math.min(env.SQS_MAX_MESSAGES, 10)),
        WaitTimeSeconds: Math.max(0, Math.min(env.SQS_WAIT_TIME_SECONDS, 20)),
        VisibilityTimeout: Math.max(0, env.SQS_VISIBILITY_TIMEOUT),
        MessageSystemAttributeNames: ["ApproximateReceiveCount"],
        MessageAttributeNames: ["All"],
      }),
    );
    return result.Messages ?? [];
  }

  async deleteMessage(
    message: SQSMessage,
    queueUrl = env.SQS_QUEUE_URL,
  ): Promise<void> {
    if (!message.ReceiptHandle) {
      throw new Error("Cannot delete SQS message without ReceiptHandle.");
    }
    await this.client.send(
      new DeleteMessageCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: message.ReceiptHandle,
      }),
    );
  }

  /**
   * Deletes every message in the queue, including in-flight ones. AWS takes
   * up to 60s to finish and rejects a repeat call within that window with
   * `PurgeQueueInProgress`. Requires the `sqs:PurgeQueue` IAM action.
   */
  async purgeQueue(queueUrl = env.SQS_QUEUE_URL): Promise<void> {
    if (!queueUrl) throw new Error("SQS_QUEUE_URL is required.");
    await this.client.send(
      new PurgeQueueCommand({ QueueUrl: queueUrl }),
    );
  }

  async changeMessageVisibility(
    message: SQSMessage,
    visibilityTimeout: number,
    queueUrl = env.SQS_QUEUE_URL,
  ): Promise<void> {
    if (!message.ReceiptHandle) return;
    await this.client.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: queueUrl,
        ReceiptHandle: message.ReceiptHandle,
        VisibilityTimeout: Math.max(0, visibilityTimeout),
      }),
    );
  }

  async sendToDeadLetterQueue(
    originalBody: string,
    error: unknown,
    metadata: Record<string, unknown> = {},
  ): Promise<string | undefined> {
    const dlqURL = env.SQS_DLQ_URL;
    if (!dlqURL) {
      throw new Error("SQS_DLQ_URL is required to send poison messages.");
    }

    let original: unknown = originalBody;
    try {
      original = JSON.parse(originalBody);
    } catch {
      // Preserve raw poison payload.
    }

    const payload = {
      type: "find-job-vdanviel.dead-letter",
      original,
      error: error instanceof Error
        ? { name: error.name, message: error.message }
        : { message: String(error) },
      metadata,
      failedAt: new Date().toISOString(),
    };
    const result = await this.client.send(
      new SendMessageCommand({
        QueueUrl: dlqURL,
        MessageBody: JSON.stringify(payload),
      }),
    );
    return result.MessageId;
  }

  async close(): Promise<void> {
    this.client.destroy();
  }
}

export function parseApplicationMessage(
  message: SQSMessage,
): JobApplicationMessage {
  if (!message.Body) throw new Error("SQS message has empty Body.");
  const parsed = JSON.parse(message.Body) as Partial<JobApplicationMessage>;
  return validateApplicationMessage(parsed);
}

export function validateApplicationMessage(
  value: Partial<JobApplicationMessage>,
): JobApplicationMessage {
  const errors: string[] = [];
  if (value.type !== undefined && value.type !== "job_application") {
    errors.push("type must be job_application");
  }
  if (!value.id || typeof value.id !== "string") errors.push("id is required");
  if (!value.jobId || typeof value.jobId !== "string") {
    errors.push("jobId is required");
  }
  if (!value.contactEmail || typeof value.contactEmail !== "string") {
    errors.push("contactEmail is required");
  }
  if (!value.subject || typeof value.subject !== "string") {
    errors.push("subject is required");
  }
  if (!value.coverLetter || typeof value.coverLetter !== "string") {
    errors.push("coverLetter is required");
  }
  if (!value.job || typeof value.job !== "object") {
    errors.push("job is required");
  }
  if (!value.coverLetterLanguage) {
    errors.push("coverLetterLanguage is required");
  }

  if (errors.length) {
    throw new Error(
      `Invalid job application SQS message: ${errors.join("; ")}`,
    );
  }
  return {
    type: "job_application",
    id: value.id!,
    jobId: value.jobId!,
    job: value.job!,
    contactEmail: value.contactEmail!,
    recipientEmail: value.recipientEmail,
    subject: value.subject!,
    coverLetter: value.coverLetter!,
    coverLetterLanguage: value.coverLetterLanguage!,
    jobLanguage: value.jobLanguage,
    matchScore: value.matchScore,
    matchReasons: value.matchReasons,
    createdAt: value.createdAt ?? new Date().toISOString(),
  };
}
