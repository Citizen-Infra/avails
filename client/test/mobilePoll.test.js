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

async function openPoll(t, width = 360, start = path, { locale = 'en-GB', events = [], guest = false, timezoneId = 'UTC', fixture = {}, myPolls = [], emptyPoll = false, rejectOnce = false, emailUnavailable = false } = {}) {
  const page = await browser.newPage({
    viewport: { width, height: 850 }, hasTouch: width < 800, timezoneId, locale,
  })
  t.after(() => page.close())
  page.setDefaultTimeout(8000)
  let poll = { title: 'Team sync', dates, timeRange: { start: '09:00', end: '11:00' }, slotMinutes: 30, timezone: 'UTC', ...fixture }
  const responses = emptyPoll ? [] : [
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
    if (key === '/api/auth/session') return reply(guest ? {} : session)
    if (key === '/api/availability/mine') return reply({ records: [] })
    if (key === '/api/communities') return reply([])
    if (key === '/api/polls/my') return reply({ polls: myPolls })
    if (key === '/api/polls' && req.method() === 'POST') {
      poll = req.postDataJSON()
      responses.length = 0
      return reply({ did: session.did, rkey: 'trial', emailUnavailable })
    }
    if (key === '/api/polls/' + session.did + '/trial/responses' && req.method() === 'POST') {
      if (rejectOnce) {
        rejectOnce = false
        return route.fulfill({ status: 400, json: { error: 'Choose another name' } })
      }
      responses.push({ ...req.postDataJSON(), uri: 'at://test/response/one' })
      return reply({ responseRkey: 'one', emailUnavailable })
    }
    if (key === '/api/polls/' + session.did + '/trial/responses/one' && req.method() === 'PUT') {
      Object.assign(responses.at(-1), req.postDataJSON())
      return reply({ ok: true })
    }
    if (key === '/api/polls/' + session.did + '/trial') return reply({ poll, responses })
    return route.abort()
  })
  await page.clock.setFixedTime(new Date('2032-04-01T12:00:00Z'))
  await page.goto(origin + start)
  if (start !== '/') await page.locator('[data-row]').first().waitFor()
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

test('Tokyo guests can save both sides of midnight without selecting empty combinations', async t => {
  const { page, responses } = await openPoll(t, 390, path, {
    guest: true, timezoneId: 'Asia/Tokyo',
    fixture: { dates: dates.slice(0, 1), timeRange: { start: '09:00', end: '17:00' } },
  })
  const choices = page.locator('[data-row][aria-pressed]')
  assert.equal(await choices.count(), 16)
  await page.getByRole('button', { name: /Apr 1 at 18:00/ }).tap()
  await page.getByRole('button', { name: /Apr 2 at 00:30/ }).tap()
  await submitGuest(page)
  await button(page, 'Edit').waitFor()
  assert.deepEqual(responses.at(-1).slots.sort(), ['2032-04-01T09:00', '2032-04-01T15:30'])
})

async function submitGuest(page, width = 390) {
  await button(page, width < 1024 ? 'Save' : 'Save availability').click()
  await page.locator('#guest-name').fill('Fern')
  await page.getByRole('dialog').getByRole('button', { name: 'Save availability' }).click()
}

test('guest can correct rejected details without losing selections', async t => {
  const { page, responses } = await openPoll(t, 390, path, { guest: true, rejectOnce: true })
  await cell(page).tap()
  await submitGuest(page)
  await page.getByRole('dialog').getByText('Choose another name').waitFor()
  assert.ok(await page.getByRole('dialog').isVisible())
  assert.equal(await page.locator('#guest-name').inputValue(), 'Fern')
  await page.locator('#guest-name').fill('Ren')
  await page.getByRole('dialog').getByRole('button', { name: 'Save availability' }).click()
  await button(page, 'Edit').waitFor()
  assert.equal(responses.at(-1).name, 'Ren')
  assert.deepEqual(responses.at(-1).slots, ['2032-04-01T09:00'])
})

