import { addDays, format } from "date-fns";
import { generateNKeysBetween } from "fractional-indexing-jittered";

const timelineTitles: Record<string, string[]> = {
  "c-inbox": [
    "Pay the electricity bill",
    "Book a dentist appointment",
    "Renew the car insurance",
    "Call mom",
  ],
  "c-prod-be": [
    "Add rate limiting to the public API",
    "Review the payments service PR",
    "Fix flaky webhook retries",
    "Profile the search endpoint",
  ],
  "c-prod-fe": [
    "Polish empty states on the dashboard",
    "Fix date picker keyboard navigation",
    "Review the onboarding redesign PR",
  ],
  "c-prod-mobile": [
    "Test offline mode on Android",
    "Ship the iOS beta build",
    "Fix push notification deep links",
  ],
  "c-design-comp": [
    "Design the new settings page",
    "Review button states with engineering",
    "Update the icon set",
  ],
  "c-design-tok": [
    "Audit color contrast in dark mode",
    "Sync spacing tokens with Figma",
  ],
  "c-mkt-content": [
    "Draft the weekly newsletter",
    "Write a customer story",
    "Edit the launch blog post",
  ],
  "c-mkt-seo": [
    "Check search console for crawl errors",
    "Refresh meta descriptions on the pricing page",
  ],
  "c-infra-ci": [
    "Speed up the integration test job",
    "Rotate deploy keys",
    "Clean up stale preview environments",
  ],
  "c-infra-cloud": [
    "Review the monthly cloud bill",
    "Patch the staging cluster",
    "Test database restore from backup",
  ],
  "c-cs-support": [
    "Clear the support queue",
    "Call back the enterprise customer",
    "Triage bug reports from support",
  ],
  "c-cs-docs": [
    "Update the getting-started guide",
    "Record a short how-to video",
  ],
  "c-gr-books": ["Read 30 pages", "Write notes on the last chapter"],
  "c-gr-courses": [
    "Finish a lesson of the Rust course",
    "Practice system design questions",
  ],
  "c-h-workout": [
    "Morning run 5 km",
    "Gym: upper body",
    "Yoga session",
    "Long bike ride",
  ],
  "c-h-nutrition": ["Meal prep for the week", "Buy groceries"],
  "c-side-mvp": [
    "Build the sign-up flow",
    "Hook up Stripe checkout",
    "Write landing page copy",
  ],
  "c-side-launch": [
    "Post a build-in-public update",
    "Collect feedback from beta users",
  ],
  "c-fin-budget": [
    "Categorize last week's expenses",
    "Send invoices to clients",
  ],
  "c-fin-invest": [
    "Rebalance the portfolio",
    "Review the pension contributions",
  ],
  "c-lc-contracts": [
    "Sign the vendor NDA",
    "Review the partner agreement draft",
  ],
  "c-lc-comp": [
    "Complete the quarterly GDPR checklist",
    "Update the data processing register",
  ],
  "c-rd-research": [
    "Read the paper on CRDT compaction",
    "Summarize findings for the team",
  ],
  "c-rd-exp": ["Run the caching experiment", "Analyze A/B test results"],
  "c-hr-hiring": [
    "Interview a frontend candidate",
    "Review take-home assignments",
    "Write the job post for a designer",
  ],
  "c-hr-culture": [
    "Plan the team lunch",
    "Run 1:1s",
    "Send kudos for the release",
  ],
  "c-sa-pipeline": [
    "Update the CRM pipeline",
    "Prepare the demo for a prospect",
  ],
  "c-sa-outreach": [
    "Send follow-up emails to leads",
    "Reach out to 10 new prospects",
  ],
  "c-da-dash": [
    "Fix the retention dashboard",
    "Add a churn chart to the weekly report",
  ],
  "c-da-quality": [
    "Investigate missing events in analytics",
    "Deduplicate customer records",
  ],
  "c-sec-vuln": [
    "Patch dependencies with known CVEs",
    "Review the pentest report",
  ],
  "c-sec-policy": [
    "Review access permissions",
    "Run the phishing awareness quiz",
  ],
  "c-comm-social": [
    "Schedule posts for the week",
    "Reply to comments on the launch thread",
  ],
  "c-comm-engage": ["Host the community call", "Answer questions in the forum"],
  "c-ev-sponsor": [
    "Confirm booth details for the conference",
    "Order swag for the meetup",
  ],
  "c-ev-speak": ["Rehearse the conference talk", "Submit a talk proposal"],
  "c-pa-bd": [
    "Prepare the partnership pitch deck",
    "Sync with the reseller team",
  ],
  "c-pa-int": ["Test the Slack integration", "Review the Zapier app listing"],
  "c-st-roadmap": [
    "Weekly planning",
    "Groom the backlog",
    "Review OKR progress",
  ],
  "c-st-research": [
    "Interview a churned customer",
    "Review competitor release notes",
  ],
};

const titlePool = Object.entries(timelineTitles).flatMap(
  ([sectionId, titles]) => titles.map((title) => ({ sectionId, title })),
);

// Deterministic per day offset, so the demo looks the same on every load.
const dayRandom = (offset: number) => {
  let x = Math.imul(offset + 1000, 0x9e3779b1) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 2 ** 32;
};

// Fills the timeline from `days` before to `days` after today with 1-10
// tasks a day: done in the past, todo from today on. Skips dates in `skip`.
export function generateTimelineTasks({
  today,
  days,
  skip,
  now,
  afterOrderToken,
}: {
  today: Date;
  days: number;
  skip: Set<string>;
  now: number;
  afterOrderToken: string;
}) {
  const plan: { date: Date; offset: number; count: number }[] = [];
  for (let offset = -days; offset <= days; offset++) {
    const date = addDays(today, offset);
    if (skip.has(format(date, "yyyy-MM-dd"))) continue;
    plan.push({
      date,
      offset,
      count: 1 + Math.floor(dayRandom(offset) * 10),
    });
  }

  const total = plan.reduce((sum, day) => sum + day.count, 0);
  const taskKeys = generateNKeysBetween(afterOrderToken, null, total);
  const entryKeys = generateNKeysBetween(null, null, 10);

  const tasks = [];
  const dailyLists = [];
  const dailyEntries = [];
  let n = 0;
  for (const { date, offset, count } of plan) {
    const dateKey = format(date, "yyyy-MM-dd");
    const listId = `list-tl-${dateKey}`;
    const dayStart = new Date(date).setHours(9, 0, 0, 0);
    const done = offset < 0;
    dailyLists.push({ id: listId, date: dateKey });

    const start = Math.floor(dayRandom(offset + 7919) * titlePool.length);
    for (let pos = 0; pos < count; pos++) {
      const { sectionId, title } =
        titlePool[(start + pos * 13) % titlePool.length]!;
      const id = `tk-tl-${dateKey}-${pos}`;
      const createdAt = Math.min(now, dayStart) - 86_400_000 * 3;
      tasks.push({
        id,
        title,
        state: done ? ("done" as const) : ("todo" as const),
        projectSectionId: sectionId,
        orderToken: taskKeys[n++]!,
        lastToggledAt: done ? dayStart + pos * 1_800_000 : 0,
        createdAt,
        templateId: null,
        templateDate: null,
        content: "",
      });
      dailyEntries.push({
        id: `entry-tl-${dateKey}-${pos}`,
        taskId: id,
        orderToken: entryKeys[pos]!,
        listId,
        createdAt,
      });
    }
  }

  return { tasks, dailyLists, dailyEntries };
}
