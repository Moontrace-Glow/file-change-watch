import type { ChangeEvent, DisplayKind, LayerCounts, Stat } from './types.js';

export const PRIORITY: Record<DisplayKind, number> = {
  writing: 5,
  added: 4,
  modified: 3,
  renamed: 2,
  deleted: 1
};

export function emptyCounts(): LayerCounts {
  return { added: 0, modified: 0, deleted: 0, writing: 0 };
}

export function aggregateStats(children: Stat[]): Stat {
  const counts = emptyCounts();
  let top: DisplayKind = 'modified';
  let topScore = -1;
  for (const child of children) {
    counts.added += child.counts.added;
    counts.modified += child.counts.modified;
    counts.deleted += child.counts.deleted;
    counts.writing += child.counts.writing;
    const score = PRIORITY[child.kind];
    if (score > topScore) {
      topScore = score;
      top = child.kind;
    }
  }
  return { kind: top, counts };
}

export function eventToStat(event: Pick<ChangeEvent, 'kind' | 'writing'>): Stat {
  const counts = emptyCounts();
  const kind: DisplayKind = event.writing ? 'writing' : event.kind;
  if (kind === 'writing') counts.writing++;
  else if (kind in counts) counts[kind as keyof LayerCounts]++;
  return { kind, counts };
}

export function summarizeStates(states: Array<{ kind: DisplayKind }>): LayerCounts {
  const counts = emptyCounts();
  for (const s of states) {
    if (s.kind === 'writing') counts.writing++;
    else if (s.kind in counts) counts[s.kind as keyof LayerCounts]++;
  }
  return counts;
}