for (const width of [320, 390, 1280]) {
  test('grid stays still across first selection and last removal at ' + width, async t => {
    const { page } = await openPoll(t, width, path, { guest: width !== 1280 })
    const slot = cell(page)
    await slot.waitFor()
    await page.evaluate(() => document.fonts.ready)
    await slot.evaluate(el => el.scrollIntoView({ block: 'center' }))
    const before = await slot.boundingBox()
    for (const pressed of ['true', 'false']) {
      if (width < 1024) await slot.tap()
      else await slot.click()
      await page.locator(`[data-row="0"][data-col="0"][aria-pressed="${pressed}"]`).waitFor()
      assert.deepEqual(await slot.boundingBox(), before)
    }
  })
}

for (const width of [390, 1280]) {
  test('first edit clears participant filter at ' + width, async t => {
    const { page } = await openPoll(t, width, path, { guest: true })
    await button(page, 'Ada').click()
    await cell(page, 3).click()
    assert.equal(await cell(page, 3).getAttribute('aria-pressed'), 'true')
    assert.equal(await button(page, 'Ada').getAttribute('aria-pressed'), 'false')
  })

  test('cancel restores saved response even with no slots at ' + width, async t => {
    const { page } = await openPoll(t, width, path, { guest: true })
    await cell(page, 2).click()
    await submitGuest(page, width)
    for (const replace of [true, false]) {
      await button(page, 'Edit').click()
      await cell(page, 2).click()
      if (replace) await cell(page, 3).click()
      assert.ok(await button(page, 'Cancel').isVisible())
      if (!replace) assert.ok(await button(page, 'Save changes').isDisabled())
      await button(page, 'Cancel').click()
      // The disappearing save bar can reveal a participant under the mouse.
      // Leave their hover preview before checking the restored full grid.
      await button(page, 'Edit').waitFor()
      await page.mouse.move(1, 1)
      await cell(page, 2).and(page.locator('[aria-label*="of 3 available"]')).waitFor()
      assert.match(await cell(page, 2).getAttribute('aria-label'), /your availability/)
      assert.doesNotMatch(await cell(page, 3).getAttribute('aria-label'), /your availability/)
    }
  })

  test('creation focuses the new poll and exposes sharing at ' + width, async t => {
    const { page } = await openPoll(t, width, '/')
    await page.getByPlaceholder(/Team sync/).fill('Planning')
    await page.locator('#description').fill('Planning for the community meeting. '.repeat(32))
    await page.locator('button[data-day]:enabled').first().click()
    await button(page, 'Create poll').click()
    const heading = page.getByRole('heading', { name: 'Planning' })
    await heading.waitFor()
    assert.ok(await heading.evaluate(el => el === document.activeElement))
    const box = await button(page, 'Copy link').boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height <= 850)
  })
}

test('creator can correct reversed time range before posting', async t => {
  const { page } = await openPoll(t, 390, '/')
  await page.getByPlaceholder(/Team sync/).fill('Planning')
  await page.locator('button[data-day]:enabled').first().click()
  await page.locator('#latest').fill('08:00')
  await button(page, 'Create poll').click()
  await page.getByRole('alert').filter({ hasText: /later than/ }).waitFor({ timeout: 1500 })
  assert.equal(new URL(page.url()).pathname, '/')
})

test('overnight grid skips unavailable cells during keyboard navigation and drag', async t => {
  const { page } = await openPoll(t, 390, path, {
    timezoneId: 'Asia/Tokyo',
    fixture: { dates: dates.slice(0, 1), timeRange: { start: '09:00', end: '17:00' } },
  })
  const first = page.locator('[data-row][tabindex="0"]')
  assert.match(await first.getAttribute('aria-label'), /Apr 1 at 18:00/)
  await first.press('ArrowRight')
  await page.locator('[data-row="3"][data-col="1"]:focus').waitFor()
  assert.match(await page.locator(':focus').getAttribute('aria-label'), /Apr 2 at 01:30/)
  await page.locator(':focus').press('Space')
  assert.equal(await pressed(page), 1)
  await button(page, 'Schedule meeting').click()
  assert.equal(await page.locator('[data-row]').count(), 16)
  await cell(page, 4, 0).evaluate(el => el.scrollIntoView({ block: 'center' }))
  await touchDrag(page, cell(page, 4, 0), cell(page, 0, 1))
  assert.equal(await pressed(page), 1)
})

