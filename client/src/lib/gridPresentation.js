// Fixed translucent vote layers: a lone vote never becomes opaque just because
// it is the poll's maximum. Leave the underlying slot structure visible.
export function slotOpacity(count) {
  if (!Number.isFinite(count) || count <= 0) return 0
  return Math.min(0.88, 1 - 0.78 ** count)
}

// An edit replaces the saved personal vote, rather than counting it twice.
// Read-only and focused-person views continue to show only saved responses.
export function slotLayerCount(count, { selected = false, saved = false, editable = false, preview = null } = {}) {
  const votes = Number.isFinite(count) ? Math.max(0, count) : 0
  if (!editable) return votes
  const own = preview === null ? selected : preview === 'add'
  return Math.max(0, votes - Number(saved)) + Number(own)
}

export function dateCapacity(width, rootSize = 16) {
  return Math.max(1, Math.min(7, Math.floor((width - 4 * rootSize) / (6 * rootSize))))
}

// Use the same participant lens in both dated heatmaps.
export function visibleResponses(responses, focusedName) {
  if (!focusedName) return responses
  const match = responses.find(response => response.name === focusedName)
  return match ? [match] : []
}

// Grid times are already in the intended zone. A fixed UTC anchor lets Intl
// apply the browser's clock convention without shifting the wall time again.
export const usesDayPeriod = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12
const clock = new Intl.DateTimeFormat(undefined, {
  timeZone: 'UTC', hour: usesDayPeriod ? 'numeric' : '2-digit', minute: '2-digit',
})

export function gridTime(time) {
  const [hour, minute] = time.slice(0, 5).split(':').map(Number)
  const label = clock.format(Date.UTC(2000, 0, 1, hour, minute))
  return time.length > 5 ? label + '②' : label
}

// Different local dates can have different rows after a timezone shift.
// Keep one real slot in the tab order even when paging into a sparse column.
export function validRow(dates, times, validSlots, row, col, direction = 0) {
  const valid = index => validSlots.has(dates[col] + 'T' + times[index])
  if (valid(row)) return row
  for (let delta = 1; delta < times.length; delta++) {
    if (direction >= 0 && row + delta < times.length && valid(row + delta)) return row + delta
    if (direction <= 0 && row >= delta && valid(row - delta)) return row - delta
  }
  return -1
}
