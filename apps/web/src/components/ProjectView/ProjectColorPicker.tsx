import { useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import {
  isProjectColor,
  isProjectColorPreset,
  projectColors,
  type ProjectColor,
} from "@will-be-done/slices/space";
import { cn } from "@/lib/utils";
import { projectColorHex, projectColorSwatch } from "./projectColor.ts";

const isDark = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r! + 0.587 * g! + 0.114 * b! < 140;
};

export const ProjectColorPicker = ({
  color,
  onChange,
}: {
  color: string | null | undefined;
  onChange: (color: ProjectColor | null) => void;
}) => {
  const [isCustomOpen, setIsCustomOpen] = useState(false);
  // Dragging previews here and saves once on release, not on every move.
  const [draft, setDraft] = useState<string>();
  const draftRef = useRef<string>(undefined);
  const preview = (hex: string) => {
    draftRef.current = hex;
    setDraft(hex);
  };
  const customColor =
    isProjectColor(color) && !isProjectColorPreset(color) ? color : undefined;
  const pickerColor =
    draft ?? projectColorSwatch(color) ?? projectColorHex.blue;
  const commitDraft = () => {
    const committed = draftRef.current;
    draftRef.current = undefined;
    setDraft(undefined);
    if (committed !== color && isProjectColor(committed)) onChange(committed);
  };
  const gesture = useRef<AbortController>(undefined);
  // A drag can end outside the picker; a cancelled one saves nothing.
  const trackGesture = () => {
    gesture.current?.abort();
    const controller = new AbortController();
    gesture.current = controller;
    const end = (save: boolean) => {
      controller.abort();
      if (save) {
        commitDraft();
      } else {
        draftRef.current = undefined;
        setDraft(undefined);
      }
    };
    const { signal } = controller;
    window.addEventListener("pointerup", () => end(true), { signal });
    window.addEventListener("pointercancel", () => end(false), { signal });
  };
  useEffect(() => () => gesture.current?.abort(), []);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          title="No color"
          aria-label="No color"
          onClick={() => onChange(null)}
          className={cn(
            "relative size-6 cursor-pointer rounded-full ring-1 ring-content-tinted/40 transition-transform hover:scale-110",
            "after:absolute after:left-1/2 after:top-1/2 after:h-px after:w-4 after:-translate-x-1/2 after:-translate-y-1/2 after:-rotate-45 after:bg-content-tinted/60",
            !isProjectColor(color) && "ring-2 ring-content",
          )}
        />
        {projectColors.map((option) => (
          <button
            key={option}
            type="button"
            title={option}
            aria-label={option}
            onClick={() => onChange(option)}
            className="flex size-6 cursor-pointer items-center justify-center rounded-full text-black/70 transition-transform hover:scale-110"
            style={{ backgroundColor: projectColorHex[option] }}
          >
            {color === option && <Check className="size-3.5" strokeWidth={3} />}
          </button>
        ))}
        <button
          type="button"
          title="Custom color"
          aria-label="Custom color"
          aria-expanded={isCustomOpen}
          onClick={() => setIsCustomOpen((open) => !open)}
          className={cn(
            "flex size-6 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-110",
            isCustomOpen && "ring-2 ring-content",
            customColor &&
              (isDark(customColor) ? "text-white/80" : "text-black/70"),
          )}
          style={{
            background:
              customColor ??
              "conic-gradient(#f87171, #facc15, #4ade80, #2dd4bf, #60a5fa, #a78bfa, #f472b6, #f87171)",
          }}
        >
          {customColor && <Check className="size-3.5" strokeWidth={3} />}
        </button>
      </div>
      {isCustomOpen && (
        <div
          className="flex flex-col gap-2"
          onPointerDown={trackGesture}
          onKeyUp={commitDraft}
        >
          <HexColorPicker
            color={pickerColor}
            onChange={preview}
            // Its injected stylesheet would win over a class.
            style={{ width: "100%", height: 144 }}
          />
          <HexColorInput
            prefixed
            aria-label="Hex color"
            color={pickerColor}
            onChange={(hex) => {
              if (isProjectColor(hex)) onChange(hex);
            }}
            className="h-7 rounded-md bg-white/5 px-2 font-mono text-xs text-content uppercase ring-1 ring-ring outline-none focus:ring-accent"
          />
        </div>
      )}
    </div>
  );
};
