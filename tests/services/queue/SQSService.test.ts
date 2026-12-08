import { assertEquals, assertThrows } from "jsr:@std/assert";
import {
  type JobApplicationMessage,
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
