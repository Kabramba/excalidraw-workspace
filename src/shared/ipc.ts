import { CHANNELS, EVENTS } from './channels';
import { z } from 'zod';
import type {
  DocId,
  ExternalChange,
  OpenResult,
  Prefs,
  SaveAsResult,
  SaveResult,
  SnapshotInfo,
  ThemePref,
  ViewState,
} from './model';
import {
  absPathSchema,
  contentSchema,
  docIdSchema,
  prefsPatchSchema,
  sessionSchema,
  snapshotIdSchema,
} from './schemas';

// ------------------------------------------------------------------ requests
// Every invoke channel has a strict schema; main rejects anything else.

const empty = z.object({}).strict();

export const requestSchemas = {
  'docs:openDialog': empty,
  'docs:openPaths': z.object({ paths: z.array(absPathSchema).min(1).max(64) }).strict(),
  'docs:openRecent': z.object({ path: absPathSchema }).strict(),
  'docs:newUntitled': z.object({ title: z.string().min(1).max(256) }).strict(),
  'docs:save': z
    .object({
      docId: docIdSchema,
      content: contentSchema,
      sceneKey: z.string().max(256),
      reason: z.enum(['auto', 'manual', 'tab-blur', 'window-blur', 'quit']),
      confirm: z
        .object({
          shrink: snapshotIdSchema.optional(),
          overwriteExternal: z.boolean().optional(),
          recreateMissing: z.boolean().optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),
  'docs:saveAs': z
    .object({
      docId: docIdSchema,
      content: contentSchema,
      sceneKey: z.string().max(256),
      asCopy: z.boolean(),
    })
    .strict(),
  'docs:reload': z.object({ docId: docIdSchema }).strict(),
  'docs:close': z.object({ docId: docIdSchema, discardRecovery: z.boolean() }).strict(),
  'docs:reportLoadFailure': z
    .object({ docId: docIdSchema, message: z.string().max(4096) })
    .strict(),
  'docs:reveal': z.object({ docId: docIdSchema }).strict(),
  'docs:followRename': z.object({ docId: docIdSchema }).strict(),
  'docs:checkExternal': z.object({ docId: docIdSchema }).strict(),
  'docs:snapshotBeforeRestore': z.object({ docId: docIdSchema }).strict(),
  'docs:restoreOverBroken': z.object({ docId: docIdSchema, snapshotId: snapshotIdSchema }).strict(),
  'backups:list': z.object({ docId: docIdSchema }).strict(),
  'backups:read': z.object({ docId: docIdSchema, snapshotId: snapshotIdSchema }).strict(),
  'recovery:put': z
    .object({
      docId: docIdSchema,
      content: contentSchema,
      sceneKey: z.string().max(256),
      title: z.string().max(512),
    })
    .strict(),
  'recovery:clear': z.object({ docId: docIdSchema }).strict(),
  'session:update': z.object({ session: sessionSchema }).strict(),
  'prefs:get': empty,
  'prefs:set': z.object({ patch: prefsPatchSchema }).strict(),
  'library:load': empty,
  'library:save': z.object({ content: contentSchema }).strict(),
  'library:importPath': z.object({ path: absPathSchema }).strict(),
  'shell:openExternal': z.object({ url: z.string().max(4096) }).strict(),
  'app:bootstrap': empty,
  'app:flushDone': z.object({ requestId: z.string().max(64) }).strict(),
  'app:setDirtyCount': z.object({ count: z.number().int().min(0).max(10_000) }).strict(),
} as const;

export type Channel = keyof typeof requestSchemas;
export type RequestOf<C extends Channel> = z.infer<(typeof requestSchemas)[C]>;

/** One tab to restore at startup, in order (docs/PLAN.md §9.2). */
export type BootTab =
  | {
      kind: 'file';
      tabId?: string;
      view?: ViewState;
      open: OpenResult;
      recovered?: { content: string; updatedAt: string };
    }
  | {
      kind: 'untitled';
      tabId?: string;
      view?: ViewState;
      docId: DocId;
      title: string;
      recovered: { content: string; updatedAt: string };
    };

export interface BootstrapState {
  tabs: BootTab[];
  /** Index into `tabs` of the tab to activate. */
  activeIndex: number | null;
  prefs: Prefs;
  effectiveTheme: 'light' | 'dark';
  isTest: boolean;
}

export interface ResponseMap {
  'docs:openDialog': OpenResult[];
  'docs:openPaths': OpenResult[];
  'docs:openRecent': OpenResult;
  'docs:newUntitled': { docId: DocId };
  'docs:save': SaveResult;
  'docs:saveAs': SaveAsResult;
  'docs:reload': OpenResult;
  'docs:close': void;
  'docs:reportLoadFailure': void;
  'docs:reveal': void;
  'docs:followRename': { path: string; displayName: string } | null;
  'docs:checkExternal': ExternalChange | null;
  'docs:snapshotBeforeRestore': void;
  'docs:restoreOverBroken': OpenResult;
  'backups:list': SnapshotInfo[];
  'backups:read': { content: string };
  'recovery:put': void;
  'recovery:clear': void;
  'session:update': void;
  'prefs:get': Prefs;
  'prefs:set': Prefs;
  'library:load': string | null;
  'library:save': void;
  'library:importPath': { content: string } | { error: string };
  'shell:openExternal': void;
  'app:bootstrap': BootstrapState;
  'app:flushDone': void;
  'app:setDirtyCount': void;
}

// ------------------------------------------------------------------ events (main -> renderer)

export type MenuCommand =
  | 'new'
  | 'open'
  | 'save'
  | 'saveAs'
  | 'saveCopy'
  | 'close'
  | 'nextTab'
  | 'prevTab'
  | 'gotoTab'
  | 'lastTab'
  | 'restoreVersion'
  | 'reveal'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'exportImage'
  | 'focusEditor';

export interface EventMap {
  'menu:command': { command: MenuCommand; arg?: number };
  'docs:opened': OpenResult[];
  'docs:externalChange': ExternalChange;
  'app:flushRequest': { requestId: string; reason: 'quit' | 'window-blur' };
  'theme:changed': { effective: 'light' | 'dark'; source: ThemePref };
  'library:changed': { content: string };
  'recent:changed': { paths: string[] };
}

export type EventName = keyof EventMap;

/** The API exposed on window.exw by the preload. */
export interface ExwApi {
  invoke<C extends Channel>(channel: C, payload: RequestOf<C>): Promise<ResponseMap[C]>;
  on<E extends EventName>(event: E, cb: (payload: EventMap[E]) => void): () => void;
  getPathForFile(file: File): string;
}

// Compile-time checks that the plain lists in channels.ts match the maps above.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _channelsMatch: Same<(typeof CHANNELS)[number], Channel> = true;
const _eventsMatch: Same<(typeof EVENTS)[number], EventName> = true;
void _channelsMatch;
void _eventsMatch;
