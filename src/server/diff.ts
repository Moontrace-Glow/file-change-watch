export interface DiffLine {
  type: 'context' | 'add' | 'del';
  text: string;
}

export interface DiffResult {
  path: string;
  truncated: boolean;
  added: number;
  deleted: number;
  lines: DiffLine[];
}

const MAX_LINES = 600;

function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n');
}

export function computeLineDiff(before: string, after: string, maxLines = MAX_LINES): DiffResult {
  let a = splitLines(before);
  let b = splitLines(after);
  let truncated = false;
  if (a.length > maxLines) {
    a = a.slice(0, maxLines);
    truncated = true;
  }
  if (b.length > maxLines) {
    b = b.slice(0, maxLines);
    truncated = true;
  }

  const n = a.length;
  const m = b.length;
  if (n * m > 360_000) {
    const lines: DiffLine[] = [
      ...a.map((text) => ({ type: 'del' as const, text })),
      ...b.map((text) => ({ type: 'add' as const, text }))
    ];
    return { path: '', truncated: true, added: m, deleted: n, lines };
  }

  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  let added = 0;
  let deleted = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'context', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', text: a[i] });
      deleted++;
      i++;
    } else {
      lines.push({ type: 'add', text: b[j] });
      added++;
      j++;
    }
  }
  while (i < n) {
    lines.push({ type: 'del', text: a[i++] });
    deleted++;
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j++] });
    added++;
  }
  return { path: '', truncated, added, deleted, lines };
}
