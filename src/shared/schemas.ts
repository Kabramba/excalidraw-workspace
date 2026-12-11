import { z } from 'zod';
import { DOC_ID_RE, MAX_CONTENT_BYTES, SNAPSHOT_ID_RE } from './model';

// Runtime schemas for everything that crosses a trust boundary (IPC payloads
// and files on disk). Kept free of Electron so both tests and main can use it.

export const docIdSchema = z.string().regex(DOC_ID_RE);
export const snapshotIdSchema = z.string().regex(SNAPSHOT_ID_RE);
export const contentSchema = z.string().max(MAX_CONTENT_BYTES);
/** POSIX absolute, Windows drive-absolute (C:\ or C:/) or UNC (\\server\share). */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\/?.])/;

export const absPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => ABSOLUTE_PATH.test(p) && !p.includes('\0'), 'absolute path required');

const finite = z.number().finite();

export const viewStateSchema = z
  .object({ scrollX: finite, scrollY: finite, zoom: z.number().finite().min(0.01).max(100) })
  .strict();

export const sessionTabSchema = z
  .object({
    tabId: z.string().min(1).max(64),
    kind: z.enum(['file', 'untitled']),
    path: absPathSchema.optional(),
    docId: docIdSchema.optional(),
    title: z.string().max(512).optional(),
    view: viewStateSchema.optional(),
  })
  .strict();

export const sessionSchema = z
  .object({
    schema: z.literal(1),
    savedAt: z.string(),
    window: z
      .object({
        bounds: z
          .object({
            x: finite.optional(),
            y: finite.optional(),
            width: z.number().int().min(200).max(20000),
            height: z.number().int().min(200).max(20000),
          })
          .strict()
          .optional(),
        maximized: z.boolean().optional(),
      })
      .strict()
      .optional(),
    activeTabId: z.string().max(64).nullable(),
    tabs: z.array(sessionTabSchema).max(500),
  })
  .strict();

export const retentionSchema = z
  .object({
    keepLast: z.number().int().min(1).max(1000),
    hourlyForHours: z
      .number()
      .int()
      .min(0)
      .max(24 * 30),
    dailyForDays: z.number().int().min(0).max(3650),
    protectedKindsDays: z.number().int().min(0).max(3650),
    maxBytesPerFile: z
      .number()
      .int()
      .min(1024 * 1024),
  })
  .strict();

export const prefsSchema = z
  .object({
    schema: z.literal(1),
    theme: z.enum(['system', 'light', 'dark']),
    autosaveDelayMs: z.number().int().min(300).max(60_000),
    backups: retentionSchema,
  })
  .strict();

export const prefsPatchSchema = z
  .object({
    theme: z.enum(['system', 'light', 'dark']).optional(),
    autosaveDelayMs: z.number().int().min(300).max(60_000).optional(),
    backups: retentionSchema.partial().strict().optional(),
  })
  .strict();

export const recoveryEntrySchema = z
  .object({
    schema: z.literal(1),
    docId: docIdSchema,
    kind: z.enum(['file', 'untitled']),
    originalPath: absPathSchema.nullable(),
    title: z.string().max(512),
    updatedAt: z.string(),
    sceneKey: z.string().max(256),
    content: contentSchema,
  })
  .strict();

export const recentSchema = z
  .object({ schema: z.literal(1), paths: z.array(absPathSchema).max(50) })
  .strict();
