import { assertEquals, assertRejects, assertThrows } from "jsr:@std/assert";
import { PurgeQueueCommand } from "npm:@aws-sdk/client-sqs";
import {
  type JobApplicationMessage,
  SQSService,
  validateApplicationMessage,
} from "../../../src/services/queue/SQSService.ts";

const valid: JobApplicationMessage = {
  type: "job_application",
  id: "app-1",
  jobId: "job-1",
  job: {
    id: "job-1",
    source: "test",
    title: "Developer",
    description: "...",
    url: "https://example.com",
  },
  contactEmail: "hr@company.com",
  subject: "Application",
  coverLetter: "Hello...",
  coverLetterLanguage: "English",
  createdAt: new Date().toISOString(),
};

Deno.test("validates application messages", () => {
  assertEquals(validateApplicationMessage(valid).id, "app-1");
});

Deno.test("rejects invalid application messages", () => {
  assertThrows(() =>
    validateApplicationMessage({ ...valid, contactEmail: "" })
  );
  assertThrows(() => validateApplicationMessage({ ...valid, coverLetter: "" }));
});

Deno.test("purgeQueue sends PurgeQueueCommand with the queue URL", async () => {
  // Arrange
  const queueUrl = "https://sqs.us-east-1.amazonaws.com/123/find-job-vdanviel";
  const sent: PurgeQueueCommand[] = [];
  const service = new SQSService("us-east-1");
  (service as { client: unknown }).client = {
    send: async (command: PurgeQueueCommand) => {
      sent.push(command);
      return {};
    },
    destroy: () => undefined,
  };

  // Act
  await service.purgeQueue(queueUrl);

  // Assert
  assertEquals(sent.length, 1);
  assertEquals(sent[0].input, { QueueUrl: queueUrl });
});

Deno.test("purgeQueue rejects an empty queue URL", async () => {
  // Arrange
  const service = new SQSService("us-east-1");

  // Act + Assert
  await assertRejects(
    () => service.purgeQueue(""),
    "SQS_QUEUE_URL is required",
  );
});
