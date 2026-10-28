import { describe, expect, it } from 'vitest';
import type { SnapshotInfo, SnapshotKind } from '../../shared/model';
import { planRetention } from './retention';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 28, 12, 0, 0);
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let seq = 0;
function snap(ageMs: number, kind: SnapshotKind = 'save', bytes = 100): SnapshotInfo {
  const createdMs = NOW - ageMs;
  return {
    id: `s${seq++}`,
    createdMs,
    createdAt: new Date(createdMs).toISOString(),
    kind,
    elementCount: 1,
    hash: '0'.repeat(16),
    bytes,
  };
}
const policy = {
  keepLast: 3,
  hourlyForHours: 24,
  dailyForDays: 14,
  protectedKindsDays: 14,
  maxBytesPerFile: 1e9,
};

describe('planRetention', () => {
  it('handles empty input', () => {
    expect(planRetention([], NOW, policy, utcDay)).toEqual({ keep: [], drop: [] });
  });

  it('keeps the newest N regardless of age', () => {
    const s = [snap(40 * DAY), snap(41 * DAY), snap(42 * DAY), snap(43 * DAY)];
    const plan = planRetention(s, NOW, policy, utcDay);
    expect(plan.keep.map((x) => x.id)).toEqual([s[0]!.id, s[1]!.id, s[2]!.id]);
    expect(plan.drop).toEqual([s[3]]);
  });

  it('keeps the newest per hour within 24h', () => {
    // 10 saves in the same hour, 2 hours ago (beyond keepLast=3 newest elsewhere)
    const newest = [snap(1 * MIN), snap(2 * MIN), snap(3 * MIN)];
    const hourBase = NOW - 2 * HOUR;
    const sameHour = Array.from({ length: 10 }, (_, i) =>
      snap(NOW - (Math.floor(hourBase / HOUR) * HOUR + (59 - i) * MIN)),
    );
    const plan = planRetention([...newest, ...sameHour], NOW, policy, utcDay);
    const keptFromHour = plan.keep.filter((k) => sameHour.includes(k));
    expect(keptFromHour).toHaveLength(1);
    expect(keptFromHour[0]).toBe(sameHour[0]); // newest in that hour
  });

  it('keeps the newest per day within 14 days and drops older', () => {
    const newest = [snap(1 * MIN), snap(2 * MIN), snap(3 * MIN)];
    const day3a = snap(3 * DAY);
    const day3b = snap(3 * DAY + HOUR);
    const day20 = snap(20 * DAY);
    const plan = planRetention([...newest, day3a, day3b, day20], NOW, policy, utcDay);
    expect(plan.keep).toContain(day3a);
    expect(plan.drop).toContain(day3b);
    expect(plan.drop).toContain(day20);
  });

  it('protects guard snapshots for 14 days even when buckets would drop them', () => {
    const newest = [snap(1 * MIN), snap(2 * MIN), snap(3 * MIN)];
    // An empty save after a confirmed deletion is newest in its hour; the
    // pre-shrink snapshot in the same hour must survive.
    const emptySave = snap(2 * HOUR);
    const preShrink = snap(2 * HOUR + MIN, 'pre-shrink');
    const oldGuard = snap(15 * DAY, 'pre-session');
    const plan = planRetention([...newest, emptySave, preShrink, oldGuard], NOW, policy, utcDay);
    expect(plan.keep).toContain(preShrink);
    expect(plan.drop).toContain(oldGuard);
  });

  it('enforces the byte cap oldest-first, sparing the newest five and fresh guards', () => {
    const s = [
      snap(1 * MIN, 'save', 100),
      snap(2 * MIN, 'save', 100),
      snap(3 * MIN, 'save', 100),
      snap(4 * MIN, 'save', 100),
      snap(5 * MIN, 'save', 100),
      snap(2 * HOUR, 'pre-shrink', 100),
      snap(3 * DAY, 'save', 100),
      snap(4 * DAY, 'save', 100),
    ];
    const plan = planRetention(s, NOW, { ...policy, keepLast: 20, maxBytesPerFile: 650 }, utcDay);
    expect(plan.keep).toHaveLength(6);
    expect(plan.drop.map((x) => x.id)).toEqual([s[6]!.id, s[7]!.id]);
    expect(plan.keep).toContain(s[5]);
  });

  it('is idempotent', () => {
    const s = Array.from({ length: 200 }, (_, i) => snap(i * 37 * MIN));
    const first = planRetention(s, NOW, policy, utcDay);
    const second = planRetention(first.keep, NOW, policy, utcDay);
    expect(second.drop).toEqual([]);
    expect(second.keep).toEqual(first.keep);
  });
});
