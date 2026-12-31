// Keys are viewer-local wall times. Compare the actual poll intervals to
// calendar instants, including events starting between two grid lines.
export function calendarConflicts(events, dates, times, slotMinutes, validSlots) {
  const slots = new Map()
  const entries = new Set()
  if (!events.length) return { slots, entries: [] }

  const sorted = [...events].sort((a, b) => a.start - b.start || b.end - a.end)
  for (const date of dates) {
    let previous = []
    for (const time of times) {
      const key = date + 'T' + time
      if (validSlots && !validSlots.has(key)) {
        previous = []
        continue
      }
      const start = Date.parse(key)
      const end = start + slotMinutes * 60000
      const active = sorted.filter(event => event.start < end && event.end > start)
      if (active.length) {
        const changed = active.length !== previous.length || active.some((event, i) => event !== previous[i])
        slots.set(key, { events: active, changed, titles: active.map(event => event.title).join(', ') })
        for (const event of active) entries.add(event)
      }
      previous = active
    }
  }
  return { slots, entries: [...entries] }
}