test('organizer cannot select a meeting across a gap in a local day', async t => {
  const { page } = await openPoll(t, 1280, path, {
    timezoneId: 'Asia/Tokyo',
    fixture: { dates: dates.slice(0, 2), timeRange: { start: '09:00', end: '17:00' } },
  })
  await button(page, 'Schedule meeting').click()
  await cell(page, 3, 1).click()
  await cell(page, 3, 1).press('Space')
  await page.keyboard.press('Shift+ArrowDown')
  assert.equal(await pressed(page), 1)
  await cell(page, 3, 1).hover()
  await page.mouse.down()
  await cell(page, 5, 1).hover()
  await page.mouse.up()
  assert.equal(await pressed(page), 1)
})

test('guest email is never saved in browser storage and failed opt-in is visible', async t => {
  const { page } = await openPoll(t, 320, path, { guest: true, emailUnavailable: true })
  await cell(page).tap()
  await button(page, 'Save').tap()
  await page.locator('#guest-name').fill('Fern')
  await page.locator('#guest-email').fill('guest@example.test')
  await page.getByRole('dialog').getByRole('button', { name: 'Save availability' }).tap()
  await button(page, 'Edit').waitFor()
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(localStorage)), /guest@example/)
  const warning = page.getByRole('alert')
  assert.match(await warning.innerText(), /availability.*saved.*email/i)
  const box = await warning.boundingBox()
  assert.ok(box.y >= 0 && box.y + box.height <= 850 && box.x + box.width <= 320)
  await button(page, 'Dismiss').tap()
  await warning.waitFor({ state: 'detached' })
  await page.reload()
  await button(page, 'Edit').waitFor()
})

test('organizer sees when threshold email could not be enabled', async t => {
  const { page } = await openPoll(t, 390, '/', { emailUnavailable: true })
  await page.getByPlaceholder(/Team sync/).fill('Planning')
  await page.locator('button[data-day]:enabled').first().click()
  await button(page, 'Create poll').click()
  await button(page, 'Copy link').waitFor()
  assert.match(await page.getByRole('alert').innerText({ timeout: 1500 }), /notification email/i)
})

