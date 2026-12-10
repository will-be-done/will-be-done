import { format, startOfWeek, addDays, subWeeks } from "date-fns";
import { generateNKeysBetween } from "fractional-indexing-jittered";
import { selectFrom, upsert, v } from "@will-be-done/hyperdb";
import {
  type Backup,
  attachmentBackgroundType,
  mindmapBackgroundParentId,
  presetBackgroundAttachmentId,
  presetBackgrounds,
  projectBackgroundParentId,
  spaceMigrationsTable,
} from "@will-be-done/slices/space";
import { action, selector } from "@/store/builders";
import { generateTimelineTasks } from "./demoTimelineTasks";

const demoGenerationId = "demo-data-generated";
const demoMaxAgeMs = 3 * 24 * 60 * 60 * 1000;

// The demo timeline is relative to today, so an old demo drifts out of range.
export const isDemoStale = (generatedAt: number | undefined, now: number) =>
  generatedAt === undefined || now - generatedAt > demoMaxAgeMs;

export const demoGeneration = selector({
  name: "demoGeneration",
  args: {},
  handler: function* demoGeneration() {
    return yield* selectFrom(spaceMigrationsTable, "byId")
      .where((q) => q.eq("id", demoGenerationId))
      .firstOr(null);
  },
});

export const markDemoGenerated = action({
  name: "markDemoGenerated",
  args: { at: v.number() },
  handler: function* markDemoGenerated({ at }) {
    yield* upsert(spaceMigrationsTable, [
      { id: demoGenerationId, appliedAt: at },
    ]);
  },
});

const dmy = (date: Date) => format(date, "yyyy-MM-dd");

// 60 evenly-spaced fractional-index keys — enough for all orderings.
const K = generateNKeysBetween(null, null, 60);

const demoTaskSchedule: Record<
  string,
  { time: string; durationMinutes: number }
> = {
  "tk-be-1": { time: "09:00", durationMinutes: 120 },
  "tk-dc-2": { time: "09:30", durationMinutes: 60 },
  "tk-mc-1": { time: "13:00", durationMinutes: 90 },
  "tk-hw-2": { time: "18:00", durationMinutes: 60 },
  "tk-fe-1": { time: "09:00", durationMinutes: 60 },
  "tk-ci-1": { time: "10:30", durationMinutes: 90 },
  "tk-gc-1": { time: "19:00", durationMinutes: 45 },
  "tk-cs-1": { time: "09:00", durationMinutes: 45 },
  "tk-mob-1": { time: "10:00", durationMinutes: 120 },
  "tk-cloud-1": { time: "14:00", durationMinutes: 90 },
  "tk-dc-3": { time: "09:00", durationMinutes: 60 },
  "tk-fe-3": { time: "10:30", durationMinutes: 120 },
  "tk-mc-2": { time: "14:00", durationMinutes: 90 },
  "tk-sa-2": { time: "09:00", durationMinutes: 60 },
  "tk-be-3": { time: "10:30", durationMinutes: 90 },
  "tk-gc-2": { time: "16:00", durationMinutes: 45 },
  "tk-hw-1": { time: "08:00", durationMinutes: 45 },
  "tk-dc-4": { time: "11:00", durationMinutes: 60 },
  "tk-hn-2": { time: "10:00", durationMinutes: 30 },
  "tk-gr-1": { time: "17:00", durationMinutes: 60 },
};

// A mindmap branch: a topic, or a node linking a demo task or note.
type DemoBranch = {
  title?: string;
  taskId?: string;
  noteId?: string;
  collapsed?: boolean;
  children?: DemoBranch[];
  // Floating topics only: where the topic is centered.
  at?: { x: number; y: number };
};

type DemoMindmap = {
  id: string;
  title: string;
  right: DemoBranch[];
  left: DemoBranch[];
  floating?: DemoBranch[];
};

const demoMindmaps: DemoMindmap[] = [
  {
    id: "mm-q2-launch",
    title: "Q2 launch",
    right: [
      {
        title: "Product",
        children: [
          { noteId: "nt-launch-checklist" },
          { taskId: "tk-st-3" },
          { taskId: "tk-st-5" },
          {
            title: "Performance",
            children: [{ taskId: "tk-fe-4" }, { taskId: "tk-be-3" }],
          },
        ],
      },
      {
        title: "Marketing",
        children: [
          { taskId: "tk-mc-2" },
          { taskId: "tk-mc-3" },
          { taskId: "tk-seo-1" },
        ],
      },
    ],
    left: [
      {
        title: "Quality",
        children: [
          { taskId: "tk-ci-1" },
          { taskId: "tk-dc-4" },
          { taskId: "tk-se-3" },
        ],
      },
      {
        title: "Risks",
        children: [
          { title: "Sync edge cases", children: [{ taskId: "tk-ov-3" }] },
          { title: "Mobile stability", children: [{ taskId: "tk-mob-1" }] },
        ],
      },
    ],
    floating: [
      {
        title: "Open questions",
        at: { x: 520, y: -260 },
        children: [
          { title: "Which pricing tiers?" },
          { title: "How big is the beta cohort?" },
        ],
      },
    ],
  },
  {
    id: "mm-personal-growth",
    title: "Personal growth",
    right: [
      {
        title: "Health",
        children: [
          { taskId: "tk-hw-2" },
          { taskId: "tk-hw-3" },
          { taskId: "tk-hn-1" },
        ],
      },
      {
        title: "Learning",
        children: [
          { taskId: "tk-gc-1" },
          { taskId: "tk-gc-2" },
          {
            title: "Books",
            children: [
              { noteId: "nt-reading-list" },
              { taskId: "tk-gr-1" },
              { taskId: "tk-gr-2" },
            ],
          },
        ],
      },
    ],
    left: [
      {
        title: "Finance",
        children: [{ taskId: "tk-fin-1" }, { taskId: "tk-fin-3" }],
      },
      {
        title: "Someday",
        collapsed: true,
        children: [
          { title: "Learn Rust" },
          { title: "Run a half marathon" },
          { title: "Write every week" },
        ],
      },
    ],
  },
  {
    id: "mm-indie-launch",
    title: "Indie app launch",
    right: [
      {
        title: "MVP",
        children: [
          { taskId: "tk-sm-1" },
          { taskId: "tk-sm-2" },
          { taskId: "tk-sm-3" },
        ],
      },
      {
        title: "Launch",
        children: [{ taskId: "tk-sl-1" }, { taskId: "tk-sl-2" }],
      },
    ],
    left: [
      {
        title: "Growth ideas",
        children: [
          { title: "Referral program" },
          { title: "Template gallery" },
        ],
      },
    ],
  },
];

