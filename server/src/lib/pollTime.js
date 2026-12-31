const TIME_RE = /^(\d{2}):(\d{2})$/;

export function timeToMinutes(value, { allowEndOfDay = false } = {}) {
  const match = typeof value === 'string' ? TIME_RE.exec(value) : null;
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24 || (hours === 24 && (!allowEndOfDay || minutes !== 0))) {
    return null;
  }
  return hours * 60 + minutes;
}

export function pollRangeError(range) {
  const start = timeToMinutes(range?.start);
  const end = timeToMinutes(range?.end, { allowEndOfDay: true });
  if (start === null || end === null) return 'timeRange requires start and end in HH:MM format';
  if (end <= start) return 'Latest time must be later than earliest time on the same day.';
  return null;
}
