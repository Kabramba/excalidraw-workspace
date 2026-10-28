// Counters used by e2e tests to prove hidden tabs do no work. Cheap enough to
// keep in production builds; only exposed on window when EXW_TEST is set.

const changes = new Map<string, number>();
const renders = new Map<string, number>();

export const stats = {
  change(tabId: string): void {
    changes.set(tabId, (changes.get(tabId) ?? 0) + 1);
  },
  render(tabId: string): void {
    renders.set(tabId, (renders.get(tabId) ?? 0) + 1);
  },
  snapshot(): { changes: Record<string, number>; renders: Record<string, number> } {
    return { changes: Object.fromEntries(changes), renders: Object.fromEntries(renders) };
  },
};
