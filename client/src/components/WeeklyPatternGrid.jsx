import { gridTime, usesDayPeriod } from '@/lib/gridPresentation'
import { Fragment, useState, useRef, useMemo, useEffect } from 'react'
import { cn } from '@/lib/utils'
import { useGridDates } from '@/lib/useGridDates'
import '../styles/avail-grid.css'

/**
 * WeeklyPatternGrid — paints a RECURRING weekly availability pattern
 * (Mon–Sun columns x time-of-day rows), unlike AvailGrid/SchedulingGrid which
 * paint specific calendar dates. Emits pattern.weekly = [{ day, startTime, endTime }]
 * (day: 0=Sun..6=Sat, matching JS Date#getDay() and the server's validator).
 *
 * Drag a rectangle across visible days. The first cell determines whether
 * the entire rectangle is added or cleared. Keyboard extension stays vertical.
 */

const SLOT_MINUTES = 30
const START_TIME = '07:00'
const END_TIME = '22:00'
// Column order is Mon..Sun for display; values match day: 0=Sun..6=Sat.
// Exported so pages summarizing a published pattern (StandingAvailability)
// can render day names in the same order without redefining this map.
export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]
export const DAY_LABELS = { 0: 'Sun', 1: 'Mon', 2: 'Tue', 3: 'Wed', 4: 'Thu', 5: 'Fri', 6: 'Sat' }
const EMPTY_WEEKLY = []

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

function toHHMM(mins) {
  const h = String(Math.floor(mins / 60)).padStart(2, '0')
  const m = String(mins % 60).padStart(2, '0')
  return `${h}:${m}`
}

function generateTimes() {
  const times = []
  for (let m = toMinutes(START_TIME); m < toMinutes(END_TIME); m += SLOT_MINUTES) {
    times.push(toHHMM(m))
  }
  return times
}

// Expand windows [{day,startTime,endTime}] into a Set of "<day>T<slotStart>" cell keys.
function windowsToSlots(windows, times) {
  const timeSet = new Set(times)
  const set = new Set()
  for (const w of windows) {
    for (let m = toMinutes(w.startTime); m < toMinutes(w.endTime); m += SLOT_MINUTES) {
      const t = toHHMM(m)
      if (timeSet.has(t)) set.add(`${w.day}T${t}`)
    }
  }
  return set
}

// Collapse a Set of cell keys back into merged windows, one per contiguous run per day.
function slotsToWindows(selected) {
  const byDay = new Map()
  for (const key of selected) {
    const [dayStr, time] = key.split('T')
    const day = Number(dayStr)
    if (!byDay.has(day)) byDay.set(day, [])
    byDay.get(day).push(time)
  }
  const windows = []
  for (const [day, dayTimes] of byDay) {
    const sorted = [...dayTimes].sort()
    let start = sorted[0]
    let prevMinutes = toMinutes(sorted[0])
    for (let i = 1; i <= sorted.length; i++) {
      const cur = sorted[i]
      const curMinutes = cur ? toMinutes(cur) : null
      if (cur && curMinutes === prevMinutes + SLOT_MINUTES) {
        prevMinutes = curMinutes
        continue
      }
      windows.push({ day, startTime: start, endTime: toHHMM(prevMinutes + SLOT_MINUTES) })
      if (cur) {
        start = cur
        prevMinutes = curMinutes
      }
    }
  }
  windows.sort((a, b) => a.day - b.day || a.startTime.localeCompare(b.startTime))
  return windows
}

