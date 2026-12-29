import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { revealSensitive, useIsConcealed } from "./revealStore";

// Blurs its children until clicked, or until focus moves into them (keyboard
// editing). Children don't get the click, so a blurred link can't be followed
// before it is readable. `focusable` gives content with nothing focusable
// inside a tab stop, so the keyboard can reveal it too.
export function Sensitive({
  id,
  sensitive,
  children,
  className,
  as: Tag = "div",
  focusable = false,
}: {
  id: string;
  sensitive: boolean | undefined;
  children: ReactNode;
  className?: string;
  as?: "div" | "span";
  focusable?: boolean;
}) {
  const concealed = useIsConcealed(id, sensitive);
  return (
    <Tag
      className={cn(
        concealed &&
          "cursor-pointer select-none blur-[5px] [&_*]:pointer-events-none",
        className,
      )}
      title={concealed ? "Click to reveal" : undefined}
      onClick={concealed ? () => revealSensitive(id) : undefined}
      onFocusCapture={concealed ? () => revealSensitive(id) : undefined}
      data-concealed={concealed || undefined}
      tabIndex={concealed && focusable ? 0 : undefined}
      aria-label={
        concealed && focusable ? "Hidden, focus to reveal" : undefined
      }
    >
      {children}
    </Tag>
  );
}

export function SensitiveEmail({
  email,
  className,
}: {
  email: string;
  className?: string;
}) {
  return (
    <Sensitive
      id={`email:${email}`}
      sensitive
      focusable
      as="span"
      className={className}
    >
      {email}
    </Sensitive>
  );
}
