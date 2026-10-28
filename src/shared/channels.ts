// Plain lists (no zod) so the preload bundle stays tiny. ipc.ts checks at the
// type level that these match the schema map.

export const CHANNELS = [
  'docs:openDialog',
  'docs:openPaths',
  'docs:openRecent',
  'docs:newUntitled',
  'docs:save',
  'docs:saveAs',
  'docs:reload',
  'docs:close',
  'docs:reportLoadFailure',
  'docs:reveal',
  'docs:followRename',
  'docs:checkExternal',
  'docs:snapshotBeforeRestore',
  'docs:restoreOverBroken',
  'backups:list',
  'backups:read',
  'recovery:put',
  'recovery:clear',
  'session:update',
  'prefs:get',
  'prefs:set',
  'library:load',
  'library:save',
  'library:importPath',
  'shell:openExternal',
  'app:bootstrap',
  'app:flushDone',
  'app:setDirtyCount',
] as const;

export const EVENTS = [
  'menu:command',
  'docs:opened',
  'docs:externalChange',
  'app:flushRequest',
  'theme:changed',
  'library:changed',
  'recent:changed',
] as const;

export const IPC_PREFIX = 'exw:';