// Mindmap rows for the backup: each map's center topic is the node whose ID
// is the map's, and main branches name it as their parent.
function demoMindmapRows(createdAt: number) {
  const mindmaps: NonNullable<Backup["mindmaps"]> = [];
  const mindmapNodes: NonNullable<Backup["mindmapNodes"]> = [];
  demoMindmaps.forEach((map, mapIndex) => {
    mindmaps.push({
      id: map.id,
      title: map.title,
      orderToken: K[mapIndex]!,
      createdAt,
    });
    mindmapNodes.push({
      id: map.id,
      mindmapId: map.id,
      parentId: null,
      orderToken: "a0",
      side: "right",
      taskId: null,
      title: map.title,
      collapsed: false,
      createdAt,
    });
    let count = 0;
    const add = (
      branches: DemoBranch[],
      parentId: string | null,
      side: "left" | "right",
      offset = 0,
    ) =>
      branches.forEach((branch, i) => {
        const id = `${map.id}-${++count}`;
        mindmapNodes.push({
          id,
          mindmapId: map.id,
          parentId,
          ...branch.at,
          orderToken: K[offset + i]!,
          side,
          taskId: branch.taskId ?? null,
          ...(branch.noteId ? { noteId: branch.noteId } : {}),
          title: branch.taskId || branch.noteId ? "" : (branch.title ?? ""),
          collapsed: branch.collapsed ?? false,
          createdAt,
        });
        add(branch.children ?? [], id, side);
      });
    // Main branches of both sides share one sibling order.
    add(map.right, map.id, "right");
    add(map.left, map.id, "left", map.right.length);
    add(map.floating ?? [], null, "right");
  });
  return { mindmaps, mindmapNodes };
}

