const eventTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
})

// Repeat the tags only when the set changes. Keep the entire cell paintable.
export function CalendarTags({ conflict }) {
  if (!conflict?.changed) return null
  const events = conflict.events
  return (
    <span aria-hidden="true" className="absolute inset-x-1 top-0.5 z-[1] flex gap-0.5 pointer-events-none">
      {events.slice(0, 2).map((event, index) => (
        <span key={index} className="avails-grid-event min-w-0 flex-1 truncate rounded px-1 font-medium leading-tight">
          {event.title}
        </span>
      ))}
      {events.length > 2 && <span className="avails-grid-event rounded px-0.5 leading-tight">+{events.length - 2}</span>}
    </span>
  )
}

export function CalendarConflicts({ entries }) {
  if (!entries.length) return null
  return (
    <details className="rounded-sm border border-input p-3">
      <summary className="min-h-11 cursor-pointer py-3 text-base font-medium text-foreground">
        Calendar conflicts ({entries.length})
      </summary>
      <ul className="space-y-3 pt-2 text-sm text-foreground-secondary">
        {entries.map((entry, index) => (
          <li key={index} className="wrap-anywhere">
            <span className="font-medium text-foreground">{eventTime.formatRange(entry.start, entry.end)}</span>
            {' — '}{entry.title}
          </li>
        ))}
      </ul>
    </details>
  )
}