for (const width of [320, 1280]) {
  test('active cards show participation and notification progress at ' + width, async t => {
    const myPolls = [
      { responseCount: 0 }, { responseCount: 1 }, { responseCount: 8, notifyAfter: 10 },
      { responseCount: 12, notifyAfter: 10 }, { responseCount: null },
      { finalTime: '2032-04-01T09:00', responseCount: 3 },
    ].map((fields, i) => ({ ...fields, title: 'Community planning ' + i, dates,
      uri: 'at://test/p/' + i, did: session.did, rkey: String(i) }))
    const { page } = await openPoll(t, width, '/', { myPolls })
    await page.getByText('Community planning 0').waitFor()
    const cards = page.locator('a').filter({ hasText: 'Community planning' })
    assert.equal(await cards.count(), 5)
    await button(page, 'Completed (1)').click()
    assert.equal(await button(page, 'Next').count(), 0)
    const labels = ['No responses yet', '1 response', '8 responses', '12 responses', 'Count unavailable', 'Scheduled']
    for (const [i, label] of labels.entries()) {
      assert.ok((await cards.nth(i).innerText()).includes(label), label)
    }
    assert.match(await cards.nth(2).innerText(), /Notify at 10/)
    assert.match(await cards.nth(3).innerText(), /Threshold reached/)
    assert.doesNotMatch(await cards.last().innerText(), /responses/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
  })
}

test('creation calendar keeps selections across months and breakpoints', async t => {
  const { page } = await openPoll(t, 375, '/')
  await page.getByPlaceholder(/Team sync/).fill('Two months')
  const months = page.locator('.rdp-month')
  assert.equal(await months.count(), 1)
  await page.locator('button[data-day]:enabled').first().click()
  await page.locator('.rdp-button_next').click()
  await page.locator('.rdp-day:not(.rdp-outside) button[data-day]').first().click()
  await page.getByText('2 selected', { exact: true }).waitFor()
  await page.setViewportSize({ width: 1024, height: 850 })
  await months.nth(1).waitFor()
  await page.setViewportSize({ width: 375, height: 850 })
  await months.nth(1).waitFor({ state: 'detached' })
  await button(page, 'Create poll').click()
  await cell(page, 0, 1).waitFor()
  assert.match(await cell(page, 0, 0).getAttribute('aria-label'), /Apr/)
  assert.match(await cell(page, 0, 1).getAttribute('aria-label'), /May/)
})

test('landing explains sign-in for organizers and guest access', async t => {
  const { page } = await openPoll(t, 320, '/', { guest: true })
  await page.getByRole('heading', { level: 1 }).waitFor()
  const text = await page.locator('main').innerText()
  assert.match(text, /sign in with Bluesky to create/i)
  assert.match(text, /without an account/i)
})

test('guest header groups status and zone and recovers from clipboard failure', async t => {
  const { page } = await openPoll(t, 320, path, { guest: true })
  const top = async locator => (await locator.boundingBox()).y
  const copy = button(page, 'Copy link')
  assert.ok(Math.abs(await top(page.getByText('Open', { exact: true })) - await top(page.getByText('UTC', { exact: true }))) < 12)
  assert.ok(Math.abs(await top(copy) - await top(page.locator('h1'))) < 15)
  for (const mode of ['missing', 'denied', 'ok']) {
    await page.evaluate(mode => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: mode === 'missing' ? undefined : { async writeText(text) {
        if (mode === 'denied') throw new Error('Denied')
        window.copiedUrl = text
      } },
    }), mode)
    await copy.click()
    const field = page.getByRole('textbox', { name: 'Poll link' })
    if (mode === 'ok') {
      await button(page, 'Copied!').waitFor()
      assert.equal(await field.count(), 0)
      assert.equal(await page.evaluate(() => window.copiedUrl), origin + path)
    } else {
      await field.waitFor()
      assert.equal(await field.inputValue(), origin + path)
      assert.ok(await field.evaluate(el => el === document.activeElement && el.selectionEnd - el.selectionStart === el.value.length))
    }
  }
})

test('organizer can schedule before anyone responds but sharing comes first', async t => {
  const { page } = await openPoll(t, 390, path, { emptyPoll: true })
  const copy = button(page, 'Copy link')
  const schedule = button(page, 'Schedule meeting')
  assert.ok(await copy.evaluate(el => el.classList.contains('bg-primary')))
  assert.ok(await schedule.evaluate(el => el.classList.contains('border-input')))
  assert.ok(await copy.evaluate(el => el.compareDocumentPosition([...document.querySelectorAll('button')].find(b => b.textContent === 'Schedule meeting')) & Node.DOCUMENT_POSITION_FOLLOWING))
  await schedule.click()
  await button(page, 'Cancel').waitFor()
})

for (const width of [390, 1280]) {
  test('response saves and updates announce success beside the grid at ' + width, async t => {
    const { page } = await openPoll(t, width, path, { guest: true })
    const notice = page.locator('aside [role=status]')
    assert.equal(await notice.count(), 1)
    await cell(page, 2).click()
    await submitGuest(page, width)
    await notice.getByText('Availability saved.', { exact: true }).waitFor()
    const box = await notice.boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height <= 850)
    await button(page, 'Edit').click()
    assert.equal(await notice.innerText(), '')
    await cell(page, 3).click()
    await button(page, 'Save changes').click()
    await notice.getByText('Changes saved.', { exact: true }).waitFor()
  })
}

