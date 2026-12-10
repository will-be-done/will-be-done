import { type PresetBackground } from "@will-be-done/slices/space";

export const presetUrl = (preset: PresetBackground, thumb = false) =>
  `${import.meta.env.BASE_URL}backgrounds/${thumb ? "thumbs/" : ""}${preset.id}.webp`;

const referral = "utm_source=will_be_done&utm_medium=referral";
export const unsplashAuthorUrl = (preset: PresetBackground) =>
  `https://unsplash.com/@${preset.username}?${referral}`;
export const unsplashUrl = `https://unsplash.com/?${referral}`;