export function generateDemoBackup(): Backup {
  const base = Date.now();
  const t = (offsetMs: number) => base - offsetMs;

  const today = new Date();
  const weekStart = startOfWeek(today, { weekStartsOn: 1 }); // Monday
  const days = [0, 1, 2, 3, 4, 5, 6].map((n) => addDays(weekStart, n));
  const prevWeekStart = subWeeks(weekStart, 1);
  const prevWeekDays = [0, 1, 2, 3, 4, 5, 6].map((n) =>
    addDays(prevWeekStart, n),
  );

  // ── Projects ────────────────────────────────────────────────────────────────
  const projects = [
    {
      id: "p-inbox",
      title: "Inbox",
      icon: "📥",
      isInbox: true,
      orderToken: K[0],
      createdAt: t(9_000_000),
    },
    {
      id: "p-product",
      title: "Product Development",
      icon: "💻",
      isInbox: false,
      orderToken: K[1],
      createdAt: t(8_900_000),
    },
    {
      id: "p-design",
      title: "Design System",
      icon: "🎨",
      isInbox: false,
      orderToken: K[2],
      createdAt: t(8_800_000),
    },
    {
      id: "p-marketing",
      title: "Marketing",
      icon: "📢",
      isInbox: false,
      orderToken: K[3],
      createdAt: t(8_700_000),
    },
    {
      id: "p-infra",
      title: "Infrastructure",
      icon: "⚙️",
      isInbox: false,
      orderToken: K[4],
      createdAt: t(8_600_000),
    },
    {
      id: "p-success",
      title: "Customer Success",
      icon: "🤝",
      isInbox: false,
      orderToken: K[5],
      createdAt: t(8_500_000),
    },
    {
      id: "p-growth",
      title: "Personal Growth",
      icon: "🌱",
      isInbox: false,
      orderToken: K[6],
      createdAt: t(8_400_000),
    },
    {
      id: "p-health",
      title: "Health & Fitness",
      icon: "💪",
      isInbox: false,
      orderToken: K[7],
      createdAt: t(8_300_000),
    },
    {
      id: "p-side",
      title: "Side Project",
      icon: "🚀",
      isInbox: false,
      orderToken: K[8],
      createdAt: t(8_200_000),
    },
    {
      id: "p-finance",
      title: "Finance",
      icon: "💰",
      isInbox: false,
      orderToken: K[9],
      createdAt: t(8_100_000),
    },
    {
      id: "p-legal",
      title: "Legal & Compliance",
      icon: "⚖️",
      isInbox: false,
      orderToken: K[10],
      createdAt: t(8_000_000),
    },
    {
      id: "p-rd",
      title: "Research & Dev",
      icon: "🔬",
      isInbox: false,
      orderToken: K[11],
      createdAt: t(7_900_000),
    },
    {
      id: "p-hr",
      title: "People & HR",
      icon: "👥",
      isInbox: false,
      orderToken: K[12],
      createdAt: t(7_800_000),
    },
    {
      id: "p-sales",
      title: "Sales",
      icon: "💼",
      isInbox: false,
      orderToken: K[13],
      createdAt: t(7_700_000),
    },
    {
      id: "p-data",
      title: "Data & Analytics",
      icon: "📊",
      isInbox: false,
      orderToken: K[14],
      createdAt: t(7_600_000),
    },
    {
      id: "p-security",
      title: "Security",
      icon: "🛡️",
      isInbox: false,
      orderToken: K[15],
      createdAt: t(7_500_000),
    },
    {
      id: "p-community",
      title: "Community",
      icon: "🌐",
      isInbox: false,
      orderToken: K[16],
      createdAt: t(7_400_000),
    },
    {
      id: "p-events",
      title: "Events",
      icon: "🎤",
      isInbox: false,
      orderToken: K[17],
      createdAt: t(7_300_000),
    },
    {
      id: "p-partners",
      title: "Partnerships",
      icon: "🔗",
      isInbox: false,
      orderToken: K[18],
      createdAt: t(7_200_000),
    },
    {
      id: "p-strategy",
      title: "Product Strategy",
      icon: "🗺️",
      isInbox: false,
      orderToken: K[19],
      createdAt: t(7_100_000),
    },
  ];

  // ── Sections ──────────────────────────────────────────────────────────────
  // orderToken only needs to be unique within a project; reuse K[0]/K[1]/K[2].
  const projectSections = [
    {
      id: "c-inbox",
      title: "Miscellaneous",
      projectId: "p-inbox",
      orderToken: K[0],
      createdAt: t(7_000_000),
    },
    {
      id: "c-prod-be",
      title: "Backend",
      projectId: "p-product",
      orderToken: K[0],
      createdAt: t(6_990_000),
    },
    {
      id: "c-prod-fe",
      title: "Frontend",
      projectId: "p-product",
      orderToken: K[1],
      createdAt: t(6_980_000),
    },
    {
      id: "c-prod-mobile",
      title: "Mobile",
      projectId: "p-product",
      orderToken: K[2],
      createdAt: t(6_970_000),
    },
    {
      id: "c-design-comp",
      title: "Components",
      projectId: "p-design",
      orderToken: K[0],
      createdAt: t(6_960_000),
    },
    {
      id: "c-design-tok",
      title: "Design Tokens",
      projectId: "p-design",
      orderToken: K[1],
      createdAt: t(6_950_000),
    },
    {
      id: "c-mkt-content",
      title: "Content",
      projectId: "p-marketing",
      orderToken: K[0],
      createdAt: t(6_940_000),
    },
    {
      id: "c-mkt-seo",
      title: "SEO",
      projectId: "p-marketing",
      orderToken: K[1],
      createdAt: t(6_930_000),
    },
    {
      id: "c-infra-ci",
      title: "CI/CD",
      projectId: "p-infra",
      orderToken: K[0],
      createdAt: t(6_920_000),
    },
    {
      id: "c-infra-cloud",
      title: "Cloud",
      projectId: "p-infra",
      orderToken: K[1],
      createdAt: t(6_910_000),
    },
    {
      id: "c-cs-support",
      title: "Support",
      projectId: "p-success",
      orderToken: K[0],
      createdAt: t(6_900_000),
    },
    {
      id: "c-cs-docs",
      title: "Documentation",
      projectId: "p-success",
      orderToken: K[1],
      createdAt: t(6_890_000),
    },
    {
      id: "c-gr-books",
      title: "Reading",
      projectId: "p-growth",
      orderToken: K[0],
      createdAt: t(6_880_000),
    },
    {
      id: "c-gr-courses",
      title: "Courses",
      projectId: "p-growth",
      orderToken: K[1],
      createdAt: t(6_870_000),
    },
    {
      id: "c-h-workout",
      title: "Workout",
      projectId: "p-health",
      orderToken: K[0],
      createdAt: t(6_860_000),
    },
    {
      id: "c-h-nutrition",
      title: "Nutrition",
      projectId: "p-health",
      orderToken: K[1],
      createdAt: t(6_850_000),
    },
    {
      id: "c-side-mvp",
      title: "MVP",
      projectId: "p-side",
      orderToken: K[0],
      createdAt: t(6_840_000),
    },
    {
      id: "c-side-launch",
      title: "Launch",
      projectId: "p-side",
      orderToken: K[1],
      createdAt: t(6_830_000),
    },
    {
      id: "c-fin-budget",
      title: "Budget",
      projectId: "p-finance",
      orderToken: K[0],
      createdAt: t(6_820_000),
    },
    {
      id: "c-fin-invest",
      title: "Investments",
      projectId: "p-finance",
      orderToken: K[1],
      createdAt: t(6_810_000),
    },
    {
      id: "c-lc-contracts",
      title: "Contracts",
      projectId: "p-legal",
      orderToken: K[0],
      createdAt: t(6_800_000),
    },
    {
      id: "c-lc-comp",
      title: "Compliance",
      projectId: "p-legal",
      orderToken: K[1],
      createdAt: t(6_790_000),
    },
    {
      id: "c-rd-research",
      title: "Research",
      projectId: "p-rd",
      orderToken: K[0],
      createdAt: t(6_780_000),
    },
    {
      id: "c-rd-exp",
      title: "Experiments",
      projectId: "p-rd",
      orderToken: K[1],
      createdAt: t(6_770_000),
    },
    {
      id: "c-hr-hiring",
      title: "Hiring",
      projectId: "p-hr",
      orderToken: K[0],
      createdAt: t(6_760_000),
    },
    {
      id: "c-hr-culture",
      title: "Culture",
      projectId: "p-hr",
      orderToken: K[1],
      createdAt: t(6_750_000),
    },
    {
      id: "c-sa-pipeline",
      title: "Pipeline",
      projectId: "p-sales",
      orderToken: K[0],
      createdAt: t(6_740_000),
    },
    {
      id: "c-sa-outreach",
      title: "Outreach",
      projectId: "p-sales",
      orderToken: K[1],
      createdAt: t(6_730_000),
    },
    {
      id: "c-da-dash",
      title: "Dashboards",
      projectId: "p-data",
      orderToken: K[0],
      createdAt: t(6_720_000),
    },
    {
      id: "c-da-quality",
      title: "Data Quality",
      projectId: "p-data",
      orderToken: K[1],
      createdAt: t(6_710_000),
    },
    {
      id: "c-sec-vuln",
      title: "Vulnerabilities",
      projectId: "p-security",
      orderToken: K[0],
      createdAt: t(6_700_000),
    },
    {
      id: "c-sec-policy",
      title: "Policies",
      projectId: "p-security",
      orderToken: K[1],
      createdAt: t(6_690_000),
    },
    {
      id: "c-comm-social",
      title: "Social",
      projectId: "p-community",
      orderToken: K[0],
      createdAt: t(6_680_000),
    },
    {
      id: "c-comm-engage",
      title: "Engagement",
      projectId: "p-community",
      orderToken: K[1],
      createdAt: t(6_670_000),
    },
    {
      id: "c-ev-sponsor",
      title: "Sponsorships",
      projectId: "p-events",
      orderToken: K[0],
      createdAt: t(6_660_000),
    },
    {
      id: "c-ev-speak",
      title: "Speaking",
      projectId: "p-events",
      orderToken: K[1],
      createdAt: t(6_650_000),
    },
    {
      id: "c-pa-bd",
      title: "Business Dev",
      projectId: "p-partners",
      orderToken: K[0],
      createdAt: t(6_640_000),
    },
    {
      id: "c-pa-int",
      title: "Integrations",
      projectId: "p-partners",
      orderToken: K[1],
      createdAt: t(6_630_000),
    },
    {
      id: "c-st-roadmap",
      title: "Roadmap",
      projectId: "p-strategy",
      orderToken: K[0],
      createdAt: t(6_620_000),
    },
    {
      id: "c-st-research",
      title: "Research",
      projectId: "p-strategy",
      orderToken: K[1],
      createdAt: t(6_610_000),
    },
  ];

  // ── Tasks ────────────────────────────────────────────────────────────────────
  // Each projected task must appear on at most one daily list.
  const tasks = [
    // Inbox
    {
      id: "tk-inbox-1",
      title: "Follow up with Alex about Q2 budget",
      sectionId: "c-inbox",
      done: false,
    },
    {
      id: "tk-inbox-2",
      title: "Schedule team retrospective",
      sectionId: "c-inbox",
      done: false,
    },
    {
      id: "tk-inbox-3",
      title: "Reply to legal team about contract",
      sectionId: "c-inbox",
      done: false,
    },

    // Product – Backend
    {
      id: "tk-be-1",
      title: "Implement JWT refresh token rotation",
      sectionId: "c-prod-be",
      done: false,
    },
    {
      id: "tk-be-2",
      title: "Optimise slow database queries",
      sectionId: "c-prod-be",
      done: true,
    },
    {
      id: "tk-be-3",
      title: "Add rate limiting to public API",
      sectionId: "c-prod-be",
      done: false,
    },
    {
      id: "tk-be-4",
      title: "Write migration for user preferences table",
      sectionId: "c-prod-be",
      done: false,
    },

    // Product – Frontend
    {
      id: "tk-fe-1",
      title: "Fix keyboard navigation in task list",
      sectionId: "c-prod-fe",
      done: false,
    },
    {
      id: "tk-fe-2",
      title: "Add empty-state illustration to projects page",
      sectionId: "c-prod-fe",
      done: true,
    },
    {
      id: "tk-fe-3",
      title: "Implement drag-and-drop reorder for tasks",
      sectionId: "c-prod-fe",
      done: false,
    },
    {
      id: "tk-fe-4",
      title: "Reduce initial bundle size",
      sectionId: "c-prod-fe",
      done: false,
    },

    // Product – Mobile
    {
      id: "tk-mob-1",
      title: "Investigate crash on iOS 17.4",
      sectionId: "c-prod-mobile",
      done: false,
    },
    {
      id: "tk-mob-2",
      title: "Push notification deep-link handling",
      sectionId: "c-prod-mobile",
      done: false,
    },

    // Design – Components
    {
      id: "tk-dc-1",
      title: "Build reusable Button component variants",
      sectionId: "c-design-comp",
      done: true,
    },
    {
      id: "tk-dc-2",
      title: "Document Modal component usage",
      sectionId: "c-design-comp",
      done: false,
    },
    {
      id: "tk-dc-3",
      title: "Create Badge and Tag components",
      sectionId: "c-design-comp",
      done: false,
    },
    {
      id: "tk-dc-4",
      title: "Audit accessibility on form inputs",
      sectionId: "c-design-comp",
      done: false,
    },

    // Design – Tokens
    {
      id: "tk-dt-1",
      title: "Finalise dark-mode colour tokens",
      sectionId: "c-design-tok",
      done: false,
    },
    {
      id: "tk-dt-2",
      title: "Export tokens to CSS variables",
      sectionId: "c-design-tok",
      done: true,
    },

    // Marketing – Content
    {
      id: "tk-mc-1",
      title: 'Write blog post: "5 ways to beat procrastination"',
      sectionId: "c-mkt-content",
      done: false,
    },
    {
      id: "tk-mc-2",
      title: "Record product demo video",
      sectionId: "c-mkt-content",
      done: false,
    },
    {
      id: "tk-mc-3",
      title: "Prepare Q2 newsletter",
      sectionId: "c-mkt-content",
      done: false,
    },

    // Marketing – SEO
    {
      id: "tk-seo-1",
      title: "Audit meta descriptions on landing pages",
      sectionId: "c-mkt-seo",
      done: false,
    },
    {
      id: "tk-seo-2",
      title: "Add structured data to blog posts",
      sectionId: "c-mkt-seo",
      done: false,
    },

    // Infrastructure – CI/CD
    {
      id: "tk-ci-1",
      title: "Speed up CI pipeline — cache node_modules",
      sectionId: "c-infra-ci",
      done: false,
    },
    {
      id: "tk-ci-2",
      title: "Add smoke tests to deployment workflow",
      sectionId: "c-infra-ci",
      done: true,
    },

    // Infrastructure – Cloud
    {
      id: "tk-cloud-1",
      title: "Set up staging environment on Fly.io",
      sectionId: "c-infra-cloud",
      done: false,
    },
    {
      id: "tk-cloud-2",
      title: "Configure automated database backups",
      sectionId: "c-infra-cloud",
      done: false,
    },

    // Customer Success – Support
    {
      id: "tk-cs-1",
      title: "Respond to priority support tickets",
      sectionId: "c-cs-support",
      done: false,
    },
    {
      id: "tk-cs-2",
      title: "Compile top 10 feature requests from users",
      sectionId: "c-cs-support",
      done: false,
    },

    // Customer Success – Docs
    {
      id: "tk-cd-1",
      title: "Update sync troubleshooting guide",
      sectionId: "c-cs-docs",
      done: false,
    },
    {
      id: "tk-cd-2",
      title: "Write getting-started tutorial",
      sectionId: "c-cs-docs",
      done: false,
    },

    // Growth – Reading
    {
      id: "tk-gr-1",
      title: 'Read "Shape Up" chapters 4–6',
      sectionId: "c-gr-books",
      done: true,
    },
    {
      id: "tk-gr-2",
      title: 'Summarise "The Phoenix Project" notes',
      sectionId: "c-gr-books",
      done: false,
    },

    // Growth – Courses
    {
      id: "tk-gc-1",
      title: "Complete TypeScript advanced generics module",
      sectionId: "c-gr-courses",
      done: false,
    },
    {
      id: "tk-gc-2",
      title: "Watch database indexing lecture",
      sectionId: "c-gr-courses",
      done: false,
    },

    // Health – Workout
    {
      id: "tk-hw-1",
      title: "Morning run — 5 km",
      sectionId: "c-h-workout",
      done: true,
    },
    {
      id: "tk-hw-2",
      title: "Strength training — upper body",
      sectionId: "c-h-workout",
      done: false,
    },
    {
      id: "tk-hw-3",
      title: "Evening yoga session",
      sectionId: "c-h-workout",
      done: false,
    },

    // Health – Nutrition
    {
      id: "tk-hn-1",
      title: "Meal prep for the week",
      sectionId: "c-h-nutrition",
      done: false,
    },
    {
      id: "tk-hn-2",
      title: "Order weekly groceries",
      sectionId: "c-h-nutrition",
      done: true,
    },

    // Side Project – MVP
    {
      id: "tk-sm-1",
      title: "Implement user onboarding flow",
      sectionId: "c-side-mvp",
      done: false,
    },
    {
      id: "tk-sm-2",
      title: "Set up error monitoring with Sentry",
      sectionId: "c-side-mvp",
      done: true,
    },
    {
      id: "tk-sm-3",
      title: "Add Stripe billing integration",
      sectionId: "c-side-mvp",
      done: false,
    },

    // Side Project – Launch
    {
      id: "tk-sl-1",
      title: "Build landing page",
      sectionId: "c-side-launch",
      done: false,
    },
    {
      id: "tk-sl-2",
      title: "Draft Product Hunt launch copy",
      sectionId: "c-side-launch",
      done: false,
    },

    // Finance
    {
      id: "tk-fin-1",
      title: "Review monthly expenses",
      sectionId: "c-fin-budget",
      done: false,
    },
    {
      id: "tk-fin-2",
      title: "Rebalance investment portfolio",
      sectionId: "c-fin-invest",
      done: false,
    },
    {
      id: "tk-fin-3",
      title: "Set up automatic savings transfer",
      sectionId: "c-fin-invest",
      done: false,
    },

    // ── Overdue — planned last week, still not done ──────────────────────────
    {
      id: "tk-ov-1",
      title: "Migrate CI pipeline to GitHub Actions",
      sectionId: "c-infra-ci",
      done: false,
    },
    {
      id: "tk-ov-2",
      title: "Conduct user interviews for onboarding flow",
      sectionId: "c-cs-support",
      done: false,
    },
    {
      id: "tk-ov-3",
      title: "Fix memory leak in background sync worker",
      sectionId: "c-prod-be",
      done: false,
    },
    {
      id: "tk-ov-4",
      title: "Publish accessibility audit report",
      sectionId: "c-design-comp",
      done: false,
    },
    {
      id: "tk-ov-5",
      title: "Set up analytics dashboard",
      sectionId: "c-mkt-content",
      done: false,
    },
    {
      id: "tk-ov-6",
      title: "Negotiate renewal with hosting provider",
      sectionId: "c-fin-budget",
      done: false,
    },
    {
      id: "tk-ov-7",
      title: "Write post-mortem for last week's incident",
      sectionId: "c-infra-cloud",
      done: false,
    },

    // Legal & Compliance
    {
      id: "tk-lc-1",
      title: "Review vendor contracts before renewal deadline",
      sectionId: "c-lc-contracts",
      done: false,
    },
    {
      id: "tk-lc-2",
      title: "Update privacy policy for GDPR compliance",
      sectionId: "c-lc-comp",
      done: false,
    },
    {
      id: "tk-lc-3",
      title: "File trademark application for brand name",
      sectionId: "c-lc-comp",
      done: false,
    },
    {
      id: "tk-lc-4",
      title: "Conduct quarterly compliance audit",
      sectionId: "c-lc-comp",
      done: false,
    },
    {
      id: "tk-lc-5",
      title: "Draft employee NDA templates",
      sectionId: "c-lc-contracts",
      done: false,
    },

    // Research & Dev
    {
      id: "tk-rd-1",
      title: "Literature review on vector database approaches",
      sectionId: "c-rd-research",
      done: false,
    },
    {
      id: "tk-rd-2",
      title: "Prototype real-time collaboration feature",
      sectionId: "c-rd-exp",
      done: true,
    },
    {
      id: "tk-rd-3",
      title: "Evaluate new ML inference frameworks",
      sectionId: "c-rd-research",
      done: false,
    },
    {
      id: "tk-rd-4",
      title: "Write technical RFC for offline-first sync",
      sectionId: "c-rd-exp",
      done: false,
    },
    {
      id: "tk-rd-5",
      title: "Benchmark performance against competing products",
      sectionId: "c-rd-research",
      done: false,
    },

    // People & HR
    {
      id: "tk-hr-1",
      title: "Post senior engineer job listing",
      sectionId: "c-hr-hiring",
      done: false,
    },
    {
      id: "tk-hr-2",
      title: "Schedule quarterly performance reviews",
      sectionId: "c-hr-hiring",
      done: true,
    },
    {
      id: "tk-hr-3",
      title: "Draft onboarding checklist for new hires",
      sectionId: "c-hr-culture",
      done: false,
    },
    {
      id: "tk-hr-4",
      title: "Organise virtual team-building event",
      sectionId: "c-hr-culture",
      done: false,
    },
    {
      id: "tk-hr-5",
      title: "Update company handbook with new policies",
      sectionId: "c-hr-culture",
      done: false,
    },

    // Sales
    {
      id: "tk-sa-1",
      title: "Follow up with enterprise lead at Globex Corp",
      sectionId: "c-sa-pipeline",
      done: false,
    },
    {
      id: "tk-sa-2",
      title: "Prepare live demo for ACME Corp meeting",
      sectionId: "c-sa-pipeline",
      done: false,
    },
    {
      id: "tk-sa-3",
      title: "Update CRM with latest call notes",
      sectionId: "c-sa-pipeline",
      done: false,
    },
    {
      id: "tk-sa-4",
      title: "Create case study from most recent win",
      sectionId: "c-sa-outreach",
      done: true,
    },
    {
      id: "tk-sa-5",
      title: "Build outreach sequence for SMB segment",
      sectionId: "c-sa-outreach",
      done: false,
    },

    // Data & Analytics
    {
      id: "tk-da-1",
      title: "Build revenue attribution dashboard",
      sectionId: "c-da-dash",
      done: false,
    },
    {
      id: "tk-da-2",
      title: "Fix broken funnel tracking in Mixpanel",
      sectionId: "c-da-quality",
      done: false,
    },
    {
      id: "tk-da-3",
      title: "Document internal data dictionary",
      sectionId: "c-da-quality",
      done: false,
    },
    {
      id: "tk-da-4",
      title: "Set up data quality alerting pipeline",
      sectionId: "c-da-dash",
      done: false,
    },
    {
      id: "tk-da-5",
      title: "Migrate event data to new data warehouse",
      sectionId: "c-da-dash",
      done: false,
    },

    // Security
    {
      id: "tk-se-1",
      title: "Rotate all production API keys",
      sectionId: "c-sec-vuln",
      done: false,
    },
    {
      id: "tk-se-2",
      title: "Conduct pen test on authentication endpoints",
      sectionId: "c-sec-vuln",
      done: true,
    },
    {
      id: "tk-se-3",
      title: "Review third-party dependency vulnerabilities",
      sectionId: "c-sec-vuln",
      done: false,
    },
    {
      id: "tk-se-4",
      title: "Write incident response playbook",
      sectionId: "c-sec-policy",
      done: false,
    },
    {
      id: "tk-se-5",
      title: "Implement Content Security Policy headers",
      sectionId: "c-sec-policy",
      done: false,
    },

    // Community
    {
      id: "tk-co-1",
      title: "Write weekly community newsletter digest",
      sectionId: "c-comm-social",
      done: false,
    },
    {
      id: "tk-co-2",
      title: "Moderate Discord and welcome new members",
      sectionId: "c-comm-social",
      done: false,
    },
    {
      id: "tk-co-3",
      title: "Plan virtual AMA session with the team",
      sectionId: "c-comm-engage",
      done: true,
    },
    {
      id: "tk-co-4",
      title: "Gather feedback from top power users",
      sectionId: "c-comm-engage",
      done: false,
    },
    {
      id: "tk-co-5",
      title: "Create community onboarding guide",
      sectionId: "c-comm-engage",
      done: false,
    },

    // Events & Conferences
    {
      id: "tk-ev-1",
      title: "Submit CFP for React Summit 2026",
      sectionId: "c-ev-speak",
      done: false,
    },
    {
      id: "tk-ev-2",
      title: "Prepare conference sponsorship deck",
      sectionId: "c-ev-sponsor",
      done: false,
    },
    {
      id: "tk-ev-3",
      title: "Book venue for annual user meetup",
      sectionId: "c-ev-sponsor",
      done: false,
    },
    {
      id: "tk-ev-4",
      title: "Review past event recordings for highlight reel",
      sectionId: "c-ev-speak",
      done: true,
    },
    {
      id: "tk-ev-5",
      title: "Coordinate speaker travel and logistics",
      sectionId: "c-ev-speak",
      done: false,
    },

    // Partnerships
    {
      id: "tk-pa-1",
      title: "Draft partnership proposal for Stripe",
      sectionId: "c-pa-bd",
      done: false,
    },
    {
      id: "tk-pa-2",
      title: "Evaluate potential reseller partners in APAC",
      sectionId: "c-pa-bd",
      done: false,
    },
    {
      id: "tk-pa-3",
      title: "Build integration prototype with Zapier",
      sectionId: "c-pa-int",
      done: false,
    },
    {
      id: "tk-pa-4",
      title: "Schedule intro call with HubSpot team",
      sectionId: "c-pa-bd",
      done: false,
    },
    {
      id: "tk-pa-5",
      title: "Document public integration API requirements",
      sectionId: "c-pa-int",
      done: false,
    },

    // Product Strategy
    {
      id: "tk-st-1",
      title: "Update Q2 product roadmap document",
      sectionId: "c-st-roadmap",
      done: false,
    },
    {
      id: "tk-st-2",
      title: "Synthesise insights from last user interviews",
      sectionId: "c-st-research",
      done: true,
    },
    {
      id: "tk-st-3",
      title: "Write PRD for notifications feature",
      sectionId: "c-st-roadmap",
      done: false,
    },
    {
      id: "tk-st-4",
      title: "Competitive analysis — refresh positioning",
      sectionId: "c-st-research",
      done: false,
    },
    {
      id: "tk-st-5",
      title: "Define success metrics for upcoming release",
      sectionId: "c-st-roadmap",
      done: false,
    },
  ];

  // Build the tasks array for the backup.
  // orderToken only needs to be unique within a section; use the task's
  // position index modulo the key pool size.
  const backupTasks = tasks.map((tk, i) => {
    const schedule = demoTaskSchedule[tk.id];
    return {
      id: tk.id,
      title: tk.title,
      state: tk.done ? ("done" as const) : ("todo" as const),
      projectSectionId: tk.sectionId,
      orderToken: K[i % K.length],
      lastToggledAt: tk.done ? t(500_000 - i * 10_000) : 0,
      createdAt: t(5_000_000 - i * 50_000),
      templateId: null,
      templateDate: null,
      content: "",
      ...(schedule === undefined
        ? {}
        : { durationMinutes: schedule.durationMinutes }),
    };
  });

  // ── Daily lists & entries ────────────────────────────────────────────────
  // Current week: 5 unique task IDs per day, Mon=0 … Sun=6.
  const dailyEntrySlots: string[][] = [
    /* Mon */ [
      "tk-be-1",
      "tk-dc-2",
      "tk-mc-1",
      "tk-hw-2",
      "tk-sm-1",
      "tk-sa-1",
      "tk-se-1",
      "tk-st-1",
    ],
    /* Tue */ [
      "tk-fe-1",
      "tk-dt-1",
      "tk-ci-1",
      "tk-gc-1",
      "tk-sl-1",
      "tk-rd-1",
      "tk-da-1",
      "tk-pa-1",
    ],
    /* Wed */ [
      "tk-mob-1",
      "tk-seo-1",
      "tk-cloud-1",
      "tk-cs-1",
      "tk-gr-2",
      "tk-lc-2",
      "tk-co-1",
      "tk-st-4",
    ],
    /* Thu */ [
      "tk-fe-3",
      "tk-dc-3",
      "tk-mc-2",
      "tk-hw-3",
      "tk-cd-1",
      "tk-hr-1",
      "tk-da-4",
      "tk-ev-2",
    ],
    /* Fri */ [
      "tk-be-3",
      "tk-dt-2",
      "tk-ci-2",
      "tk-gc-2",
      "tk-hn-1",
      "tk-sa-2",
      "tk-se-3",
      "tk-co-4",
    ],
    /* Sat */ [
      "tk-inbox-1",
      "tk-fe-4",
      "tk-dc-4",
      "tk-hw-1",
      "tk-sm-2",
      "tk-rd-3",
      "tk-lc-1",
    ],
    /* Sun */ [
      "tk-be-2",
      "tk-fe-2",
      "tk-dc-1",
      "tk-gr-1",
      "tk-hn-2",
      "tk-pa-4",
    ],
  ];

  // Nothing scheduled after today can be done yet.
  const todayDMY = dmy(today);
  const futureTaskIds = new Set(
    days.flatMap((date, i) =>
      dmy(date) > todayDMY ? (dailyEntrySlots[i] ?? []) : [],
    ),
  );
  const curatedTasks = backupTasks.map((task) =>
    futureTaskIds.has(task.id)
      ? { ...task, state: "todo" as const, lastToggledAt: 0 }
      : task,
  );

  // Previous week: mix of completed tasks and overdue tasks not done last week.
  const previousDailyEntrySlots: string[][] = [
    /* Mon */ ["tk-ov-1", "tk-ov-2", "tk-rd-2", "tk-hr-2"],
    /* Tue */ ["tk-ov-3", "tk-ov-4", "tk-sa-4", "tk-st-2"],
    /* Wed */ ["tk-ov-5", "tk-se-2", "tk-co-3"],
    /* Thu */ ["tk-ov-6", "tk-ov-7", "tk-ev-4"],
    /* Fri */ ["tk-lc-4", "tk-rd-5", "tk-hr-4"],
    /* Sat */ ["tk-da-2", "tk-se-5"],
    /* Sun */ ["tk-ev-5", "tk-pa-3"],
  ];

  const dailyLists = [
    ...days.map((date, i) => ({ id: `list-day-${i}`, date: dmy(date) })),
    ...prevWeekDays.map((date, i) => ({
      id: `list-prev-${i}`,
      date: dmy(date),
    })),
  ];

  const dailyEntries = [
    ...days.flatMap((_, dayIdx) => {
      const listId = `list-day-${dayIdx}`;
      return (dailyEntrySlots[dayIdx] ?? []).map((taskId, pos) => {
        const schedule = demoTaskSchedule[taskId];
        return {
          id: `entry-day-${dayIdx}-${taskId}`,
          taskId,
          orderToken: K[pos],
          listId,
          createdAt: t(200_000 - dayIdx * 10_000 - pos * 1_000),
          ...(schedule === undefined ? {} : { time: schedule.time }),
        };
      });
    }),
    ...prevWeekDays.flatMap((_, dayIdx) => {
      const listId = `list-prev-${dayIdx}`;
      return (previousDailyEntrySlots[dayIdx] ?? []).map((taskId, pos) => ({
        id: `entry-prev-${dayIdx}-${taskId}`,
        taskId,
        orderToken: K[pos],
        listId,
        createdAt: t(1_400_000 - dayIdx * 10_000 - pos * 1_000),
      }));
    }),
  ];

  const timeline = generateTimelineTasks({
    today,
    days: 120,
    skip: new Set(dailyLists.map((list) => list.date)),
    now: base,
    afterOrderToken: K[K.length - 1]!,
  });

  const notes = [
    {
      id: "nt-launch-checklist",
      title: "Launch checklist",
      content:
        "- Freeze features a week before\n- Write release notes\n- Brief support on the new flows",
      orderToken: K[50]!,
      createdAt: t(3_000_000),
      projectSectionId: "c-st-roadmap",
    },
    {
      id: "nt-reading-list",
      title: "Reading list",
      content:
        "- Shape Up\n- The Phoenix Project\n- Designing Data-Intensive Applications",
      orderToken: K[50]!,
      createdAt: t(3_100_000),
      projectSectionId: "c-gr-books",
    },
  ];

  const mindmapRows = demoMindmapRows(t(2_000_000));
  return {
    projects,
    projectSections,
    tasks: [...curatedTasks, ...timeline.tasks],
    taskTemplates: [],
    dailyLists: [...dailyLists, ...timeline.dailyLists],
    // Retain the serialized key for backup compatibility.
    dailyEntries: [...dailyEntries, ...timeline.dailyEntries],
    notes,
    ...mindmapRows,
    itemAttachments: randomPresetBackgrounds(
      [
        ...projects
          .filter((project) => !project.isInbox)
          .map((project) => projectBackgroundParentId(project.id)),
        ...(mindmapRows.mindmaps ?? []).map((mindmap) =>
          mindmapBackgroundParentId(mindmap.id),
        ),
      ],
      base,
    ),
  };
}

// A different random photo behind each surface while there are enough.
const randomPresetBackgrounds = (
  parentIds: string[],
  createdAt: number,
): NonNullable<Backup["itemAttachments"]> => {
  const shuffled = [...presetBackgrounds].sort(() => Math.random() - 0.5);
  return parentIds.map((parentId, index) => ({
    id: `demo-background-${parentId}`,
    attachmentId: presetBackgroundAttachmentId(
      shuffled[index % shuffled.length]!.id,
    ),
    parentType: attachmentBackgroundType,
    parentId,
    orderToken: K[0]!,
    createdAt,
  }));
};
