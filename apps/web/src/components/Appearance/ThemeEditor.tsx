import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, RotateCcw, X } from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SettingsSwitch } from "@/components/SpaceSettings/SettingsUI";
import { formatHex, isHexColor, parseHex } from "@/lib/theme/color";
import type { ThemeDraft } from "@/lib/theme/themeJson";
import {
  resolveTokens,
  themeTokenGroups,
  type Scheme,
  type ThemeTokenKey,
} from "@/lib/theme/tokens";
import { useThemePreview } from "@/lib/theme/useThemes";
import { cn } from "@/lib/utils";

const fieldClass =
  "h-9 rounded-lg bg-input px-3 text-[13px] text-content ring-1 ring-ink/10 outline-none placeholder:text-content-tinted-2 focus:ring-2 focus:ring-accent/60";

const simpleTokens = new Set<ThemeTokenKey>(["background", "accent"]);

function ColorField({
  label,
  value,
  overridden,
  onChange,
  onReset,
}: {
  label: string;
  value: string;
  overridden: boolean;
  onChange: (value: string) => void;
  onReset?: () => void;
}) {
  const [text, setText] = useState(value);
  const [editing, setEditing] = useState(false);
  const shown = editing ? text : value;
  const rgba = parseHex(value);

  return (
    <div className="flex items-center gap-2 py-1.5 pl-2">
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[13px]",
          overridden ? "text-content" : "text-content-tinted",
        )}
      >
        {label}
      </span>
      {onReset && overridden && (
        <button
          type="button"
          onClick={onReset}
          aria-label={`Reset ${label}`}
          title="Reset to derived color"
          className="cursor-pointer rounded p-1 text-content-tinted-2 hover:bg-ink/5 hover:text-content"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      )}
      <label
        className="relative h-7 w-7 flex-shrink-0 cursor-pointer overflow-hidden rounded-full ring-1 ring-ink/20"
        style={{ background: value }}
      >
        <input
          type="color"
          aria-label={`${label} color`}
          className="absolute inset-0 cursor-pointer opacity-0"
          value={rgba ? formatHex({ ...rgba, a: 1 }) : "#000000"}
          onChange={(e) => {
            const picked = parseHex(e.target.value);
            if (picked) onChange(formatHex({ ...picked, a: rgba?.a ?? 1 }));
          }}
        />
      </label>
      <input
        aria-label={`${label} hex`}
        spellCheck={false}
        className={cn(fieldClass, "w-[104px] font-mono")}
        value={shown}
        onFocus={() => {
          setText(value);
          setEditing(true);
        }}
        onBlur={() => setEditing(false)}
        onChange={(e) => {
          setText(e.target.value);
          if (isHexColor(e.target.value)) onChange(e.target.value.trim());
        }}
      />
    </div>
  );
}

