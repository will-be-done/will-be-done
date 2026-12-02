import { Check } from "lucide-react";
import {
  isProjectColor,
  projectColors,
  type ProjectColor,
} from "@will-be-done/slices/space";
import { cn } from "@/lib/utils";
import { projectColorHex } from "./projectColor.ts";

export const ProjectColorPicker = ({
  color,
  onChange,
}: {
  color: string | null | undefined;
  onChange: (color: ProjectColor | null) => void;
}) => (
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
  </div>
);
