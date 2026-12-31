import { DateTime } from 'luxon'

const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone

export function getViewerTimezone() {
  return viewerTz
}

const pad = n => String(n).padStart(2, '0')
function minutes(time) {
  if (typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/.test(time)) return NaN
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

// The grid is a union of local dates and clock rows. Only intersections in
// byViewer are real slots. Never infer a vote by reversing a wall-clock range.
export function convertPollTimesToViewer(dates, timeRange, creatorTz, slotMinutes, zone = viewerTz) {
  const byCreator = new Map()
  const byViewer = new Map()
  const localDates = new Set()
  const rows = new Set()
  const start = minutes(timeRange.start)
  const end = minutes(timeRange.end)
  const step = Number(slotMinutes)
  for (const date of dates) {
    if (!Number.isInteger(step) || step <= 0 || !(start < end)) break
    const day = DateTime.fromISO(date, { zone: creatorTz || zone })
    if (!day.isValid) continue
    for (let minute = start; minute < end; minute += step) {
      const hour = Math.floor(minute / 60)
      const source = day.set({ hour, minute: minute % 60 })
      // Luxon rolls nonexistent spring-forward times into the next hour.
      if (source.hour !== hour || source.minute !== minute % 60) continue
      const creatorKey = date + 'T' + pad(hour) + ':' + pad(minute % 60)
      const local = source.setZone(zone)
      const localDate = local.toISODate()
      // Local ISO keys normally parse to the earlier occurrence. Qualify the
      // second occurrence so calendar matching and scheduling stay unambiguous.
      const repeated = local.getPossibleOffsets()[0].toMillis() !== local.toMillis()
      const row = pad(local.hour) + ':' + pad(local.minute) + (repeated ? local.toFormat('ZZ') : '')
      const key = localDate + 'T' + row
      byCreator.set(creatorKey, key)
      byViewer.set(key, creatorKey)
      localDates.add(localDate)
      rows.add(row)
    }
  }
  const times = [...rows].sort((a, b) =>
    Number(a.slice(0, 2)) - Number(b.slice(0, 2)) || a.length - b.length || a.localeCompare(b))
  return {
    dates: [...localDates].sort(), times, byViewer,
    toViewer: slots => Array.from(slots || [], key => byCreator.get(key)).filter(Boolean),
    toCreator: slots => Array.from(slots, key => byViewer.get(key)).filter(Boolean),
  }
}
