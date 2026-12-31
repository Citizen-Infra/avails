import { after, before, test } from 'node:test'
import { setTimeout as hold } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { build } from 'vite'
import { chromium } from 'playwright-core'

// Exercise the built app without a server. Every request is answered locally
// or aborted, including analytics, identity scripts and calendar requests.
const origin = 'https://avails.test'
const session = { did: 'did:plc:organizer', handle: 'organizer.test' }
const path = '/p/' + session.did + '/trial'
const dates = Array.from({ length: 7 }, (_, i) => '2032-04-0' + (i + 1))
let browser, assets

before(async () => {
  const { output } = await build({ logLevel: 'error', build: { write: false } })
  assets = new Map(output.map(file => ['/' + file.fileName, file.code ?? file.source]))
  browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel: 'chrome' })
})
after(() => browser?.close())

async function openPoll(t, width = 360, start = path, { locale = 'en-GB', events = [] } = {}) {
  const page = await browser.newPage({
    viewport: { width, height: 850 }, hasTouch: width < 800, timezoneId: 'UTC', locale,
  })
  t.after(() => page.close())
  page.setDefaultTimeout(8000)
  let poll = { title: 'Team sync', dates, timeRange: { start: '09:00', end: '11:00' }, slotMinutes: 30, timezone: 'UTC' }
  const responses = [
    { name: 'Ada', slots: [dates[0] + 'T09:00'] },
    { name: 'Ben', slots: [dates[0] + 'T09:00', dates[0] + 'T09:30'] },
  ]
  await page.route('**/*', route => {
    const req = route.request()
    const url = new URL(req.url())
    const key = url.pathname
    const reply = json => route.fulfill({ json })
    if (url.origin === 'https://www.googleapis.com' && req.method() === 'GET') {
      return reply({ items: key.endsWith('/calendarList')
        ? [{ id: 'team', accessRole: 'writer', summary: 'Community organizing and quarterly planning calendar' }]
        : events })
    }
    if (url.origin !== origin) return route.abort()
    if (req.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body: assets.get('/index.html') })
    if (assets.has(key)) return route.fulfill({ body: assets.get(key),
      contentType: key.endsWith('.js') ? 'text/javascript' : key.endsWith('.css') ? 'text/css' : 'font/woff2' })
    if (key === '/api/auth/session') return reply(session)
    if (key === '/api/availability/mine') return reply({ records: [] })
    if (key === '/api/communities') return reply([])
    if (key === '/api/polls/my') return reply({ polls: [] })
    if (key === '/api/polls' && req.method() === 'POST') {
      poll = req.postDataJSON()
      responses.length = 0
      return reply({ did: session.did, rkey: 'trial' })
    }
    if (key === '/api/polls/' + session.did + '/trial/responses' && req.method() === 'POST') {
      responses.push({ ...req.postDataJSON(), uri: 'at://test/response/one' })
      return reply({ responseRkey: 'one' })
    }
    if (key === '/api/polls/' + session.did + '/trial') return reply({ poll, responses })
    return route.abort()
  })
  await page.clock.setFixedTime(new Date('2032-04-01T12:00:00Z'))
  await page.goto(origin + start)
  if (start !== '/') await cell(page).waitFor()
  return { page, responses }
}

const cell = (page, row = 0, col = 0) => page.locator(`[data-row="${row}"][data-col="${col}"]`)
const button = (page, name) => page.getByRole('button', { name, exact: true })
const pressed = page => page.locator('[data-row][aria-pressed=true]').count()

// Painting inserts a selection summary above the pager. Switching modes
// also moves the calendar disclosure. Settle the viewport before tapping.
async function tapAndWait(control, expected) {
  const input = await control.evaluateHandle(async element => {
    await document.fonts.ready
    element.scrollIntoView({ block: 'center', behavior: 'instant' })
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const events = []
    for (const type of ['pointerdown', 'pointerup', 'click']) {
      element.addEventListener(type, event => events.push(event.type), { once: true, capture: true })
    }
    return events
  })
  try {
    await control.tap()
    await expected.waitFor()
  } catch (error) {
    error.message += `\n${control} received [${await input.jsonValue()}]`
    throw error
  } finally {
    await input.dispose()
  }
}

async function touchDrag(page, start, end, finish = 'touchEnd') {
  const touch = await page.context().newCDPSession(page)
  async function drag(type, target) {
    const box = target && await target.boundingBox()
    await touch.send('Input.dispatchTouchEvent', {
      type, touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : [],
    })
  }
  try {
    await drag('touchStart', start)
    await drag('touchMove', end)
    // Lift a stationary finger. An immediate release produces GestureFlingStart
    // in Chrome, so the next tap can cancel the fling instead of clicking.
    if (finish === 'touchEnd') await hold(150)
    await drag(finish)
  } finally {
    await touch.detach()
  }
}