test('saved response actions have separate touch targets and confirm deletion', async t => {
  const { page } = await openPoll(t, 320, path, { guest: true })
  await cell(page).tap()
  await submitGuest(page, 320)
  const edit = await button(page, 'Edit').boundingBox()
  const remove = await button(page, 'Delete').boundingBox()
  for (const box of [edit, remove]) assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box))
  assert.ok(remove.x - edit.x - edit.width >= 12)
  await button(page, 'Delete').tap()
  await page.getByRole('dialog', { name: 'Delete your availability?' }).waitFor()
  await button(page, 'Cancel').tap()
  await button(page, 'Edit').tap()
  await button(page, 'Save changes').waitFor()
})

test('calendar renders each date once with aligned weekdays and large month controls', async t => {
  const { page } = await openPoll(t, 320, '/')
  await page.setViewportSize({ width: 1280, height: 850 })
  await page.locator('.rdp-month').nth(1).waitFor()
  const days = await page.locator('button[data-day]').evaluateAll(nodes => nodes.map(node => node.dataset.day))
  assert.equal(days.length, new Set(days).size)
  assert.equal(days.length, 61) // April and May 2032
  await page.setViewportSize({ width: 320, height: 850 })
  await page.locator('.rdp-month').nth(1).waitFor({ state: 'detached' })
  const weekday = await page.locator('.rdp-weekday').nth(4).boundingBox()
  const first = await page.locator('button[data-day]').first().boundingBox()
  assert.ok(Math.abs(weekday.x + weekday.width / 2 - first.x - first.width / 2) < 2)
  for (const direction of ['next', 'previous']) {
    const arrow = page.locator('.rdp-button_' + direction)
    const box = await arrow.boundingBox()
    assert.ok(box.width >= 44 && box.height >= 44, JSON.stringify(box))
    await arrow.tap()
  }
  assert.equal(await page.locator('button[data-day]').count(), 30)
})

for (const width of [320, 1280]) {
  test('dashboard folds completed polls, pages by five and jumps to title at ' + width, async t => {
    const myPolls = Array.from({ length: 21 }, (_, i) => ({
      title: i < 10 ? 'Active poll ' + i : 'Past poll ' + i, dates,
      uri: 'at://test/p/' + i, did: session.did, rkey: String(i),
      finalTime: i < 10 ? null : '2032-04-01T09:00',
    }))
    const { page } = await openPoll(t, width, '/', { myPolls })
    await page.getByText('Active poll 0', { exact: true }).waitFor()
    assert.equal(await page.locator('a[href="/standing"]').count(), 1)
    const past = page.getByRole('link', { name: /Past poll/ })
    assert.equal(await past.count(), 0)
    const toggle = button(page, 'Completed (11)')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    await toggle.press('Enter')
    assert.equal(await past.count(), 5)
    assert.ok(await button(page, 'Previous').isDisabled())
    await button(page, 'Next').click()
    await page.getByText('Page 2 of 3').waitFor()
    assert.match(await past.first().innerText(), /Past poll 15/)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    await button(page, 'Next').click()
    assert.equal(await past.count(), 1)
    assert.ok(await button(page, 'Next').isDisabled())
    await button(page, 'Previous').click()
    assert.equal(await past.count(), 5)
    await toggle.click()
    assert.equal(await past.count(), 0)
    const jump = page.getByRole('link', { name: 'Create poll', exact: true })
    await jump.focus()
    await page.keyboard.press('Enter')
    const title = page.locator('#title')
    assert.ok(await title.evaluate(el => document.activeElement === el))
    const box = await title.boundingBox()
    assert.ok(box.y >= 0 && box.y + box.height < 850)
  })
}
