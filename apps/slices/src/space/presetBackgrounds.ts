// Free Unsplash photos a background link can name as `preset:<id>` instead of
// a file. The web app ships them in public/backgrounds (1920px wide, with
// 320x180 thumbs/), licensed under the Unsplash License.
export type PresetBackground = {
  id: string;
  author: string;
  username: string;
  alt: string;
};

export const presetBackgrounds: PresetBackground[] = [
  {
    id: "73F4pKoUkM0",
    author: "Tobias Keller",
    username: "tokeller",
    alt: "Landscape photography of lake and mountain",
  },
  {
    id: "L6-l45Y_om0",
    author: "Intricate Explorer",
    username: "intricateexplorer",
    alt: "Dramatic mountain valley with a winding road and cabin",
  },
  {
    id: "twukN12EN7c",
    author: "simon",
    username: "simon_berger",
    alt: "Landscape photography of mountains",
  },
  {
    id: "mmcSaJrRuCM",
    author: "Gantavya Bhatt",
    username: "gbhatt_2",
    alt: "Majestic mountain peak illuminated by sunrise light",
  },
  {
    id: "ibikgDapcp4",
    author: "Sven Pieren",
    username: "sven_pieren",
    alt: "Layered mountain ridges under a warm orange sky with long shadows",
  },
  {
    id: "vYc1k5x_f7I",
    author: "Joachim Lesne",
    username: "joaching",
    alt: "A large ocean wave crests and breaks",
  },
  {
    id: "6ArTTluciuA",
    author: "Matt Hardy",
    username: "matthardy",
    alt: "Body of water under sky",
  },
  {
    id: "KMn4VEeEPR8",
    author: "Sean Oulashin",
    username: "oulashin",
    alt: "Seashore during golden hour",
  },
  {
    id: "sp-p7uuT0tw",
    author: "Sebastian Unrau",
    username: "sebastian_unrau",
    alt: "Trees on forest with sun rays",
  },
  {
    id: "ugnrXk1129g",
    author: "Marita Kavelashvili",
    username: "maritaextrabold",
    alt: "Aerial photo of green trees",
  },
  {
    id: "-heLWtuAN3c",
    author: "Sergei A",
    username: "sakulich",
    alt: "Pine trees field near mountain under sunset",
  },
  {
    id: "Jztmx9yqjBw",
    author: "Ryan Hutton",
    username: "ryan_hutton_",
    alt: "Worm's eye view of trees during night time",
  },
  {
    id: "L95xDkSSuWw",
    author: "Nathan Anderson",
    username: "nathananderson",
    alt: "Milky way over mountain landscape at night",
  },
  {
    id: "pVr6wvUneMk",
    author: "Wolfgang Hasselmann",
    username: "wolfgang_hasselmann",
    alt: "Rolling sand dunes in desert landscape",
  },
  {
    id: "PP8Escz15d8",
    author: "Keith Hardy",
    username: "keithhardy2001",
    alt: "Desert under clear blue sky during daytime",
  },
  {
    id: "LtnPejWDSAY",
    author: "Lightscape",
    username: "lightscape",
    alt: "Northern lights over snow-capped mountain",
  },
  {
    id: "UZOpP-YHe9Q",
    author: "Sami Matias Breilin",
    username: "samimatias",
    alt: "Aurora Borealis",
  },
  {
    id: "Wfmjg9oySJY",
    author: "Evgeni Tcherkasski",
    username: "evgenit",
    alt: "Starry night sky over a calm lake reflecting stars",
  },
  {
    id: "JWHSIG1kM2c",
    author: "Federico Di Dio photography",
    username: "didiofederico_photographer",
    alt: "Green aurora lights during night time",
  },
  {
    id: "UVPRU8HSdS8",
    author: "Universtock",
    username: "universtock",
    alt: "Abstract warm colors with bokeh effect of light",
  },
  {
    id: "ERcQ81KaX9g",
    author: "Pawel Czerwinski",
    username: "pawel_czerwinski",
    alt: "Teal curved wallpaper",
  },
  {
    id: "8h_tctpq4h0",
    author: "MagicPattern",
    username: "magicpattern",
    alt: "A blurry image of a purple and blue background",
  },
  {
    id: "E8Ufcyxz514",
    author: "Milad Fakurian",
    username: "fakurian",
    alt: "Blue orange and yellow wallpaper",
  },
  {
    id: "wsn0crQNPPw",
    author: "damien dufour",
    username: "damiendufourphotographie",
    alt: "Snow-capped mountains with dark forests under a bright sky",
  },
  {
    id: "W4o1oWx0k0g",
    author: "Denis Linine",
    username: "denislinine",
    alt: "Snow covered mountain during daytime",
  },
  {
    id: "v9bnfMCyKbg",
    author: "Billy Huynh",
    username: "billy_huy",
    alt: "Cloudy sky at daytime",
  },
  {
    id: "9BJRGlqoIUk",
    author: "Pero Kalimero",
    username: "pericakalimerica",
    alt: "Nimbus clouds and blue calm sky",
  },
  {
    id: "RwHv7LgeC7s",
    author: "Johannes Plenio",
    username: "jplenio",
    alt: "Forest heat by sunbeam",
  },
  {
    id: "cPa-7yByq3o",
    author: "Chad Madden",
    username: "chadmadden",
    alt: "Aerial photography of trees and road",
  },
  {
    id: "t8XP7MBLxsw",
    author: "Zac Ong",
    username: "zacong",
    alt: "Long exposure light trails on a highway before the illuminated New York City skyline",
  },
];

const presetPrefix = "preset:";

export const presetBackgroundAttachmentId = (presetId: string) =>
  `${presetPrefix}${presetId}`;

// The preset a background link names, if it names a known one.
export const presetBackgroundOf = (attachmentId: string) =>
  attachmentId.startsWith(presetPrefix)
    ? presetBackgrounds.find(
        (preset) => preset.id === attachmentId.slice(presetPrefix.length),
      )
    : undefined;

// Presets picked before they were stored by ID were uploaded under this name.
const presetFileName = (preset: PresetBackground) =>
  `Photo by ${preset.author} on Unsplash (${preset.id}).webp`;

export const presetByFileName = (name: string) =>
  presetBackgrounds.find((preset) => presetFileName(preset) === name);
