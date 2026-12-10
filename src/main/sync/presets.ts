/**
 * Player presets (PLAN §5.3, Q6). Data, not code: the planner, tagger and playlist writer read
 * these. The Innioasis Y2 is the default; its exact limits get confirmed in the hands-on check.
 */
export interface PlayerPreset {
  id: string;
  name: string;
  /** artist-album: Music/<Artist>/<Album (Year)>/ ; flat: Music/<Artist> - <Album>/ */
  layout: 'artist-album' | 'flat';
  /** Copy AAC/M4A as-is instead of transcoding. */
  copyAac: boolean;
  asciiOnly: boolean;
  /** Embedded cover size in px; 0 = no art. */
  artPx: number;
  /** Also write folder.jpg in each album folder. */
  folderJpg: boolean;
  playlists: 'm3u' | 'm3u8' | 'none';
  /** ID3 versions written by the tagger. */
  id3: { v2: 3 | 4; v1: boolean };
  maxComponent: number;
}

export const PRESETS: Record<string, PlayerPreset> = {
  'innioasis-y2': {
    id: 'innioasis-y2',
    name: 'Innioasis Y2',
    layout: 'artist-album',
    copyAac: false, // Q5: everything ends up MP3 320k for space and tag compatibility
    asciiOnly: false,
    artPx: 500, // PLAN Q6: 500 px baseline JPEG, ≤ 150 KB, plus folder.jpg
    folderJpg: true,
    playlists: 'm3u',
    id3: { v2: 3, v1: true },
    maxComponent: 64,
  },
  generic: {
    id: 'generic',
    name: 'Generic cheap MP3 player',
    layout: 'artist-album',
    copyAac: false,
    asciiOnly: false,
    artPx: 300,
    folderJpg: false,
    playlists: 'm3u',
    id3: { v2: 3, v1: true },
    maxComponent: 64,
  },
  'very-basic': {
    id: 'very-basic',
    name: 'Very basic player',
    layout: 'flat',
    copyAac: false,
    asciiOnly: true,
    artPx: 0,
    folderJpg: false,
    playlists: 'none',
    id3: { v2: 3, v1: true },
    maxComponent: 64,
  },
  modern: {
    id: 'modern',
    name: 'Modern player',
    layout: 'artist-album',
    copyAac: true,
    asciiOnly: false,
    artPx: 500,
    folderJpg: false,
    playlists: 'm3u8',
    id3: { v2: 3, v1: false },
    maxComponent: 64,
  },
};

export function preset(id: string): PlayerPreset {
  return PRESETS[id] ?? PRESETS['innioasis-y2']!;
}
