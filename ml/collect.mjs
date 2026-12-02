// Downloads the data the ML model learns from into ml/data (or $ML_DATA):
//   Jolpica 2019-now: race results with grid + status, qualifying, this season's sprints
//   OpenF1 2023-now: race laps (line-crossing times), stints (tyres), drivers, FP1 results
// Files already downloaded are kept; this season's Jolpica files are refreshed every run.
import { mkdirSync, existsSync, writeFileSync, readFileSync, renameSync } from 'node:fs'

const DIR = (process.env.ML_DATA || new URL('./data/', import.meta.url).pathname).replace(/\/?$/, '/')
mkdirSync(DIR, { recursive: true })
const NOW_YEAR = new Date().getUTCFullYear()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const UA = { 'User-Agent': 'pitwall-ml/1.0' }

// Both sources limit free use: OpenF1 30 requests a minute, Jolpica a few a second and 500 an hour. Keep under
// that, and when one still says "too many requests", wait as long as it asks. From an empty folder the whole
// history takes about 15 minutes; whatever was downloaded is kept, so a run that is cut off is continued later.
const GAP = { 'api.openf1.org': 2100, 'api.jolpi.ca': 400 }
const GIVE_UP = Date.now() + 75 * 60e3
const last = {}
async function getJSON(url, tries = 8) {
  const host = new URL(url).host
  let why = ''
  for (let k = 0; k < tries; k++) {
    const wait = (last[host] || 0) + (GAP[host] || 0) - Date.now()
    if (wait > 0) await sleep(wait)
    last[host] = Date.now()
    let pause = 2000 * (k + 1)
    try {
      const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(60000) })
      if (r.ok) return await r.json()
      if (r.status === 404) return null
      why = `HTTP ${r.status}`
      if (r.status === 429) pause = Math.max(pause, Math.min(Number(r.headers.get('retry-after')) || 0, 900) * 1000 + 500)
    } catch (e) { why = e.name }
    if (k === tries - 1 || Date.now() + pause > GIVE_UP) break
    await sleep(pause)
  }
  throw new Error(`${why} ${url}`)
}

// Write in one go (never half a file), and leave updated.txt so the workflow knows there is something new to keep.
function store(name, v) {
  const txt = JSON.stringify(v), p = DIR + name
  if (existsSync(p) && readFileSync(p, 'utf8') === txt) return
  writeFileSync(p + '.part', txt)
  renameSync(p + '.part', p)
  writeFileSync(DIR + 'updated.txt', new Date().toISOString())
}
// fresh = ask again even when the file is there; if that fails, the copy we have is still good enough
const cached = async (name, fn, fresh = false) => {
  const p = DIR + name
  const have = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null
  if (have && !fresh) return have
  try {
    const v = await fn()
    if (v !== null || !have) store(name, v)
    return v ?? have
  } catch (e) {
    if (!have) throw e
    console.log('kept the saved', name, '-', e.message)
    return have
  }
}

async function jolpicaAll(path, key) {
  const out = []
  for (let off = 0; ; off += 100) {
    const j = await getJSON(`https://api.jolpi.ca/ergast/f1/${path}.json?limit=100&offset=${off}`)
    const races = j.MRData.RaceTable.Races
    for (const r of races) { // a race can straddle two pages: merge by round
      const have = out.find((x) => x.round === r.round)
      if (have) have[key].push(...r[key])
      else out.push(r)
    }
    if (off + 100 >= +j.MRData.total) break
  }
  return out
}

for (let y = 2019; y <= NOW_YEAR; y++) { // this season changes every weekend
  await cached(`jolpica_results_${y}.json`, () => jolpicaAll(`${y}/results`, 'Results'), y === NOW_YEAR)
  await cached(`jolpica_quali_${y}.json`, () => jolpicaAll(`${y}/qualifying`, 'QualifyingResults'), y === NOW_YEAR)
}
for (let y = 2026; y <= NOW_YEAR; y++) await cached(`jolpica_sprint_${y}.json`, () => jolpicaAll(`${y}/sprint`, 'SprintResults'), y === NOW_YEAR)
console.log('jolpica up to', NOW_YEAR)

const OF = 'https://api.openf1.org/v1/'
let missing = 0
for (let y = 2023; y <= NOW_YEAR; y++) {
  const sessions = (await cached(`of1_sessions_${y}.json`, () => getJSON(`${OF}sessions?year=${y}`), y === NOW_YEAR)) || []
  // a race's files are only written once it is over (date_end + 3 h, so OpenF1 has the whole race)
  const races = sessions.filter((s) => s.session_name === 'Race' && Date.parse(s.date_end) + 3 * 3600e3 < Date.now())
  let n = 0
  for (const s of races) {
    const k = s.session_key
    // "nothing there" is final for an old race (a cancelled one); for a recent one OpenF1 may just be late
    const late = Date.parse(s.date_end) > Date.now() - 10 * 864e5
    const want = async (name, path, tries) => {
      if (existsSync(DIR + name)) return
      n++
      const v = await getJSON(OF + path, tries)
      if (v !== null || !late) store(name, v)
    }
    try {
      for (const t of ['laps', 'stints', 'drivers']) await want(`of1_${t}_${k}.json`, `${t}?session_key=${k}`)
      const fp1 = sessions.find((x) => x.meeting_key === s.meeting_key && x.session_name === 'Practice 1')
      if (fp1) await want(`of1_fp1_${fp1.session_key}.json`, `session_result?session_key=${fp1.session_key}`)
    } catch (e) { missing++; console.log('race missing', y, s.location, e.message) }
  }
  console.log('openf1', y, races.length, 'races,', n, 'asked for')
}
writeFileSync(DIR + 'complete.json', JSON.stringify({ at: Date.now() / 1000, missing }))
console.log(missing ? `${missing} races still missing, the next run continues` : 'all data is here')
