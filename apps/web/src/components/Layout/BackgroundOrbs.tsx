import { cn } from "@/lib/utils";

export function BackgroundOrbs({ className }: { className?: string }) {
  const isSafari =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("is-safari");

  if (isSafari) {
    return null;
  }

  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-0 overflow-hidden",
        className,
      )}
    >
      <div className="absolute -top-[400px] left-1/2 h-[800px] w-[800px] -translate-x-1/2 rounded-full bg-orb-blue blur-[120px]" />
      <div className="absolute -bottom-[200px] -right-[200px] h-[600px] w-[600px] rounded-full bg-orb-indigo blur-[100px]" />
    </div>
  );
}
