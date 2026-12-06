/**
 * Compact line-level diff for MEMORY.md hot-sync (saves tokens on mid-conversation updates).
 */

function lcsOps(a, b) {
  const n = a.length;
  const m = b.length;
  // Cap DP table size for safety (MEMORY.md is normally < 400 lines)
  if (n * m > 250000) return null;

  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: "eq", line: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "del", line: a[i] });
      i++;
    } else {
      ops.push({ type: "add", line: b[j] });
      j++;
    }
  }
  while (i < n) {
    ops.push({ type: "del", line: a[i++] });
  }
  while (j < m) {
    ops.push({ type: "add", line: b[j++] });
  }
  return ops;
}

export function computeMemoryDelta(oldText, newText) {
  const prev = String(oldText ?? "").replace(/\r\n/g, "\n").trim();
  const next = String(newText ?? "").replace(/\r\n/g, "\n").trim();

  if (prev === next) {
    return { changed: false, mode: "none", text: "", savedChars: next.length };
  }
  if (!prev) {
    return { changed: true, mode: "full", text: next, savedChars: 0 };
  }

  const a = prev.split("\n");
  const b = next.split("\n");

  // O(N) common prefix & suffix trimming so large MEMORY.md files with small edits stay fast & compact
  let prefixLen = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefixLen < minLen && a[prefixLen] === b[prefixLen]) {
    prefixLen++;
  }
  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    a[a.length - 1 - suffixLen] === b[b.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const midOps = lcsOps(
    a.slice(prefixLen, a.length - suffixLen),
    b.slice(prefixLen, b.length - suffixLen)
  );
  if (!midOps) {
    return { changed: true, mode: "full", text: next, savedChars: 0 };
  }

  const ops = [
    ...a.slice(0, prefixLen).map((line) => ({ type: "eq", line })),
    ...midOps,
    ...a.slice(a.length - suffixLen).map((line) => ({ type: "eq", line }))
  ];

  // Build compact hunks with 1 line of surrounding context
  const changedIndices = new Set();
  ops.forEach((op, idx) => {
    if (op.type !== "eq") {
      if (idx > 0) changedIndices.add(idx - 1);
      changedIndices.add(idx);
      if (idx + 1 < ops.length) changedIndices.add(idx + 1);
    }
  });

  const outLines = [];
  let inGap = false;
  for (let idx = 0; idx < ops.length; idx++) {
    if (!changedIndices.has(idx)) {
      if (!inGap) {
        outLines.push("...");
        inGap = true;
      }
      continue;
    }
    inGap = false;
    const op = ops[idx];
    const prefix = op.type === "add" ? "+ " : op.type === "del" ? "- " : "  ";
    outLines.push(prefix + op.line);
  }

  const diffText = outLines.join("\n");
  // Use diff only when genuinely smaller than full text
  if (diffText.length > 0 && diffText.length <= 4000 && diffText.length < next.length * 0.65) {
    return {
      changed: true,
      mode: "diff",
      text: diffText,
      savedChars: Math.max(0, next.length - diffText.length)
    };
  }

  return { changed: true, mode: "full", text: next, savedChars: 0 };
}