test('create a poll, paint availability, save and reload the results', async t => {
  const { page, responses } = await openPoll(t, 375, '/')
  await page.getByPlaceholder(/Team sync/).fill('Planning')
  await page.locator('button[data-day]:enabled').first().click()
  await button(page, 'Create poll').click()
  await page.getByRole('heading', { name: 'Planning' }).waitFor()
  await cell(page).tap()
  await button(page, 'Save').tap()
  await page.getByText('1 response', { exact: true }).waitFor()
  assert.equal(responses.length, 1)
  assert.equal(responses[0].name, session.handle)
  assert.deepEqual(responses[0].slots, ['2032-04-01T09:00'])
  await page.reload()
  await page.getByText('1 response', { exact: true }).waitFor()
  assert.match(await cell(page).getAttribute('aria-label'), /1 of 1 available, your availability/)
})

test('participant taps pin and clear once, mouse hover previews without pinning', async t => {
  const { page } = await openPoll(t)
  const ada = button(page, 'Ada')
  const layers = () => cell(page, 1).getAttribute('data-layer-count')
  assert.equal(await layers(), '1')
  await ada.dispatchEvent('mouseover', { relatedTarget: null })
  assert.equal(await layers(), '1', 'compatibility mouse events must not change the filter')
  await ada.tap()
  assert.equal(await ada.getAttribute('aria-pressed'), 'true')
  assert.equal(await layers(), '0')
  await ada.tap()
  assert.equal(await layers(), '1')
  await ada.hover()
  assert.equal(await layers(), '0')
  await page.mouse.move(1, 1)
  assert.equal(await layers(), '1')
})

test('seven dates fit beside the sidebar at 1024px', async t => {
  const { page } = await openPoll(t, 1024)
  assert.equal(await page.locator('[data-row="0"]').count(), 7)
  assert.equal((await cell(page).boundingBox()).height, 24)
})

for (const scheduling of [false, true]) {
  const mode = scheduling ? 'scheduling' : 'availability'
  test(mode + ' touch targets, date pagination and selection persistence', async t => {
    const { page } = await openPoll(t, 320)
    if (scheduling) await button(page, 'Schedule meeting').tap()
    assert.ok((await cell(page).boundingBox()).height >= 44)
    await cell(page).tap()
    for (const name of ['Show next dates', 'Show previous dates']) {
      const arrow = button(page, name)
      const box = await arrow.boundingBox()
      assert.ok(box.width >= 44 && box.height >= 44)
      await arrow.tap()
      assert.equal(await pressed(page), name === 'Show next dates' ? 0 : 1)
    }
    assert.equal(await cell(page).getAttribute('aria-pressed'), 'true')
  })

  test(mode + ' touch drag under implicit pointer capture', async t => {
    const { page } = await openPoll(t, 375)
    if (scheduling) await button(page, 'Schedule meeting').tap()
    await cell(page, 1).evaluate(el => el.scrollIntoView({ block: 'center' }))
    await touchDrag(page, cell(page), cell(page, 1, 1))
    assert.equal(await pressed(page), scheduling ? 2 : 4)
    assert.equal(await cell(page, 1).getAttribute('aria-pressed'), 'true')
  })

  test(mode + ' heatmap, drag and roving keyboard focus', async t => {
    const { page } = await openPoll(t, 1024)
    if (scheduling) await button(page, 'Schedule meeting').click()
    assert.match(await cell(page).getAttribute('aria-label'), /09:00, 2 of 2 available/)
    assert.equal(await cell(page, 1).getAttribute('data-layer-count'), '1')
    await cell(page).hover()
    await page.mouse.down()
    await cell(page, 1, 1).hover()
    await page.mouse.up()
    assert.equal(await pressed(page), scheduling ? 2 : 4)
    await cell(page).press('ArrowDown')
    await page.locator('[data-row="1"][data-col="0"]:focus').waitFor()
    await page.keyboard.press('Space')
    assert.equal(await pressed(page), scheduling ? 1 : 3)
    if (scheduling) {
      await page.keyboard.press('Shift+ArrowDown')
      assert.equal(await pressed(page), 2)
    }
  })
}

async function mockCalendar(page) {
  await page.evaluate(() => {
    window.google = { accounts: { oauth2: { initTokenClient: ({ callback }) => ({
      requestAccessToken: () => callback({ access_token: 'fixture' }),
    }) } } }
  })
}

