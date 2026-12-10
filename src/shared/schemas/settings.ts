import { z } from 'zod';
import { HexColor } from './common';

/**
 * Per-computer settings at `userData/settings.json` (PLAN §3.3).
 * Secrets (Jellyfin tokens) are NOT stored here; they live in `secrets.json` via safeStorage.
 */
export const SETTINGS_SCHEMA = 1 as const;

export const KidProfile = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  avatar: z.string().min(1),
  color: HexColor,
  /** Each kid signs in with their own Jellyfin account (PLAN Q2). */
  jellyfin: z.object({ userId: z.string().min(1), userName: z.string().min(1) }).optional(),
});
export type KidProfile = z.infer<typeof KidProfile>;

export const ServerSettings = z.object({
  /** The HTTPS address the parent typed, e.g. https://jellyfin.home.example (PLAN Q3). */
  url: z.url(),
  id: z.string().min(1),
  name: z.string(),
  version: z.string(),
  /** Optional SHA-256 fingerprint of a private CA trusted for this host only. */
  pinnedCaSha256: z
    .string()
    .regex(/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/)
    .optional(),
});

export const PinHash = z.object({
  algo: z.literal('scrypt'),
  salt: z.string().min(1),
  hash: z.string().min(1),
  N: z.number().int().positive(),
  r: z.number().int().positive(),
  p: z.number().int().positive(),
});

export const Settings = z.object({
  schema: z.literal(SETTINGS_SCHEMA),
  /** Stable per-install ID sent to Jellyfin as DeviceId (PLAN §3.2). */
  deviceId: z.string().min(8),
  server: ServerSettings.nullable(),
  profiles: z.array(KidProfile),
  pin: PinHash.nullable(),
  player: z.object({
    preset: z.string().min(1),
    /** Transcode bitrate in bits/s (PLAN Q5: 320k CBR). */
    bitrate: z.number().int().min(64_000).max(320_000),
  }),
  permissions: z.object({
    /** PLAN Q13: kids can remove anything by default. */
    removeOtherStuffNeedsPin: z.boolean(),
    allRemovalsNeedPin: z.boolean(),
    claimNeedsPin: z.boolean(),
    allowPlayerInternalStorage: z.boolean(),
  }),
  preview: z.object({
    /** 0..1, PLAN Q22 default 0.7. */
    volumeCap: z.number().min(0).max(1),
    clipSeconds: z.number().int().positive().nullable(),
  }),
  drives: z.object({
    maxEligibleBytes: z.number().int().positive(),
    trustedVolumeIds: z.array(z.string()),
  }),
  ui: z.object({ liteMode: z.boolean() }),
});
export type Settings = z.infer<typeof Settings>;

export function defaultSettings(): Settings {
  return {
    schema: SETTINGS_SCHEMA,
    deviceId: `tl-${globalThis.crypto.randomUUID()}`,
    server: null,
    profiles: [],
    pin: null,
    player: { preset: 'innioasis-y2', bitrate: 320_000 },
    permissions: {
      removeOtherStuffNeedsPin: false,
      allRemovalsNeedPin: false,
      claimNeedsPin: false,
      allowPlayerInternalStorage: false,
    },
    preview: { volumeCap: 0.7, clipSeconds: null },
    drives: { maxEligibleBytes: 256 * 1024 ** 3, trustedVolumeIds: [] },
    ui: { liteMode: false },
  };
}
