import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// Prompts are user-picked starting points. Each names the tools to use and
// keeps writes to one batched call per step, after the user agrees.
const confirm =
  "Show the plan as a short list and ask me before changing anything. Then apply every change of a step in one call per tool.";

const prompts: {
  name: string;
  title: string;
  description: string;
  args?: Record<string, string>;
  text: (args: Record<string, string | undefined>) => string;
}[] = [
  {
    name: "plan_day",
    title: "Plan my day",
    description: "Lay out a day from meetings, scheduled and overdue tasks.",
    args: { date: "Date to plan, YYYY-MM-DD; today when empty" },
    text: ({ date }) =>
      `Plan ${date || "today"} for me. Read get_agenda for that day with my time zone, overdue tasks, the stash and calendar events. Fit the tasks around the meetings, flag what won't fit, and suggest what to move to another day or drop. Use schedule_tasks to set dates and times and reorder_items (in: "day") for the order. ${confirm}`,
  },
  {
    name: "plan_week",
    title: "Plan my week",
    description: "Spread tasks over the next seven days around meetings.",
    args: { from: "First day, YYYY-MM-DD; today when empty" },
    text: ({ from }) =>
      `Plan the seven days starting ${from || "today"}. Read get_agenda for the range with my time zone, then list_projects and get_project for projects with open work. Balance the days around my meetings, put must-do (red) tasks first, and leave room on busy days. Apply with schedule_tasks. ${confirm}`,
  },
  {
    name: "weekly_review",
    title: "Weekly review",
    description: "Look back at the week and clean up what's stale.",
    text: () =>
      `Run my weekly review. Read get_agenda for the past seven days with includeDone, overdue tasks and the stash, and list_projects. Summarize what got done, then go through overdue tasks, the inbox and the stash: for each, suggest rescheduling (schedule_tasks), moving (move_items), turning into a note (convert_items) or deleting (delete_items, which can be undone with restore_trash). ${confirm}`,
  },
  {
    name: "triage_inbox",
    title: "Triage my inbox",
    description: "Sort inbox items into projects and dates.",
    text: () =>
      `Triage my inbox. Read list_projects, then get_project for the inbox. For each item, suggest a section to move it to, a date if it's time-bound, or that it becomes a note. Apply with one move_items and one schedule_tasks call. ${confirm}`,
  },
  {
    name: "break_down_task",
    title: "Break down a task",
    description: "Split a task into checklist steps.",
    args: { taskId: "The task's ID" },
    text: ({ taskId }) =>
      `Break down task ${taskId ?? ""} into concrete steps. Read it with get_items, then propose a checklist of 3 to 8 small steps, each startable on its own. Add them with one add_checklist_items call. If it's really several tasks, suggest create_tasks instead. ${confirm}`,
  },
  {
    name: "brainstorm_mindmap",
    title: "Brainstorm a mindmap",
    description: "Turn a topic into a mindmap of ideas.",
    args: { topic: "What to brainstorm" },
    text: ({ topic }) =>
      `Brainstorm "${topic ?? ""}" as a mindmap. Propose 3 to 6 main branches with a few ideas under each, and search for my existing tasks and notes that belong on it. Create it with one create_mindmap call, nesting the topics and placing found items by taskId or noteId. ${confirm}`,
  },
];

export function registerPrompts(server: McpServer) {
  for (const prompt of prompts) {
    const argsSchema = Object.fromEntries(
      Object.entries(prompt.args ?? {}).map(([name, description]) => [
        name,
        name === "taskId" || name === "topic"
          ? z.string().describe(description)
          : z.string().optional().describe(description),
      ]),
    );
    server.registerPrompt(
      prompt.name,
      { title: prompt.title, description: prompt.description, argsSchema },
      (args: Record<string, string | undefined>) => ({
        messages: [
          {
            role: "user",
            content: { type: "text", text: prompt.text(args) },
          },
        ],
      }),
    );
  }
}
