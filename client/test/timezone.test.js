import { test } from 'node:test'
import assert from 'node:assert/strict'
import { convertPollTimesToViewer } from '../src/lib/timezone.js'

function grid(dates, start, end, viewer, creator = 'UTC') {
  return convertPollTimesToViewer(dates, { start, end }, creator, 30, viewer)
}

test('conversion uses each date offset, retains creator keys and excludes nonexistent combinations', () => {
  const result = grid(['2026-03-07', '2026-03-08'], '09:00', '10:00', 'America/New_York')
  assert.deepEqual(result.times, ['04:00', '04:30', '05:00', '05:30'])
  assert.equal(result.byViewer.get('2026-03-08T05:30'), '2026-03-08T09:30')
  assert.equal(result.byViewer.has('2026-03-07T05:30'), false)
  assert.equal(result.byViewer.size, 4)
})

test('fall-back hour retains two distinct instants and original votes', () => {
  const result = grid(['2026-11-01'], '05:00', '07:00', 'America/New_York')
  assert.equal(result.byViewer.size, 4)
  assert.deepEqual(result.toCreator(result.toViewer(['2026-11-01T05:30', '2026-11-01T06:30'])),
    ['2026-11-01T05:30', '2026-11-01T06:30'])
  assert.deepEqual(result.times.map(t => t.slice(0, 5)), ['01:00', '01:30', '01:00', '01:30'])
})

test('creator spring gap does not become a duplicate vote', () => {
  const result = grid(['2026-03-08'], '01:30', '03:30', 'UTC', 'America/New_York')
  assert.deepEqual(result.times, ['06:30', '07:00'])
  assert.equal(result.byViewer.get('2026-03-08T07:00'), '2026-03-08T03:00')
})

test('half-hour offsets shift dates backwards and an exclusive midnight adds no column', () => {
  const result = grid(['2026-04-01'], '04:30', '05:30', 'UTC', 'Asia/Kolkata')
  assert.deepEqual(result.dates, ['2026-03-31'])
  assert.deepEqual(result.times, ['23:00', '23:30'])
})
