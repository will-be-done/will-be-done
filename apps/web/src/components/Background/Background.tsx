import { useEffect, useRef, useState } from "react";
import { useAsyncDispatch } from "@will-be-done/hyperdb/react";
import {
  dailyBackgroundAttachmentId,
  setBackground,
  setBackgroundPanelOpacity,
  timelineBackgroundParentId,
} from "@will-be-done/slices/space";
import { Check, ImageIcon, ImagePlus, Sunrise, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  addAttachmentFiles,
  isImageAttachment,
  useAttachmentTransfers,
  useAttachmentUrl,
} from "@/components/Attachments/attachmentFiles";
import { AttachmentThumb } from "@/components/Attachments/AttachmentThumb";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover.tsx";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider.tsx";
import {
  type PresetBackground,
  presetBackgrounds,
  presetByFileName,
  presetFileName,
  unsplashAuthorUrl,
  unsplashUrl,
} from "./presetBackgrounds.ts";
import {
  defaultPanelOpacity,
  usePanelOpacityDrafts,
  type Background,
} from "./useBackground.ts";
import { cn } from "@/lib/utils.ts";
import { type DailyPhoto, useDailyPhoto } from "./dailyBackground.ts";

const presetUrl = (preset: PresetBackground, thumb = false) =>
  `${import.meta.env.BASE_URL}backgrounds/${thumb ? "thumbs/" : ""}${preset.id}.webp`;

const linkClass = "underline underline-offset-2 hover:text-content";

const actionClass =
  "flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-content-tinted transition-colors hover:bg-white/10 hover:text-content";

// Per surface, not per picker: an upload outlives the popover that started it.
const latestChoice = new Map<string, number>();

const setPanelOpacityDraft = (parentId: string, panelOpacity?: number) =>
  usePanelOpacityDrafts.setState((drafts) => {
    const { [parentId]: _, ...rest } = drafts;
    return panelOpacity === undefined
      ? rest
      : { ...rest, [parentId]: panelOpacity };
  }, true);