export function ThemeEditor({
  initial,
  initialScheme,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  initial: ThemeDraft;
  initialScheme: Scheme;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (theme: ThemeDraft) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [scheme, setScheme] = useState(initialScheme);
  const [advanced, setAdvanced] = useState(false);
  const [filter, setFilter] = useState("");
  const [cssOpen, setCssOpen] = useState(initial.css.trim() !== "");
  const setPreview = useThemePreview((state) => state.setDraft);

  const variant = draft[scheme];
  const tokens = useMemo(
    () => resolveTokens(variant, scheme),
    [variant, scheme],
  );

  useEffect(() => {
    setPreview({
      theme: { id: "draft", builtIn: false, ...draft },
      scheme,
    });
  }, [draft, scheme, setPreview]);
  useEffect(() => () => setPreview(null), [setPreview]);

  const setColor = (key: ThemeTokenKey, value: string | undefined) =>
    setDraft((current) => {
      const next = { ...current[scheme] };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return { ...current, [scheme]: next };
    });

  const query = filter.trim().toLowerCase();
  const groups = themeTokenGroups
    .map((group) => ({
      ...group,
      tokens: group.tokens.filter(
        (token) =>
          (advanced || simpleTokens.has(token.key)) &&
          (!query || token.label.toLowerCase().includes(query)),
      ),
    }))
    .filter((group) => group.tokens.length > 0);

  const canSubmit = draft.name.trim() !== "";

  return (
    <div
      role="dialog"
      aria-label="Theme editor"
      className="fixed inset-x-2 bottom-2 z-[1100] flex h-[min(80vh,720px)] flex-col overflow-hidden rounded-2xl bg-dialog-bg text-content shadow-2xl ring-1 ring-ink/10 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[400px]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="flex items-center justify-between border-b border-ink/[0.07] px-4 py-3">
        <h2 className="text-[14px] font-semibold">{submitLabel}</h2>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close theme editor"
          className="cursor-pointer rounded-md p-1 text-content-tinted hover:bg-ink/5 hover:text-content"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <ScrollArea rootClassName="min-h-0 flex-1">
        <div className="flex flex-col gap-4 px-4 py-4">
          <label className="flex items-center gap-3">
            <span className="w-28 text-[13px] font-medium">Theme name</span>
            <input
              autoFocus
              className={cn(fieldClass, "min-w-0 flex-1")}
              placeholder="e.g. Aurora"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>

          <div className="flex items-center gap-3">
            <span className="w-28 text-[13px] font-medium">Appearance</span>
            <div className="flex rounded-lg bg-ink/[0.05] p-0.5 ring-1 ring-ink/[0.07]">
              {(["light", "dark"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={scheme === value}
                  onClick={() => setScheme(value)}
                  className={cn(
                    "cursor-pointer rounded-md px-3 py-1 text-[13px] capitalize transition-colors",
                    scheme === value
                      ? "bg-ink/10 text-content"
                      : "text-content-tinted hover:text-content",
                  )}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="w-28">
              <div className="text-[13px] font-medium">Colors</div>
              {!advanced && (
                <div className="text-[11px] leading-tight text-content-tinted-2">
                  Two colors, rest derived
                </div>
              )}
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
              {advanced && (
                <input
                  className={cn(fieldClass, "h-8 min-w-0 flex-1")}
                  placeholder="Filter colors"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              )}
              <span className="text-[13px] text-content-tinted">Advanced</span>
              <SettingsSwitch
                label="Show every color"
                checked={advanced}
                onChange={() => setAdvanced(!advanced)}
              />
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <div key={group.label}>
                {advanced && (
                  <div className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-content-tinted-2">
                    {group.label}
                  </div>
                )}
                {group.tokens.map((token) => (
                  <ColorField
                    key={`${scheme}-${token.key}`}
                    label={token.label}
                    value={tokens[token.key]}
                    overridden={variant[token.key] !== undefined}
                    onChange={(value) => setColor(token.key, value)}
                    onReset={
                      simpleTokens.has(token.key)
                        ? undefined
                        : () => setColor(token.key, undefined)
                    }
                  />
                ))}
              </div>
            ))}
          </div>

          <div>
            <button
              type="button"
              onClick={() => setCssOpen(!cssOpen)}
              aria-expanded={cssOpen}
              className="flex cursor-pointer items-center gap-1 text-[13px] font-medium"
            >
              {cssOpen ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
              Custom CSS
            </button>
            {cssOpen && (
              <>
                <p className="mt-2 text-[12px] leading-relaxed text-content-tinted">
                  Saved with this theme and included when you export it. Rules
                  that load remote files are ignored. Target{" "}
                  <code className="font-mono">.light</code> or{" "}
                  <code className="font-mono">.dark</code> for one variant.
                </p>
                <textarea
                  spellCheck={false}
                  aria-label="Custom CSS"
                  className="mt-2 h-40 w-full resize-y rounded-lg bg-input p-3 font-mono text-[12px] text-content ring-1 ring-ink/10 outline-none focus:ring-2 focus:ring-accent/60"
                  placeholder={"body {\n  letter-spacing: 0.01em;\n}"}
                  value={draft.css}
                  onChange={(e) => setDraft({ ...draft, css: e.target.value })}
                />
              </>
            )}
          </div>
        </div>
      </ScrollArea>

      <div className="flex justify-end gap-2 border-t border-ink/[0.07] px-4 py-3">
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-lg px-3 py-2 text-[13px] font-medium text-content-tinted hover:bg-ink/5 hover:text-content"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => onSubmit({ ...draft, name: draft.name.trim() })}
          className="cursor-pointer rounded-lg bg-accent px-3 py-2 text-[13px] font-semibold text-accent-foreground hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitLabel}
        </button>
      </div>
    </div>
  );
}
