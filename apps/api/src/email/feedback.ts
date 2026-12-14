import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { EmailSender } from "./service";

export interface FeedbackService {
  send(from: { userId: string; email: string }, message: string): Promise<void>;
}

export function parseFeedbackEmail(env: { WBD_FEEDBACK_EMAIL?: string }) {
  const to = env.WBD_FEEDBACK_EMAIL?.trim();
  return to ? z.email().parse(to) : null;
}

export function createFeedbackService(
  sender: EmailSender,
  { from, to }: { from: string; to: string },
): FeedbackService {
  return {
    async send(user, message) {
      await sender.send(
        {
          from,
          to,
          replyTo: user.email,
          subject: `Feedback from ${user.email}`,
          text: `${message}\n\nUser ID: ${user.userId}`,
        },
        `feedback-${randomUUID()}`,
      );
    },
  };
}