export const BackgroundPicker = ({
  parentId,
  current,
}: {
  parentId: string;
  current: Background | undefined;
}) => {
  const dispatch = useAsyncDispatch();
  const transfers = useAttachmentTransfers();
  const inputRef = useRef<HTMLInputElement>(null);
  // Bumped by each choice, so a slower earlier upload can't override a later
  // upload or Remove when it finishes.
  const nextChoice = () => {
    const choice = (latestChoice.get(parentId) ?? 0) + 1;
    latestChoice.set(parentId, choice);
    return choice;
  };

  const upload = async (file: File, thisChoice: number) => {
    if (!isImageAttachment(file.type)) {
      toast(`${file.name} isn't an image type a background can use`);
      return;
    }
    const [attachment] = await addAttachmentFiles(transfers, [file]);
    if (!attachment || thisChoice !== latestChoice.get(parentId)) return;
    try {
      await dispatch(setBackground({ parentId, attachmentId: attachment.id }));
    } catch (error) {
      toast("Couldn't set the background");
      console.error("Couldn't set background", error);
    }
  };

  const [pendingPresetId, setPendingPresetId] = useState<string>();
  const currentPreset =
    current?.kind === "attachment"
      ? presetByFileName(current.attachment.name)
      : undefined;
  const canUseDaily = parentId === timelineBackgroundParentId;
  const daily = useDailyPhoto(canUseDaily);
  const isDaily = current?.kind === "daily";
  const pickDaily = () => {
    if (isDaily) return;
    nextChoice();
    void dispatch(
      setBackground({ parentId, attachmentId: dailyBackgroundAttachmentId }),
    ).catch((error: unknown) => {
      toast("Couldn't set the background");
      console.error("Couldn't set background", error);
    });
  };
  const pickPreset = async (preset: PresetBackground) => {
    if (preset.id === currentPreset?.id) return;
    const thisChoice = nextChoice();
    setPendingPresetId(preset.id);
    try {
      const response = await fetch(presetUrl(preset));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      await upload(
        new File([blob], presetFileName(preset), { type: "image/webp" }),
        thisChoice,
      );
    } catch (error) {
      toast("Couldn't load that photo");
      console.error("Couldn't load preset background", error);
    } finally {
      setPendingPresetId(undefined);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <span className="text-xs font-medium text-content-tinted">
        Background
      </span>
      {current?.kind === "attachment" && (
        <AttachmentThumb
          attachment={current.attachment}
          className="aspect-[16/9] h-auto w-full rounded-md"
        />
      )}
      {isDaily && daily.url && (
        <img
          src={daily.url}
          alt=""
          className="aspect-[16/9] h-auto w-full rounded-md object-cover"
        />
      )}
      {isDaily && daily.photo && <DailyCredit photo={daily.photo} />}
      {currentPreset && (
        <span className="text-[11px] text-content-tinted">
          Photo by{" "}
          <a
            href={unsplashAuthorUrl(currentPreset)}
            target="_blank"
            rel="noreferrer"
            className={linkClass}
          >
            {currentPreset.author}
          </a>{" "}
          on{" "}
          <a
            href={unsplashUrl}
            target="_blank"
            rel="noreferrer"
            className={linkClass}
          >
            Unsplash
          </a>
        </span>
      )}
      <div className="flex items-center gap-1">
        <button
          type="button"
          className={actionClass}
          onClick={() => inputRef.current?.click()}
        >
          <ImagePlus className="size-3.5" />
          {current ? "Replace image" : "Upload image"}
        </button>
        {current && (
          <button
            type="button"
            className={actionClass}
            onClick={() => {
              nextChoice();
              void dispatch(setBackground({ parentId, attachmentId: null }));
            }}
          >
            <Trash2 className="size-3.5" />
            Remove
          </button>
        )}
      </div>
      {current && (
        <div className="flex flex-col gap-1.5 pt-1">
          <div className="flex items-center justify-between text-xs text-content-tinted">
            <span>Panel opacity</span>
            <span className="tabular-nums">
              {Math.round((current.panelOpacity ?? defaultPanelOpacity) * 100)}%
            </span>
          </div>
          <Slider
            aria-label="Panel opacity"
            min={0}
            max={100}
            step={5}
            value={[
              Math.round((current.panelOpacity ?? defaultPanelOpacity) * 100),
            ]}
            onValueChange={([percent]) => {
              if (percent !== undefined) {
                setPanelOpacityDraft(parentId, percent / 100);
              }
            }}
            onValueCommit={([percent]) => {
              if (percent === undefined) return;
              const panelOpacity = percent / 100;
              void dispatch(
                setBackgroundPanelOpacity({ parentId, panelOpacity }),
              ).finally(() => {
                // A later drag owns the draft once it has moved it.
                if (
                  usePanelOpacityDrafts.getState()[parentId] === panelOpacity
                ) {
                  setPanelOpacityDraft(parentId);
                }
              });
            }}
          />
        </div>
      )}
      <span className="pt-1 text-xs font-medium text-content-tinted">
        Photos
      </span>
      <ScrollArea rootClassName="max-h-44" className="max-h-44">
        <div className="grid grid-cols-3 gap-1.5 pr-2">
          {canUseDaily && daily.url && (
            <button
              type="button"
              title="Photo of the day: a new photo every day"
              aria-label="Photo of the day"
              aria-pressed={isDaily}
              onClick={pickDaily}
              className={cn(
                "relative aspect-[16/9] cursor-pointer overflow-hidden rounded-md bg-white/5 transition hover:brightness-110",
                isDaily && "ring-2 ring-accent ring-inset",
              )}
            >
              <img src={daily.url} alt="" className="size-full object-cover" />
              <Sunrise className="absolute bottom-1 left-1 size-3.5 text-white drop-shadow" />
              {isDaily && (
                <Check className="absolute right-1 top-1 size-3.5 rounded-full bg-accent p-0.5 text-white" />
              )}
            </button>
          )}
          {presetBackgrounds.map((preset) => (
            <button
              key={preset.id}
              type="button"
              title={`${preset.alt}. Photo by ${preset.author}`}
              aria-label={`${preset.alt}, photo by ${preset.author}`}
              aria-pressed={currentPreset?.id === preset.id}
              disabled={pendingPresetId !== undefined}
              onClick={() => void pickPreset(preset)}
              className={cn(
                "relative aspect-[16/9] cursor-pointer overflow-hidden rounded-md bg-white/5 transition hover:brightness-110 disabled:cursor-wait",
                pendingPresetId === preset.id && "animate-pulse",
                currentPreset?.id === preset.id &&
                  "ring-2 ring-accent ring-inset",
              )}
            >
              <img
                src={presetUrl(preset, true)}
                alt=""
                loading="lazy"
                className="size-full object-cover"
              />
              {currentPreset?.id === preset.id && (
                <Check className="absolute right-1 top-1 size-3.5 rounded-full bg-accent p-0.5 text-white" />
              )}
            </button>
          ))}
        </div>
      </ScrollArea>
      <p className="text-[11px] leading-snug text-content-tinted/70">
        By using images from Unsplash, you agree to their{" "}
        <a
          href="https://unsplash.com/terms"
          target="_blank"
          rel="noreferrer"
          className={linkClass}
        >
          Terms of Use
        </a>{" "}
        and{" "}
        <a
          href="https://unsplash.com/license"
          target="_blank"
          rel="noreferrer"
          className={linkClass}
        >
          License
        </a>
        .
      </p>
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        aria-label="Upload background image"
        className="hidden"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (file) void upload(file, nextChoice());
        }}
      />
    </div>
  );
};

