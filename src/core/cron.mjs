/**
 * Zero-dependency 5-field cron expression parser & matcher (local timezone).
 * Format: "minute hour day-of-month month day-of-week"
 * Supports: *, *\/n, a, a-b, a-b/n, comma-separated lists, and dow 7 == 0 (Sunday).
 */

function parseStrictInt(raw, context) {
  const s = String(raw ?? "").trim();
  if (!/^\d+$/.test(s)) {
    throw new Error(`Invalid cron integer (${context}): ${raw}`);
  }
  return Number(s);
}

function parseField(raw, min, max, isDow = false) {
  const token = String(raw || "").trim();
  if (!token) throw new Error("Empty cron field");
  const set = new Set();

  for (const part of token.split(",")) {
    const p = part.trim();
    if (!p) throw new Error(`Invalid cron part: ${raw}`);

    let rangePart = p;
    let step = 1;
    let hasSlash = false;
    if (p.includes("/")) {
      hasSlash = true;
      const slashParts = p.split("/");
      if (slashParts.length !== 2 || !slashParts[0].trim() || !slashParts[1].trim()) {
        throw new Error(`Invalid cron step syntax: ${p}`);
      }
      rangePart = slashParts[0].trim();
      step = parseStrictInt(slashParts[1], p);
      if (step <= 0) {
        throw new Error(`Invalid cron step: ${p}`);
      }
    }

    const effMax = isDow ? 7 : max;
    let start;
    let end;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const dashParts = rangePart.split("-");
      if (dashParts.length !== 2 || !dashParts[0].trim() || !dashParts[1].trim()) {
        throw new Error(`Invalid cron range: ${p}`);
      }
      start = parseStrictInt(dashParts[0], p);
      end = parseStrictInt(dashParts[1], p);
    } else {
      const val = parseStrictInt(rangePart, p);
      start = val;
      end = hasSlash ? effMax : val;
    }

    if (start < min || end > effMax || start > end) {
      throw new Error(`Cron field out of range (${min}-${max}): ${p}`);
    }

    for (let v = start; v <= end; v += step) {
      set.add(isDow && v === 7 ? 0 : v);
    }
  }
  return set;
}

export function parseCron(expr) {
  const cleaned = String(expr || "").trim().replace(/\s+/g, " ");
  const parts = cleaned.split(" ");
  if (parts.length !== 5) {
    throw new Error(`Cron expression must have 5 fields (got ${parts.length}): "${expr}"`);
  }
  return {
    raw: cleaned,
    minutes: parseField(parts[0], 0, 59),
    hours: parseField(parts[1], 0, 23),
    daysOfMonth: parseField(parts[2], 1, 31),
    months: parseField(parts[3], 1, 12),
    daysOfWeek: parseField(parts[4], 0, 6, true),
    domWildcard: parts[2] === "*" || parts[2].startsWith("*/"),
    dowWildcard: parts[4] === "*" || parts[4].startsWith("*/")
  };
}

export function validateCron(expr) {
  try {
    parseCron(expr);
    return { valid: true, error: null };
  } catch (e) {
    return { valid: false, error: e.message };
  }
}

export function matchesCron(exprOrParsed, date = new Date()) {
  const c = typeof exprOrParsed === "string" ? parseCron(exprOrParsed) : exprOrParsed;
  const minute = date.getMinutes();
  const hour = date.getHours();
  const dom = date.getDate();
  const month = date.getMonth() + 1;
  const dow = date.getDay();

  if (!c.minutes.has(minute)) return false;
  if (!c.hours.has(hour)) return false;
  if (!c.months.has(month)) return false;

  // Standard Vixie cron semantics: if both DOM and DOW are restricted, either matching fires
  if (!c.domWildcard && !c.dowWildcard) {
    return c.daysOfMonth.has(dom) || c.daysOfWeek.has(dow);
  }
  return c.daysOfMonth.has(dom) && c.daysOfWeek.has(dow);
}

/**
 * Returns YYYY-MM-DDTHH:MM local minute key to ensure at-most-once execution per minute.
 */
export function minuteSlotKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