export default function WeeklyPatternGrid({ value, onChange }) {
  // Stable default — never pass new [] inline as a prop default (unstable
  // reference feeds useMemo below and would re-derive `selected` every render).
  value = value || EMPTY_WEEKLY

  const gridRef = useRef(null)
  const [page, setPage] = useState(0)
  const dayPages = useGridDates(DAY_ORDER, gridRef)
  const pageIndex = Math.min(page, Math.max(0, dayPages.length - 1))
  const days = dayPages[pageIndex] || DAY_ORDER
  const times = useMemo(() => generateTimes(), [])

  const selected = useMemo(() => windowsToSlots(value, times), [value, times])

  const drag = useRef(null)
  const scrollRef = useRef(null)
  const [dragState, setDragState] = useState(null) // { pending: Set<string>, removing: boolean } | null
  const [focusCell, setFocusCell] = useState({ row: 0, col: 0 }) // roving tabindex
  const kbAnchor = useRef(null)

  // A column can refer to a different weekday after pagination or resize.
  useEffect(() => {
    kbAnchor.current = null
    if (drag.current && drag.current.days !== days) {
      drag.current = null
      setDragState(null)
    }
  }, [days])

  function rectangle(start, end) {
    const keys = new Set()
    for (let row = Math.min(start.row, end.row); row <= Math.max(start.row, end.row); row++) {
      for (let col = Math.min(start.col, end.col); col <= Math.max(start.col, end.col); col++) {
        keys.add(`${days[col]}T${times[row]}`)
      }
    }
    return keys
  }

  function handlePointerDown(e, row, col) {
    if (drag.current || e.button !== 0 || !e.isPrimary) return
    e.preventDefault()
    gridRef.current.setPointerCapture(e.pointerId)
    kbAnchor.current = null
    const start = { row, col }
    setFocusCell(start)
    const removing = selected.has(`${days[col]}T${times[row]}`)
    drag.current = { id: e.pointerId, start, end: start, removing, days }
    setDragState({ pending: rectangle(start, start), removing })
  }

  // Capture keeps the gesture alive outside the initial cell. Hit-test the
  // pointer because touch and captured mouse events target the grid itself.
  function updateEnd(active) {
    const cell = document.elementFromPoint(active.x, active.y)?.closest('[data-row]')
    if (!cell || !gridRef.current.contains(cell)) return
    const row = Number(cell.dataset.row)
    const col = Number(cell.dataset.col)
    if (row === active.end.row && col === active.end.col) return
    active.end = { row, col }
    setDragState({ pending: rectangle(active.start, active.end), removing: active.removing })
  }

  function moveDrag(e) {
    const active = drag.current
    if (active?.id !== e.pointerId || active.days !== days) return
    active.x = e.clientX
    active.y = e.clientY
    updateEnd(active)
  }

  function finishDrag(e) {
    const active = drag.current
    if (active?.id !== e.pointerId) return
    drag.current = null
    setDragState(null)
    if (e.type !== 'pointerup' || active.days !== days) return
    const next = new Set(selected)
    for (const key of rectangle(active.start, active.end)) {
      if (active.removing) next.delete(key)
      else next.add(key)
    }
    onChange?.(slotsToWindows(next))
  }

  // A working day is taller than the desktop scroll frame. Keep extending
  // the preview while the pointer rests at its edge, below the sticky header.
  const dragging = dragState !== null
  useEffect(() => {
    if (!dragging) return
    const frame = scrollRef.current
    if (frame.scrollHeight <= frame.clientHeight) return
    const timer = setInterval(() => {
      const active = drag.current
      if (!active || active.days !== days || active.y == null) return
      const { left, right, top, bottom } = frame.getBoundingClientRect()
      if (active.x < left || active.x > right || active.y < top || active.y > bottom) return
      const header = gridRef.current.firstElementChild.offsetHeight
      const direction = active.y > bottom - 24 ? 1 : active.y < top + header + 24 ? -1 : 0
      if (!direction) return
      frame.scrollTop += direction * 16
      updateEnd(active)
    }, 50)
    return () => clearInterval(timer)
  }, [dragging, days, times])

  // Keyboard navigation (WCAG 2.1.1) — roving tabindex, arrows move, Space/Enter
  // toggles one cell, Shift+Up/Down extends a block from the anchor's column,
  // applying the anchor's original state (add or remove) to the whole block.
  const fRow = Math.min(focusCell.row, Math.max(0, times.length - 1))
  const fCol = Math.min(focusCell.col, Math.max(0, days.length - 1))

  function focusCellAt(row, col) {
    gridRef.current?.querySelector(`[data-row="${row}"][data-col="${col}"]`)?.focus()
  }

  function handleGridKeyDown(e) {
    if (drag.current) return
    const maxRow = times.length - 1
    const maxCol = days.length - 1
    let r = fRow
    let c = fCol
    if (e.key === 'ArrowUp') r = Math.max(0, fRow - 1)
    else if (e.key === 'ArrowDown') r = Math.min(maxRow, fRow + 1)
    else if (e.key === 'ArrowLeft') c = Math.max(0, fCol - 1)
    else if (e.key === 'ArrowRight') c = Math.min(maxCol, fCol + 1)
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      const key = `${days[fCol]}T${times[fRow]}`
      kbAnchor.current = { row: fRow, col: fCol, wasSelected: selected.has(key) }
      const next = new Set(selected)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      onChange?.(slotsToWindows(next))
      return
    } else {
      return
    }
    e.preventDefault()
    if (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      if (!kbAnchor.current || kbAnchor.current.col !== fCol) {
        const anchorKey = `${days[fCol]}T${times[fRow]}`
        kbAnchor.current = { row: fRow, col: fCol, wasSelected: selected.has(anchorKey) }
      }
      const col = kbAnchor.current.col
      const day = days[col]
      const lo = Math.min(kbAnchor.current.row, r)
      const hi = Math.max(kbAnchor.current.row, r)
      const next = new Set(selected)
      for (let i = lo; i <= hi; i++) {
        const k = `${day}T${times[i]}`
        if (kbAnchor.current.wasSelected) next.delete(k)
        else next.add(k)
      }
      onChange?.(slotsToWindows(next))
    }
    setFocusCell({ row: r, col: c })
    requestAnimationFrame(() => focusCellAt(r, c))
  }

  const windowCount = value.length
  const dayCount = new Set(value.map((w) => w.day)).size

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          Drag across days and times to mark when you’re free. Start on a marked slot to clear a block.
        </p>
        {windowCount > 0 && (
          <div className="flex items-center gap-3 shrink-0">
            <span className="text-sm font-medium text-primary">
              {windowCount} {windowCount === 1 ? 'window' : 'windows'} across {dayCount} {dayCount === 1 ? 'day' : 'days'}
            </span>
            <button
              type="button"
              onClick={() => onChange?.([])}
              className="text-sm text-muted-foreground hover:text-foreground underline underline-offset-2 transition-colors"
            >
              Clear all
            </button>
          </div>
        )}
      </div>

      {dayPages.length > 1 && (
        <div className="grid grid-cols-2 gap-2 text-sm">
          <span className="col-span-2 text-center" aria-live="polite">{DAY_LABELS[days[0]]} – {DAY_LABELS[days[days.length - 1]]} · {pageIndex + 1} of {dayPages.length}</span>
          <button type="button" aria-label="Show previous days" disabled={pageIndex === 0} onClick={() => setPage(pageIndex - 1)} className="min-h-11 px-1 border border-input rounded-sm disabled:opacity-50">Previous</button>
          <button type="button" aria-label="Show next days" disabled={pageIndex === dayPages.length - 1} onClick={() => setPage(pageIndex + 1)} className="min-h-11 px-1 border border-input rounded-sm disabled:opacity-50">Next</button>
        </div>
      )}
      <div className="avails-weekly-frame select-none overflow-hidden rounded-sm border border-input">
        <div
          ref={scrollRef}
          className="avails-weekly-scroll overflow-auto max-h-[28rem]"
          style={{ cursor: 'crosshair' }}
        >
          <div
            ref={gridRef}
            role="group"
            aria-label="Weekly availability painter. Use arrow keys to move, Space to toggle a slot, Shift with up or down to extend a block."
            onKeyDown={handleGridKeyDown}
            onPointerMove={moveDrag}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onLostPointerCapture={finishDrag}
            className="grid w-full"
            style={{
              gridTemplateColumns: `var(--avails-grid-time-width) repeat(${days.length}, minmax(0, 1fr))`,
            }}
          >
            {/* Header — sticky so day labels stay visible while scrolling a tall grid */}
            <div className="sticky top-0 z-[2] bg-background" />
            {days.map((day) => (
              <div
                key={day}
                className="sticky top-0 z-[2] flex flex-col items-center gap-0.5 pb-2 pt-1 text-center bg-background"
              >
                <span className="avails-grid-label font-medium text-muted-foreground">
                  {DAY_LABELS[day]}
                </span>
              </div>
            ))}

            {/* Rows */}
            {times.map((time, rowIdx) => (
              <Fragment key={time}>
                <div className={cn('flex items-start justify-end', usesDayPeriod ? 'pr-1' : 'pr-2', rowIdx > 0 && '-mt-[0.4375rem]')}>
                  <span
                    data-period={usesDayPeriod || undefined}
                    className={cn(
                      'avails-grid-time tabular-nums',
                      time.endsWith(':00') ? 'text-foreground font-medium' : 'text-muted-foreground'
                    )}
                  >
                    {gridTime(time)}
                  </span>
                </div>
                {days.map((day, colIdx) => {
                  const key = `${day}T${time}`
                  const isSelected = selected.has(key)
                  const isPendingAdd = dragState && !dragState.removing && dragState.pending.has(key)
                  const isPendingRemove = dragState && dragState.removing && dragState.pending.has(key)
                  const cellLabel =
                    `${DAY_LABELS[day]} at ${gridTime(time)}` + (isSelected ? ', selected' : ', not selected')

                  return (
                    <div
                      key={key}
                      data-row={rowIdx}
                      data-col={colIdx}
                      role="button"
                      aria-label={cellLabel}
                      aria-pressed={isSelected}
                      tabIndex={rowIdx === fRow && colIdx === fCol ? 0 : -1}
                      className={cn(
                        'avail-cell touch-none',
                        time.endsWith(':00') && rowIdx > 0 && 'avail-cell--hour',
                        !isSelected && !isPendingAdd && !isPendingRemove && 'avail-cell--empty',
                        isPendingAdd && 'avail-cell--pending-add',
                        isPendingRemove && 'avail-cell--pending-remove',
                        isSelected && !isPendingAdd && !isPendingRemove && 'avail-cell--mine',
                      )}
                      onPointerDown={(e) => handlePointerDown(e, rowIdx, colIdx)}
                    />
                  )
                })}
              </Fragment>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