export const BackgroundButton = ({
  parentId,
  current,
}: {
  parentId: string;
  current: Background | undefined;
}) => (
  <Popover>
    <PopoverTrigger asChild>
      <button
        type="button"
        title="Change background"
        aria-label="Change background"
        className="flex size-7 cursor-pointer items-center justify-center rounded-md text-content-tinted transition-colors hover:bg-white/5 hover:text-content"
      >
        <ImageIcon className="size-4" />
      </button>
    </PopoverTrigger>
    <PopoverContent align="end" className="z-50 w-[296px] p-3">
      <BackgroundPicker parentId={parentId} current={current} />
    </PopoverContent>
  </Popover>
);

// Covers its positioned parent, or with coverWindow the whole window (under the
// floating sidebar too), behind the content, as uploaded; elements on it bring
// their own dark fills (see data-backdrop). The parent needs `isolate` to keep
// it above the page.
export const SurfaceBackground = ({
  current,
  coverWindow = false,
}: {
  current: Background | undefined;
  coverWindow?: boolean;
}) => {
  const isDaily = current?.kind === "daily";
  const attachmentUrl = useAttachmentUrl(
    current?.kind === "attachment" ? current.attachment.id : undefined,
  );
  const daily = useDailyPhoto(isDaily);
  const url = isDaily ? daily.url : attachmentUrl;
  const windowPanelOpacity =
    coverWindow && url
      ? (current?.panelOpacity ?? defaultPanelOpacity)
      : undefined;
  // The sidebar and view tabs sit outside the surface, so they read the
  // opacity from the document root.
  useEffect(() => {
    if (windowPanelOpacity === undefined) return;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--panel-opacity", String(windowPanelOpacity));
    return () => {
      rootStyle.removeProperty("--panel-opacity");
    };
  }, [windowPanelOpacity]);
  if (!url) return null;

  return (
    <div
      aria-hidden
      data-testid="surface-background"
      className={cn(
        "pointer-events-none inset-0 -z-10 bg-cover bg-center",
        coverWindow ? "fixed" : "absolute",
      )}
      style={{
        backgroundImage: `url("${url}")`,
        backgroundColor: isDaily ? daily.photo?.color : undefined,
      }}
    />
  );
};

const DailyCredit = ({ photo }: { photo: DailyPhoto }) => (
  <span className="text-[11px] text-content-tinted">
    Photo by{" "}
    <a
      href={photo.authorUrl}
      target="_blank"
      rel="noreferrer"
      className={linkClass}
    >
      {photo.authorName}
    </a>{" "}
    on{" "}
    <a
      href={photo.photoUrl}
      target="_blank"
      rel="noreferrer"
      className={linkClass}
    >
      Unsplash
    </a>
  </span>
);

export const pillClass =
  "h-8 rounded-lg bg-panel-tinted px-1.5 ring-1 ring-ring";
