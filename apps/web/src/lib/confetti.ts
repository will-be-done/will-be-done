const COLORS = [
  "#f472b6",
  "#60a5fa",
  "#34d399",
  "#fbbf24",
  "#a78bfa",
  "#f87171",
  "#22d3ee",
  "#fef08a",
];
const EMOJI = ["🎉", "✨", "⭐", "🎊", "💫", "🥳", "🌟", "💥"];

const pick = <T>(items: readonly T[]) =>
  items[Math.floor(Math.random() * items.length)]!;
const between = (min: number, max: number) => min + Math.random() * (max - min);

type Particle = { node: HTMLElement; angle: number; distance: number };

// Each burst draws one of these, so completions don't all look the same.
const STYLES: (() => Particle[])[] = [
  function dots() {
    return Array.from({ length: 22 }, () => {
      const node = document.createElement("span");
      const size = between(4, 8);
      Object.assign(node.style, {
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: "50%",
        background: pick(COLORS),
      });
      return {
        node,
        angle: between(0, Math.PI * 2),
        distance: between(18, 42),
      };
    });
  },
  function emoji() {
    return Array.from({ length: 9 }, (_, i) => {
      const node = document.createElement("span");
      node.textContent = pick(EMOJI);
      node.style.fontSize = `${between(12, 18)}px`;
      return {
        node,
        angle: (i / 9) * Math.PI * 2 + between(-0.3, 0.3),
        distance: between(26, 44),
      };
    });
  },
  function stars() {
    return Array.from({ length: 14 }, () => {
      const node = document.createElement("span");
      node.textContent = "★";
      Object.assign(node.style, {
        fontSize: `${between(9, 15)}px`,
        color: pick(COLORS),
      });
      return {
        node,
        angle: between(0, Math.PI * 2),
        distance: between(20, 42),
      };
    });
  },
  function streaks() {
    return Array.from({ length: 16 }, (_, i) => {
      const angle = (i / 16) * Math.PI * 2;
      const node = document.createElement("span");
      Object.assign(node.style, {
        width: "10px",
        height: "3px",
        borderRadius: "2px",
        background: pick(COLORS),
        rotate: `${angle}rad`,
      });
      return { node, angle, distance: between(24, 36) };
    });
  },
  function ring() {
    const color = pick(COLORS);
    return Array.from({ length: 12 }, (_, i) => {
      const node = document.createElement("span");
      Object.assign(node.style, {
        width: "6px",
        height: "6px",
        borderRadius: "50%",
        background: i % 2 ? color : pick(COLORS),
      });
      return { node, angle: (i / 12) * Math.PI * 2, distance: 30 };
    });
  },
  function mixed() {
    return [...STYLES[0]!().slice(0, 14), ...STYLES[1]!().slice(0, 4)];
  },
];

// A one-off burst from the element's center. It lives on <body>, so it
// finishes even if the element's row moves or unmounts.
export function burstFrom(element: Element) {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = element.getBoundingClientRect();
  if (!rect.width) return;

  const layer = document.createElement("div");
  Object.assign(layer.style, {
    position: "fixed",
    left: `${rect.left + rect.width / 2}px`,
    top: `${rect.top + rect.height / 2}px`,
    width: "0",
    height: "0",
    pointerEvents: "none",
    zIndex: "9999",
  });
  document.body.append(layer);

  for (const { node, angle, distance } of pick(STYLES)()) {
    Object.assign(node.style, {
      position: "absolute",
      left: "0",
      top: "0",
      lineHeight: "1",
    });
    layer.append(node);
    const x = Math.cos(angle) * distance;
    const y = Math.sin(angle) * distance;
    node.animate(
      [
        { transform: "translate(-50%, -50%) scale(0.3)", opacity: 1 },
        {
          transform: `translate(calc(${x}px - 50%), calc(${y}px - 50%)) scale(1)`,
          opacity: 1,
          offset: 0.55,
        },
        {
          transform: `translate(calc(${x * 1.2}px - 50%), calc(${y * 1.2 + 8}px - 50%)) scale(0.6)`,
          opacity: 0,
        },
      ],
      {
        duration: between(550, 800),
        easing: "cubic-bezier(0.2, 0.8, 0.3, 1)",
        fill: "forwards",
      },
    );
  }

  // A timer, not the animations' end: those never finish in a hidden tab.
  setTimeout(() => layer.remove(), 900);
}
