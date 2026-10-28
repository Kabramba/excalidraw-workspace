// Types shared by main, preload and renderer. Runtime validation lives in ipc.ts.

export type DocId = string;
export type SnapshotId = string;

export const DOC_ID_RE = /^d_[0-9a-f]{32}$/;
export const SNAPSHOT_ID_RE =
  /^\d{8}T\d{9}Z_(save|pre-session|pre-shrink|pre-reload|pre-restore|recovered|corrupt)_e\d{6}_[0-9a-f]{16}$/;

export const MAX_CONTENT_BYTES = 256 * 1024 * 1024;

export interface DiskRevision {
  mtimeMs: number;
  size: number;
  sha256: string;
}

export type SnapshotKind =
  | 'save'
  | 'pre-session'
  | 'pre-shrink'
  | 'pre-reload'
  | 'pre-restore'
  | 'recovered'
  | 'corrupt';

export interface SnapshotInfo {
  id: SnapshotId;
  createdAt: string; // ISO 8601
  createdMs: number;
  kind: SnapshotKind;
  elementCount: number;
  hash: string; // first 16 hex chars of sha256
  bytes: number; // compressed size on disk
}

export type LoadErrorReason = 'invalid-json' | 'not-excalidraw' | 'too-large' | 'unreadable';

export type OpenResult =
  | {
      status: 'opened';
      docId: DocId;
      path: string;
      displayName: string;
      content: string;
      revision: DiskRevision;
    }
  | { status: 'already-open'; docId: DocId; path: string }
  | {
      status: 'load-error';
      docId: DocId;
      path: string;
      displayName: string;
      reason: LoadErrorReason;
      message: string;
      backupCount: number;
    }
  | { status: 'rejected'; path: string; reason: string };

export type SaveReason = 'auto' | 'manual' | 'tab-blur' | 'window-blur' | 'quit';

export interface SaveRequest {
  docId: DocId;
  content: string;
  sceneKey: string;
  reason: SaveReason;
  confirm?: {
    shrink?: SnapshotId;
    overwriteExternal?: boolean;
    recreateMissing?: boolean;
  };
}

export type SaveErrorCode = 'EACCES' | 'EROFS' | 'ENOSPC' | 'EIO' | 'ENOENT_DIR' | 'UNKNOWN';

export type SaveResult =
  | { status: 'saved'; revision: DiskRevision; sceneKey: string; wrote: boolean }
  | { status: 'conflict'; diskRevision: DiskRevision | null }
  | {
      status: 'needs-confirmation';
      kind: 'shrink';
      snapshotId: SnapshotId;
      onDiskCount: number;
      newCount: number;
    }
  | { status: 'error'; code: SaveErrorCode; message: string; retryable: boolean }
  | {
      status: 'refused';
      reason: 'load-error-doc' | 'unknown-doc' | 'invalid-content' | 'untitled';
    };

export type SaveAsResult =
  | { status: 'saved'; docId: DocId; path: string; displayName: string; revision: DiskRevision }
  | { status: 'cancelled' }
  | { status: 'refused'; reason: 'target-open' | 'invalid-content' | 'unknown-doc' | 'bad-path' }
  | { status: 'error'; code: SaveErrorCode; message: string; retryable: boolean };

export type ExternalChange =
  | { docId: DocId; kind: 'modified'; revision: DiskRevision; parseError?: string }
  | { docId: DocId; kind: 'deleted' }
  | { docId: DocId; kind: 'renamed'; newPath: string };

export interface ViewState {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

export interface SessionTab {
  tabId: string;
  kind: 'file' | 'untitled';
  path?: string;
  docId?: DocId; // untitled: recovery id
  title?: string;
  view?: ViewState;
}

export interface SessionV1 {
  schema: 1;
  savedAt: string;
  window?: {
    bounds?: { x?: number; y?: number; width: number; height: number };
    maximized?: boolean;
  };
  activeTabId: string | null;
  tabs: SessionTab[];
}

export type ThemePref = 'system' | 'light' | 'dark';

export interface RetentionPolicy {
  keepLast: number;
  hourlyForHours: number;
  dailyForDays: number;
  protectedKindsDays: number;
  maxBytesPerFile: number;
}

export interface Prefs {
  schema: 1;
  theme: ThemePref;
  autosaveDelayMs: number;
  backups: RetentionPolicy;
}

export interface RecoveryEntry {
  schema: 1;
  docId: DocId;
  kind: 'file' | 'untitled';
  originalPath: string | null;
  title: string;
  updatedAt: string;
  sceneKey: string;
  content: string;
}

export interface RecoveredDoc {
  docId: DocId;
  kind: 'file' | 'untitled';
  title: string;
  path: string | null;
  updatedAt: string;
  sceneKey: string;
  content: string;
}
