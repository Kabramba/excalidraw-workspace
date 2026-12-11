import type { RetentionPolicy, SnapshotInfo, SnapshotKind } from '../../shared/model';

export const DEFAULT_RETENTION: RetentionPolicy = {
  keepLast: 20,
  hourlyForHours: 24,
  dailyForDays: 14,
  protectedKindsDays: 14,
  maxBytesPerFile: 200 * 1024 * 1024,
};

/** Snapshots taken right before something risky; protected from bucket pruning. */
export const GUARD_KINDS: ReadonlySet<SnapshotKind> = new Set([
  'pre-session',
  'pre-shrink',
  'pre-reload',
  'pre-restore',
  'recovered',
  'corrupt',
]);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export function localDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export interface RetentionPlan {
  keep: SnapshotInfo[];
  drop: SnapshotInfo[];
}

/**
 * Pure retention planner (docs/PLAN.md §8). Keeps the newest N, the newest per
 * hour for the last day, the newest per local day for the last two weeks and
 * all guard snapshots for two weeks; then enforces a byte cap.
 */
export function planRetention(
  snapshots: readonly SnapshotInfo[],
  now: number,
  policy: RetentionPolicy = DEFAULT_RETENTION,
  dayKey: (ms: number) => string = localDayKey,
): RetentionPlan {
  const sorted = [...snapshots].sort((a, b) => b.createdMs - a.createdMs || (a.id < b.id ? 1 : -1));
  const keep = new Set<SnapshotInfo>();

  sorted.slice(0, Math.max(0, policy.keepLast)).forEach((s) => keep.add(s));

  const seenHours = new Set<number>();
  const seenDays = new Set<string>();
  for (const s of sorted) {
    const age = now - s.createdMs;
    if (age < policy.hourlyForHours * HOUR) {
      const h = Math.floor(s.createdMs / HOUR);
      if (!seenHours.has(h)) {
        seenHours.add(h);
        keep.add(s);
      }
    }
    if (age < policy.dailyForDays * DAY) {
      const d = dayKey(s.createdMs);
      if (!seenDays.has(d)) {
        seenDays.add(d);
        keep.add(s);
      }
    }
    if (GUARD_KINDS.has(s.kind) && age < policy.protectedKindsDays * DAY) keep.add(s);
  }

  // Byte cap: evict oldest first, never the newest five or a guard snapshot < 24 h old.
  let total = 0;
  for (const s of keep) total += s.bytes;
  if (total > policy.maxBytesPerFile) {
    const newestFive = new Set(sorted.slice(0, 5));
    const evictable = sorted
      .filter((s) => keep.has(s))
      .reverse()
      .filter((s) => !newestFive.has(s) && !(GUARD_KINDS.has(s.kind) && now - s.createdMs < DAY));
    for (const s of evictable) {
      if (total <= policy.maxBytesPerFile) break;
      keep.delete(s);
      total -= s.bytes;
    }
  }

  return {
    keep: sorted.filter((s) => keep.has(s)),
    drop: sorted.filter((s) => !keep.has(s)),
  };
}