test('scheduling instructions and actions fit with and without a writable calendar', async t => {
  const { page } = await openPoll(t, 320)
  await button(page, 'Schedule meeting').tap()
  const connect = button(page, 'Connect Google Calendar to add event')
  for (const picker of [false, true]) {
    if (picker) {
      await mockCalendar(page)
      await connect.tap()
    }
    const control = picker ? page.locator('select') : connect
    await control.waitFor()
    if (picker) await control.selectOption('team')
    for (const width of [320, 360, 390, 640, 1024, 1280]) {
      await page.setViewportSize({ width, height: 850 })
      for (const item of [page.getByText(/Tap a slot or drag vertically/), control, button(page, 'Cancel'), button(page, 'Schedule')]) {
        const box = await item.boundingBox()
        assert.ok(box && box.x >= 0 && box.x + box.width <= width, JSON.stringify({ width, picker, box }))
      }
      const bar = page.getByText(/Tap a slot or drag vertically/).locator('..')
      assert.ok(await bar.evaluate(el => el.scrollWidth <= el.clientWidth))
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    }
  }
  await button(page, 'Cancel').click()
  await button(page, 'Schedule meeting').waitFor()
})

test('scheduling keeps the visible dates, suspends draft controls and restores them on cancel', async t => {
  const { page } = await openPoll(t, 375)
  await button(page, 'Show next dates').tap()
  await cell(page).tap()
  const date = (await cell(page).getAttribute('aria-label')).split(' at ')[0]
  await button(page, 'Schedule meeting').tap()
  assert.ok((await cell(page).getAttribute('aria-label')).startsWith(date))
  assert.equal(await button(page, 'Save').count(), 0)
  assert.equal(await page.getByText(/Tap or drag on the grid/).count(), 0)
  assert.match(await page.locator(':focus').innerText(), /drag vertically.*one day.*replaces/is)
  assert.equal(await pressed(page), 0)
  await cell(page, 1).tap()
  await cell(page, 2, 1).tap()
  assert.equal(await pressed(page), 1)
  await button(page, 'Cancel').tap()
  await button(page, 'Save').waitFor()
  assert.equal(await page.locator(':focus').innerText(), 'Schedule meeting')
  assert.equal(await cell(page).getAttribute('aria-pressed'), 'true')
  assert.equal(await pressed(page), 1)
})

test('weekly paint adds and removes rectangles while preserving separate windows', async t => {
  const { page } = await openPoll(t, 1200, '/standing')
  assert.equal(await page.locator('[data-row="0"]').count(), 7)
  await cell(page, 0, 1).click()
  await cell(page, 3, 4).hover()
  await page.mouse.down()
  await cell(page, 2).hover()
  await page.mouse.up()
  assert.equal(await pressed(page), 11)
  await page.getByText('6 windows across 5 days').waitFor()
  await cell(page, 2).hover()
  await page.mouse.down()
  await cell(page, 3, 4).hover()
  await page.mouse.up()
  assert.equal(await pressed(page), 1)
  assert.equal(await cell(page, 0, 1).getAttribute('aria-pressed'), 'true')
})

test('weekly touch paints visible days, cancels cleanly and retains earlier pages', async t => {
  const { page } = await openPoll(t, 375, '/standing')
  await cell(page, 1).evaluate(el => el.scrollIntoView({ block: 'center' }))
  await touchDrag(page, cell(page), cell(page, 1, 1), 'touchCancel')
  assert.equal(await page.locator('.avail-cell--pending-add').count(), 0)
  await touchDrag(page, cell(page), cell(page, 1, 1))
  assert.equal(await pressed(page), 4)
  await tapAndWait(button(page, 'Show next days'), page.getByText(/· 2 of \d+$/))
  assert.equal(await pressed(page), 0)
  await tapAndWait(button(page, 'Show previous days'), page.getByText(/· 1 of \d+$/))
  assert.equal(await pressed(page), 4)
})

test('weekly keyboard block stays on its day and the next arrow moves focus', async t => {
  const { page } = await openPoll(t, 1200, '/standing')
  await cell(page).press('Space')
  await page.keyboard.press('Shift+ArrowDown')
  await page.locator('[data-row="1"][data-col="0"]:focus').waitFor()
  assert.equal(await pressed(page), 2)
  await page.keyboard.press('ArrowRight')
  await page.locator('[data-row="1"][data-col="1"]:focus').waitFor()
  await page.keyboard.press('Enter')
  assert.equal(await pressed(page), 3)
})

test('one weekly drag can reach Friday afternoon by scrolling at the bottom edge', async t => {
  const { page } = await openPoll(t, 1200, '/standing')
  const frame = page.locator('.avails-weekly-scroll')
  await frame.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const box = await frame.boundingBox()
  await cell(page, 4).hover()
  await page.mouse.down()
  const friday = await cell(page, 4, 4).boundingBox()
  assert.ok(friday)
  await page.mouse.move(friday.x + friday.width / 2, box.y + box.height - 4)
  await page.locator('[data-row="21"][data-col="4"].avail-cell--pending-add').waitFor({ timeout: 3000 })
  // Move back into the grid to stop scrolling and end at 16:30–17:00.
  const end = await cell(page, 19, 4).boundingBox()
  await page.mouse.move(end.x + end.width / 2, end.y + 2)
  await page.mouse.up()
  assert.equal(await pressed(page), 80)
  await page.getByText('5 windows across 5 days').waitFor()
})

