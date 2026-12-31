import test from 'node:test'
import assert from 'node:assert/strict'
import { calendarConflicts } from '../src/lib/calendarConflicts.js'

const date = '2032-04-01'
const local = time => Date.parse(date + 'T' + time)
const event = (start, end, title = 'Review') => ({ title, start: local(start), end: local(end) })

test('15-minute rows use half-open intervals and keep separate events with identical names', () => {
  const events = [event('09:15', '09:31'), event('09:07', '09:16'), event('08:45', '09:00')]
  const { slots, entries } = calendarConflicts(events, [date], ['09:00', '09:15', '09:30', '09:45'], 15)
  assert.deepEqual(entries, [events[1], events[0]])
  assert.deepEqual(slots.get(date + 'T09:15').events, entries)
  assert.deepEqual(slots.get(date + 'T09:30').events, [events[0]])
  assert.equal(slots.has(date + 'T09:45'), false)
})

test('hour slots can start off the hour, with one readout per event on the current page', () => {
  const events = [event('08:58', '10:30'), event('10:14', '10:15'), event('10:15', '10:16')]
  const times = ['09:15', '10:15']
  const { slots, entries } = calendarConflicts(events, [date], times, 60)
  assert.equal(entries.length, 3)
  assert.deepEqual(slots.get(date + 'T09:15').events, events.slice(0, 2))
  assert.deepEqual(slots.get(date + 'T10:15').events, [events[0], events[2]])
  assert.equal(calendarConflicts(events, ['2032-04-02'], times, 60).entries.length, 0)
})
