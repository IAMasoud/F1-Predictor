// Opens the live site in a real browser, on a phone and on a computer, and looks at every screen:
// does it open, is there content, are there errors or broken values, does it fit the width?
// Run once a day by .github/workflows/look.yml. The result goes to look_runs (needs ML_KEY), where the
// morning scan picks it up for Pit Wall, the owner's alerts and the weekly report.
//   node .github/look/look.mjs           SITE, OUT (screenshots), CHROME (a browser to use) can be set
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const SITE = process.env.SITE || 'https://pitwall.company'
const OUT = process.env.OUT || 'look-shots'
mkdirSync(OUT, { recursive: true })

// screen, name, the least text it should show, and something that must be on it
const SCREENS = [
  ['pred', 'Predict', 300, /Grand Prix/],
  ['live', 'Live', 80, /Grand Prix|session/i],
  ['comp', 'Reality', 200, /What happened|result/i],
  ['hist', 'Season', 300, /Verstappen|VER\b/],
  ['cal', 'Calendar', 120, /\d+ rounds/],   // races already run are folded away
  ['anlt', 'Analytics', 300, /%/],
  ['arch', 'Predictions archive', 150, /Grand Prix|GP/],
  ['pits', 'Pit stops', 60, /./],
  ['more', 'More', 150, /Terms/],
]
const PAGES = [['/privacy', 'Privacy', 800], ['/terms', 'Terms', 800], ['/boxbox/', 'Box Box', 30], ['/admin', 'Admin sign-in', 20]]
const DEVICES = [
  ['a phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }],
  ['a computer', { viewport: { width: 1280, height: 800 } }],
]
const BROKEN = /\bundefined\b|\bNaN\b|\[object Object\]|Invalid Date|\bnull\b/
// Not the site's fault: our own OpenF1 helper says 404 when there is no data, and the results feed refuses when it is busy.
const NORMAL = /\/api\/of1|api\.openf1\.org|api\.jolpi\.ca|blocked by CORS policy|Failed to load resource|net::ERR_|favicon/i

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {})
let version = ''

async function open(device, path, name, min, must, screen) {
  const ctx = await browser.newContext({ ...device[1], serviceWorkers: 'block', locale: 'en-GB', timezoneId: 'UTC' })
  // the site does not count visitors who ask not to be tracked, so this look stays out of the numbers
  await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' }))
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(`error "${String(e.message).slice(0, 110)}"`))
  page.on('console', (m) => { if (m.type() === 'error' && !NORMAL.test(m.text() + ' ' + (m.location()?.url || ''))) errors.push(`error "${m.text().slice(0, 110)}"`) })
  page.on('response', (r) => { if (r.status() >= 500 && r.url().startsWith(SITE)) errors.push(`${new URL(r.url()).pathname} answered ${r.status()}`) })
  const bad = []
  try {
    const r = await page.goto(SITE + path, { waitUntil: 'load', timeout: 45000 })
    if (!r || r.status() !== 200) bad.push(`answered ${r ? r.status() : 'nothing'}`)
    else {
      // the data comes in after the page: give it time, but stop as soon as the screen looks right
      let s = null
      for (let i = 0; i < 12; i++) {
        await page.waitForTimeout(2000)
        s = await page.evaluate((scr) => {
          const el = scr ? document.querySelector('.app') : document.body   // closed screens are hidden, so only the open one has text
          const spin = document.getElementById('spinner')
          return { there: !!el && (!scr || document.body.dataset.screen === scr), text: el ? el.innerText.replace(/\s+/g, ' ').trim() : '',
            loading: !!spin && getComputedStyle(spin).display !== 'none' && getComputedStyle(spin).opacity !== '0',
            wide: document.documentElement.scrollWidth - innerWidth, v: document.getElementById('versionPill')?.textContent || '' }
        }, screen)
        if (i >= 2 && s.there && !s.loading && s.text.length >= min && (!must || must.test(s.text))) break
      }
      version = s.v || version
      if (!s.there) bad.push('did not open')
      else if (s.loading) bad.push('is still loading after 25 seconds')
      else {
        if (s.text.length < min) bad.push(`is almost empty (${s.text.length} characters)`)
        else if (must && !must.test(s.text)) bad.push('is missing its content')
        const b = s.text.match(BROKEN)
        if (b) bad.push(`shows "${s.text.slice(Math.max(0, b.index - 30), b.index + 30)}"`)
      }
      if (s.wide > 4) bad.push(`is ${s.wide} px too wide`)
    }
    await page.screenshot({ path: `${OUT}/${device[0].split(' ')[1]}-${screen || path.replace(/\W/g, '')}.png` }).catch(() => {})
  } catch (e) { bad.push(`could not be opened (${String(e.message).split('\n')[0].slice(0, 90)})`) }
  await ctx.close()
  return [...bad, ...new Set(errors)].map((x) => `${name} on ${device[0]}: ${x}`)
}

const problems = []
for (const d of DEVICES) {
  const todo = [...SCREENS.map(([k, n, min, must]) => [d, `/?go=${k}`, n, min, must, k]), ...PAGES.map(([p, n, min]) => [d, p, n, min, null, null])]
  for (const t of todo) {
    let found = await open(...t)
    // one bad moment (a busy feed, a dropped connection) is not a problem: look again a minute later
    if (found.length) { await new Promise((r) => setTimeout(r, 60000)); const again = await open(...t); found = again.filter((x) => found.includes(x) || !/ error "/.test(x)) }
    console.log(found.length ? 'PROBLEM' : 'ok     ', t[2], 'on', d[0], found.length ? '- ' + found.join(' | ') : '')
    problems.push(...found)
  }
}
await browser.close()

for (const p of problems.slice(0, 10)) if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Daily look::${p.replace(/%/g, '%25').replace(/\r?\n/g, ' ')}`)
console.log(`${version || 'no version seen'}: ${problems.length} problem${problems.length === 1 ? '' : 's'}`)
if (process.env.ML_KEY && process.env.SB_ANON && process.env.SB_URL) {
  const r = await fetch(`${process.env.SB_URL}/rest/v1/rpc/look_report`, { method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { apikey: process.env.SB_ANON, Authorization: `Bearer ${process.env.SB_ANON}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_key: process.env.ML_KEY.trim(), p_version: version, p_problems: problems.slice(0, 40) }) })
  if (!r.ok) { console.log(`::error title=Daily look::could not save the result (${r.status})`); process.exit(1) }
  console.log('saved for the morning scan')
}