test('the pinned participant stays visible when switching grids', async t => {
  const { page } = await openPoll(t, 375)
  await button(page, 'Ada').tap()
  await button(page, 'Schedule meeting').tap()
  assert.match(await cell(page).getAttribute('aria-label'), /1 of 1 available/)
  assert.equal(await cell(page, 1).getAttribute('data-layer-count'), '0')
  await button(page, 'Ada').tap()
  assert.match(await cell(page).getAttribute('aria-label'), /2 of 2 available/)
})

test('US grid labels include AM/PM and preserve 24-hour slot keys', async t => {
  const { page, responses } = await openPoll(t, 320, path, { locale: 'en-US' })
  for (const scheduling of [false, true]) {
    if (scheduling) await button(page, 'Schedule meeting').tap()
    assert.match(await cell(page).getAttribute('aria-label'), /9:00\sAM/)
    assert.match(await page.locator('.avails-grid-time').last().innerText(), /10:30\sAM/)
    await page.evaluate(() => document.fonts.ready)
    const overflow = await page.locator('.avails-grid-time').evaluateAll(labels => labels
      .filter(el => el.offsetHeight > parseFloat(getComputedStyle(el).lineHeight) + 1 ||
        el.getBoundingClientRect().left < el.parentElement.getBoundingClientRect().left)
      .map(el => [el.innerText, el.offsetWidth, el.offsetHeight, getComputedStyle(el).fontSize]))
    assert.deepEqual(overflow, [])
  }
  await button(page, 'Cancel').tap()
  await cell(page, 1).tap()
  await button(page, 'Save').tap()
  await page.getByText('3 responses', { exact: true }).waitFor()
  assert.deepEqual(responses.at(-1).slots, [dates[0] + 'T09:30'])
  await page.goto(origin + '/standing')
  assert.match(await cell(page, 10).getAttribute('aria-label'), /12:00\sPM/)
  assert.match(await cell(page, 14).getAttribute('aria-label'), /2:00\sPM/)
})

function event(summary, start, end) {
  return { summary, start: { dateTime: dates[0] + 'T' + start + ':00Z' }, end: { dateTime: dates[0] + 'T' + end + ':00Z' } }
}

test('overlapping calendar titles survive mode changes without interfering with painting', async t => {
  const events = [
    event('Sync', '09:00', '10:00'),
    event('Design', '09:10', '09:30'),
    event('Review', '09:45', '10:05'),
    event('Budget', '09:50', '10:00'),
    { ...event('Free', '09:00', '11:00'), transparency: 'transparent' },
    { ...event('No', '09:00', '11:00'), attendees: [{ self: true, responseStatus: 'declined' }] },
    { ...event('Gone', '09:00', '11:00'), status: 'cancelled' },
  ]
  const { page } = await openPoll(t, 375, path, { events })
  await mockCalendar(page)
  await button(page, 'Schedule meeting').tap()
  await button(page, 'Connect Google Calendar to add event').tap()
  await page.locator('select').waitFor()
  for (const scheduling of [true, false]) {
    if (!scheduling) await tapAndWait(button(page, 'Cancel'), button(page, 'Schedule meeting'))
    assert.match(await cell(page).getAttribute('aria-label'), /Sync.*Design/)
    assert.match(await cell(page, 1).getAttribute('aria-label'), /Sync.*Review.*Budget/)
    assert.doesNotMatch(await cell(page, 1).getAttribute('aria-label'), /Design/)
    assert.match(await cell(page, 2).getAttribute('aria-label'), /Review/)
    assert.doesNotMatch(await cell(page, 3).getAttribute('aria-label'), /busy/)
    const tags = cell(page).locator('.avails-grid-event')
    assert.equal(await tags.count(), 2)
    assert.equal(await cell(page, 1).getByText('+1').count(), 1)
    const [a, b] = await Promise.all([tags.first().boundingBox(), tags.last().boundingBox()])
    assert.ok(a.x + a.width <= b.x)
    const conflicts = page.locator('details').filter({ hasText: 'Calendar conflicts (4)' })
    await tapAndWait(conflicts.locator('summary'), conflicts.locator('ul'))
    assert.match(await conflicts.innerText(), /09:10.*Design/)
    await cell(page, 1).evaluate(el => el.scrollIntoView({ block: 'center' }))
    await touchDrag(page, cell(page), cell(page, 1))
    assert.equal(await pressed(page), 2)
  }
})
