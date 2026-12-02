import { useState } from "react";
import { Copy, Download, Pencil, Plus, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { DBProvider, useAsyncDispatch } from "@will-be-done/hyperdb/react";
import {
  createTheme,
  deleteTheme,
  updateAppearance,
  updateTheme,
  type ColorScheme,
} from "@will-be-done/slices/user";
import { useUserDB } from "@/lib/theme/userDb";
import {
  confirmDialog,
  promptDialog,
} from "@/components/ui/prompt-dialog-service";
import { mix } from "@/lib/theme/color";
import type { ThemeDefinition } from "@/lib/theme/presets";
import {
  exportThemeJson,
  parseThemeJson,
  type ThemeDraft,
} from "@/lib/theme/themeJson";
import { resolveTokens, type Scheme } from "@/lib/theme/tokens";
import { useAppearance } from "@/lib/theme/useThemes";
import { cn } from "@/lib/utils";
import { settingsButtonClass } from "@/components/SpaceSettings/SettingsUI";
import { ThemeEditor } from "./ThemeEditor";

export function AppearanceSection() {
  return (
    <DBProvider value={useUserDB()}>
      <Appearance />
    </DBProvider>
  );
}

type Editing =
  | { mode: "create"; initial: ThemeDraft }
  | { mode: "edit"; id: string; initial: ThemeDraft };

function Appearance() {
  const { colorScheme, scheme, themes, activeTheme } = useAppearance();
  const dispatch = useAsyncDispatch();
  const [editing, setEditing] = useState<Editing | null>(null);

  const selectTheme = (themeId: string) =>
    void dispatch(updateAppearance({ themeId }));

  const duplicate = (theme: ThemeDefinition, name = `${theme.name} copy`) =>
    setEditing({
      mode: "create",
      initial: {
        name,
        light: theme.light,
        dark: theme.dark,
        css: theme.css,
      },
    });

  const importTheme = async () => {
    const text = await promptDialog("Paste theme JSON");
    if (!text) return;
    const theme = parseThemeJson(text);
    if (!theme) {
      toast.error("That isn't a theme", {
        description: "Paste JSON exported from another theme.",
      });
      return;
    }
    setEditing({ mode: "create", initial: theme });
  };

  const exportTheme = async (theme: ThemeDefinition) => {
    await navigator.clipboard.writeText(exportThemeJson(theme));
    toast.success("Theme copied", {
      description: "Paste it into Import theme on any account.",
    });
  };

  const removeTheme = async (theme: ThemeDefinition) => {
    const ok = await confirmDialog({
      title: `Delete "${theme.name}"?`,
      description: "It is removed from every device on your account.",
      confirmLabel: "Delete",
    });
    if (ok) await dispatch(deleteTheme({ id: theme.id }));
  };

  const submit = async (draft: ThemeDraft) => {
    if (!editing) return;
    if (editing.mode === "edit") {
      await dispatch(updateTheme({ id: editing.id, ...draft }));
    } else {
      const created = await dispatch(createTheme(draft));
      await dispatch(updateAppearance({ themeId: created.id }));
    }
    setEditing(null);
  };

  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="px-1 text-[14px] font-medium text-content-tinted/80">
          Color scheme
        </h2>
        <div
          role="radiogroup"
          aria-label="Color scheme"
          className="grid grid-cols-3 gap-3"
        >
          {(["system", "light", "dark"] as const).map((value) => (
            <SchemeCard
              key={value}
              value={value}
              theme={activeTheme}
              selected={colorScheme === value}
              onSelect={() =>
                void dispatch(updateAppearance({ colorScheme: value }))
              }
            />
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <h2 className="text-[14px] font-medium text-content-tinted/80">
            Themes
          </h2>
          <div className="flex gap-2">
            <button
              type="button"
              className={settingsButtonClass}
              onClick={() => void importTheme()}
            >
              <Upload className="h-3.5 w-3.5" />
              Import theme
            </button>
            <button
              type="button"
              className={settingsButtonClass}
              onClick={() => duplicate(activeTheme, "")}
            >
              <Plus className="h-3.5 w-3.5" />
              Create theme
            </button>
          </div>
        </div>
        <div
          role="radiogroup"
          aria-label="Theme"
          className="grid grid-cols-2 gap-3 md:grid-cols-3"
        >
          {themes.map((theme) => (
            <ThemeCard
              key={theme.id}
              theme={theme}
              scheme={scheme}
              selected={theme.id === activeTheme.id}
              onSelect={() => selectTheme(theme.id)}
              onDuplicate={() => duplicate(theme)}
              onEdit={() =>
                setEditing({ mode: "edit", id: theme.id, initial: theme })
              }
              onExport={() => void exportTheme(theme)}
              onDelete={() => void removeTheme(theme)}
            />
          ))}
        </div>
        <p className="px-1 text-[12px] text-content-tinted/60">
          Themes and your choice sync to every device on your account.
        </p>
      </section>

      {editing && (
        <ThemeEditor
          key={editing.mode === "edit" ? editing.id : "create"}
          initial={editing.initial}
          initialScheme={scheme}
          submitLabel={editing.mode === "edit" ? "Save theme" : "Create theme"}
          onCancel={() => setEditing(null)}
          onSubmit={(draft) => void submit(draft)}
        />
      )}
    </>
  );
}

function MiniWindow({
  theme,
  scheme,
}: {
  theme: ThemeDefinition;
  scheme: Scheme;
}) {
  const t = resolveTokens(theme[scheme], scheme);
  return (
    <div className="flex h-full w-full" style={{ background: t.background }}>
      <div
        className="flex w-1/4 flex-col gap-1.5 p-2"
        style={{ background: t.sidebar, borderRight: `1px solid ${t.border}` }}
      >
        {[0.9, 0.6, 0.7].map((w) => (
          <div
            key={w}
            className="h-1.5 rounded-full"
            style={{
              width: `${w * 100}%`,
              background: mix(t.mutedText, t.background, 0.6),
            }}
          />
        ))}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-2.5">
        <div
          className="h-2 w-1/3 rounded-full"
          style={{ background: t.accent }}
        />
        {[0, 1].map((i) => (
          <div
            key={i}
            className="flex flex-col overflow-hidden rounded"
            style={{ background: t.card }}
          >
            <div className="flex items-center gap-1 px-1.5 py-1">
              <div
                className="h-1.5 w-1.5 rounded-sm"
                style={{ background: mix(t.text, t.background, 0.2) }}
              />
              <div
                className="h-1 w-2/3 rounded-full"
                style={{ background: mix(t.text, t.card, 0.3) }}
              />
            </div>
            <div className="h-2" style={{ background: t.cardMuted }} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SchemeCard({
  value,
  theme,
  selected,
  onSelect,
}: {
  value: ColorScheme;
  theme: ThemeDefinition;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex cursor-pointer flex-col gap-2 rounded-2xl bg-ink/[0.025] p-2 text-[13px] font-medium ring-1 transition-colors",
        selected
          ? "text-content ring-2 ring-accent"
          : "text-content-tinted ring-ink/[0.07] hover:ring-ink/20",
      )}
    >
      <div className="relative h-20 overflow-hidden rounded-lg ring-1 ring-ink/10 sm:h-24">
        {value === "system" ? (
          <>
            <div className="absolute inset-0">
              <MiniWindow theme={theme} scheme="light" />
            </div>
            <div className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
              <MiniWindow theme={theme} scheme="dark" />
            </div>
          </>
        ) : (
          <MiniWindow theme={theme} scheme={value} />
        )}
      </div>
      <span className="capitalize">{value}</span>
    </button>
  );
}

function Orb({ theme, scheme }: { theme: ThemeDefinition; scheme: Scheme }) {
  const t = resolveTokens(theme[scheme], scheme);
  const glow = mix(
    t.accent,
    scheme === "light" ? "#ffffff" : t.background,
    0.45,
  );
  return (
    <div
      aria-hidden
      className="h-11 w-11 rounded-full ring-1 ring-ink/10"
      style={{
        background: `radial-gradient(circle at 32% 28%, ${glow}, ${t.accent} 55%, ${mix(t.accent, t.background, 0.55)})`,
      }}
    />
  );
}

const iconButtonClass =
  "cursor-pointer rounded-md p-1.5 text-content-tinted-2 transition-colors hover:bg-ink/[0.06] hover:text-content";

function ThemeCard({
  theme,
  scheme,
  selected,
  onSelect,
  onDuplicate,
  onEdit,
  onExport,
  onDelete,
}: {
  theme: ThemeDefinition;
  scheme: Scheme;
  selected: boolean;
  onSelect: () => void;
  onDuplicate: () => void;
  onEdit: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex flex-col gap-3 rounded-2xl bg-ink/[0.025] p-3 ring-1 transition-colors",
        selected ? "ring-2 ring-accent" : "ring-ink/[0.07] hover:ring-ink/20",
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={theme.name}
        onClick={onSelect}
        className="absolute inset-0 cursor-pointer rounded-2xl"
      />
      <div className="pointer-events-none flex justify-center gap-2 pt-1">
        <div className={cn(scheme === "light" || "opacity-70")}>
          <Orb theme={theme} scheme="light" />
        </div>
        <div className={cn(scheme === "dark" || "opacity-70")}>
          <Orb theme={theme} scheme="dark" />
        </div>
      </div>
      <div className="flex items-center gap-1">
        <span className="pointer-events-none min-w-0 flex-1 truncate text-[13px] font-medium text-content">
          {theme.name}
        </span>
        <div className="relative flex">
          {!theme.builtIn && (
            <>
              <button
                type="button"
                className={iconButtonClass}
                onClick={onEdit}
                aria-label={`Edit ${theme.name}`}
                title="Edit"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className={iconButtonClass}
                onClick={onExport}
                aria-label={`Export ${theme.name}`}
                title="Copy as JSON"
              >
                <Download className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className={iconButtonClass}
                onClick={onDelete}
                aria-label={`Delete ${theme.name}`}
                title="Delete"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button
            type="button"
            className={iconButtonClass}
            onClick={onDuplicate}
            aria-label={`Duplicate ${theme.name}`}
            title="Duplicate"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
