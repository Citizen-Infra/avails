// Local-only browser verification of the MCP consent flow. Not part of the
// CI glob (.check.mjs): it needs real Chrome, and its whole point is that
// Node's fetch neither enforces cookies nor sends fetch metadata, so the
// consent step can only be proven in a real browser. Everything runs on
// 127.0.0.1; the ATProto client is a mock that redirects to a marker page.
import { describe, it, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import cookieParser from 'cookie-parser';
import crypto from 'node:crypto';
import { chromium } from '/Users/artem/codex/harmonica-website/node_modules/playwright-core/index.mjs';

mock.module('../src/lib/persistence.js', {
  namedExports: { saveNow: async () => {}, saveStoreNow: async () => {}, registerStore: () => {}, markDirty: () => {}, startPersistence: async () => {} },
});

// The stand-in Bluesky: authorize lands on a marker page we serve ourselves.
let capturedState = null;
const authorizeCalls = [];
mock.module('../src/routes/auth.js', {
  namedExports: {
    getClient: async () => ({
      authorize: async (_handle, options) => {
        authorizeCalls.push(options);
        capturedState = options.state;
        return `${process.env.ORIGIN_A}/fake-bluesky`;
      },
      restore: async () => null,
    }),
  },
});

const { default: oauthRouter } = await import('../src/mcp/oauth.js');

function makeApp(origin) {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.get('/probe-cookie', (req, res) => {
    res.status(typeof req.cookies?.avails_mcp_flow === 'string' ? 200 : 401).type('text').send('probe');
  });
  app.get('/fake-bluesky', (req, res) => res.type('html').send('<html><body><h1 id="fake-bsky">Fake Bluesky</h1></body></html>'));
  app.get('/cb', (req, res) => res.type('html').send(`<html><body><h1 id="client-callback">Client callback</h1><p id="cb-query">${req.url.split('?')[1] || ''}</p></body></html>`));
  app.get('/cross-site-form', (req, res) => res.type('html').send(`<html><body>
    <form id="x" method="POST" action="${origin}/mcp/consent">
      <input name="consent_id" value="${req.query.stolen || ''}">
      <input name="decision" value="allow">
    </form>
    <script>document.getElementById('x').submit()</script>
  </body></html>`));
  app.use('/mcp', oauthRouter);
  return app;
}

const appA = makeApp('');
const serverA = appA.listen(0);
const ORIGIN_A = `http://127.0.0.1:${serverA.address().port}`;
process.env.ORIGIN_A = ORIGIN_A;
process.env.CLIENT_URL = ORIGIN_A;
process.env.MCP_JWT_SECRET = 'browser-check-signing-secret';

const appB = makeApp(ORIGIN_A);
const serverB = appB.listen(0);
const ORIGIN_B = `http://127.0.0.1:${serverB.address().port}`;

after(() => { serverA.close(); serverB.close(); });

async function registerClient(name) {
  const res = await fetch(`${ORIGIN_A}/mcp/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [`${ORIGIN_B}/cb`], client_name: name }),
  });
  return res.json();
}

const authorizeUrl = (client) => `${ORIGIN_A}/mcp/authorize?${new URLSearchParams({
  response_type: 'code', client_id: client.client_id, redirect_uri: `${ORIGIN_B}/cb`,
  state: 'browser-state', code_challenge: crypto.randomBytes(32).toString('base64url'),
})}`;

describe('MCP consent in a real browser', () => {
  it('shows the consent page with the hardened design, and never reaches Bluesky on load or reload', async () => {
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, timeout: 15000 });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(authorizeUrl(await registerClient('Real Browser Client')), { waitUntil: 'load' });
      const design = await page.evaluate(() => {
        const ground = getComputedStyle(document.body).backgroundColor;
        const card = getComputedStyle(document.querySelector('main'));
        const [deny, allow] = [...document.querySelectorAll('button')].map((b) => {
          const r = b.getBoundingClientRect();
          return { text: b.textContent, height: r.height, width: r.width, background: getComputedStyle(b).backgroundColor };
        });
        return { ground, cardBg: card.backgroundColor, cardBorder: card.borderColor, deny, allow, title: document.title };
      });
      assert.equal(design.ground, 'rgb(244, 244, 77)', 'the Open Index yellow page ground');
      assert.equal(design.cardBg, 'rgb(255, 255, 255)');
      assert.equal(design.allow.text, 'Allow');
      assert.equal(design.deny.text, 'Deny');
      assert.equal(design.allow.background, 'rgb(37, 69, 239)', 'Allow carries the action blue');
      assert.equal(design.deny.background, 'rgb(255, 255, 255)', 'Deny is an equal-weight outline button');
      assert(design.allow.height >= 44 && design.deny.height >= 44, 'controls meet the 44px floor');
      assert.match(await page.textContent('main'), /Real Browser Client/);
      assert.match(await page.textContent('main'), new RegExp(ORIGIN_B.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
      assert.equal(authorizeCalls.length, 0, 'loading the page starts no sign-in');
      await page.reload({ waitUntil: 'load' });
      assert.equal(authorizeCalls.length, 0, 'reloading the page starts no sign-in');

      // The page cannot be framed by another site (X-Frame-Options: DENY).
      const attacker = await browser.newPage();
      await attacker.goto(`${ORIGIN_B}/cross-site-form`);
      await attacker.setContent(`<iframe id="f" src="${authorizeUrl(await registerClient('Framed'))}"></iframe><p id="out">ok</p>`);
      const framed = await attacker.evaluate(() => {
        const iframe = document.getElementById('f');
        try { return iframe.contentDocument?.title ?? 'blocked'; } catch { return 'blocked'; }
      });
      assert.equal(framed, 'blocked', 'Chrome refuses to render our sign-in page in a frame');
      await attacker.close();
    } finally { await browser.close(); }
  });

  it('refuses a cross-site form that stole the consent id, without the browser sending the cookie', async () => {
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, timeout: 15000 });
    try {
      const client = await registerClient('Victim Client');
      const page = await browser.newPage();
      await page.goto(authorizeUrl(client), { waitUntil: 'load' });
      const consentId = await page.$eval('input[name="consent_id"]', (el) => el.value);
      // The attacker's own origin auto-submits the consent form with the stolen id.
      const result = await Promise.all([
        page.goto(`${ORIGIN_B}/cross-site-form?stolen=${consentId}`, { waitUntil: 'load' }),
        page.waitForNavigation({ timeout: 5000 }).catch(() => null),
      ]);
      const landed = page.url();
      assert.match(landed, /\/mcp\/consent$/, 'the cross-site POST lands on the refused endpoint');
      const refused = await page.textContent('body');
      assert.match(refused, /invalid_consent|invalid_origin|error/, 'the cross-site consent attempt is refused');
      assert.equal(authorizeCalls.length, 0, 'no stolen consent reaches Bluesky');
      // The victim can still complete the flow with their own browser cookie.
      await page.goto(authorizeUrl(await registerClient('Still Works')), { waitUntil: 'load' });
      await page.click('button[value="allow"]');
      await page.waitForSelector('#handle', { timeout: 5000 });
    } finally { await browser.close(); }
  });

  it('Deny returns access_denied to the client callback; Allow walks the handle form to Bluesky', async () => {
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, timeout: 15000 });
    try {
      const denied = await browser.newPage();
      const denyClient = await registerClient('Deny Client');
      await denied.goto(authorizeUrl(denyClient), { waitUntil: 'load' });
      await denied.click('button[value="deny"]');
      await denied.waitForURL(new RegExp(`${ORIGIN_B.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/cb`), { timeout: 5000 });
      const query = await denied.textContent('#cb-query');
      assert.match(query, /error=access_denied/);
      assert.match(query, /state=browser-state/);
      assert.equal(authorizeCalls.length, 0, 'Deny starts no sign-in');

      const allowed = await browser.newPage();
      await allowed.goto(authorizeUrl(await registerClient('Allow Client')), { waitUntil: 'load' });
      await allowed.click('button[value="allow"]');
      await allowed.waitForSelector('#handle', { timeout: 5000 });
      await allowed.fill('#handle', 'someone.example.test');
      await allowed.click('button[type="submit"]');
      await allowed.waitForSelector('#fake-bsky', { timeout: 5000 });
      assert.ok(capturedState, 'the ATProto authorize ran with the flow state');
      assert.equal(authorizeCalls.length, 1);
    } finally { await browser.close(); }
  });

  it('sends the Lax flow cookie on a cross-site top-level return, and refuses Allow without it', async () => {
    const authorizeBefore = authorizeCalls.length;
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, timeout: 15000 });
    try {
      const page = await browser.newPage();
      await page.goto(authorizeUrl(await registerClient('Cookie Client')), { waitUntil: 'load' });
      const consentId = await page.$eval('input[name="consent_id"]', (el) => el.value);
      // Cross-site top-level navigation back to our origin (what the return from
      // Bluesky is): the Lax cookie must be sent, or the callback binding would
      // never work in a real browser.
      await page.evaluate((url) => { window.location.href = url; }, `${ORIGIN_B}/nothing`);
      await page.waitForURL(new RegExp(ORIGIN_B.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), { timeout: 5000 });
      await page.evaluate((url) => { window.location.href = url; }, `${ORIGIN_A}/probe-cookie`);
      const probeStatus = await page.waitForResponse((r) => r.url().endsWith('/probe-cookie'), { timeout: 5000 });
      assert.equal(probeStatus.status(), 200, 'the flow cookie survives the cross-site return navigation');

      // Without the cookie, Allow is refused: nothing reaches Bluesky. A
      // cookieless browser on our own origin submits the stolen id.
      const bareContext = await browser.newContext();
      const bare = await bareContext.newPage();
      await bare.goto(`${ORIGIN_A}/probe-cookie`, { waitUntil: 'load' });
      await bare.evaluate((id) => {
        const form = document.createElement('form');
        form.method = 'POST';
        form.action = '/mcp/consent';
        form.innerHTML = `<input name="consent_id" value="${id}"><input name="decision" value="allow">`;
        form.style.display = 'none';
        document.body.append(form);
        form.submit();
      }, consentId);
      await bare.waitForURL(/\/mcp\/consent$/, { timeout: 5000 });
      const refusal = await bare.textContent('body');
      assert.match(refusal, /invalid/, 'Allow without the browser cookie is refused');
      assert.equal(authorizeCalls.length - authorizeBefore, 0);
      await bareContext.close();
    } finally { await browser.close(); }
  });
});
