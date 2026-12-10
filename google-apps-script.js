/**
 * FCB Predictions — Google Apps Script backend
 *
 * The server, not the browser, enforces the rules of the game:
 *   - each player authenticates with a PIN (stored in Script Properties)
 *   - a prediction can only be saved before kickoff; the kickoff time is
 *     checked against ESPN on every save, never taken from the client
 *   - the other player's prediction is hidden until kickoff
 *   - saves are serialized with a lock, so simultaneous saves can't
 *     create duplicate rows
 *
 * SETUP (first time):
 * 1. Go to https://sheets.google.com → create a new sheet named "FCB Predictions"
 * 2. Rename the first tab to "Game"
 * 3. Add these headers in row 1 (missing ones are added automatically):
 *    matchId | victorHome | victorAway | maxHome | maxAway | kickoff | league
 * 4. Open Extensions → Apps Script and paste this entire file
 * 5. Project Settings → Script Properties → add:
 *      PIN_VICTOR = <Victor's PIN>
 *      PIN_MAX    = <Max's PIN>
 *    Without both properties every request is rejected.
 * 6. Deploy → New Deployment → Web App
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 7. Copy the Web App URL into .env.local as VITE_SCRIPT_URL=<url>
 *    (and into the VITE_SCRIPT_URL GitHub secret for the Pages build)
 *
 * UPGRADING an existing deployment: paste this file, add the two Script
 * Properties, then Deploy → Manage deployments → Edit → Version: New version.
 * Editing the existing deployment keeps the same URL.
 * Rows saved before the upgrade have no kickoff and are treated as revealed.
 */

const SHEET_NAME = 'Game'
const HEADERS    = ['matchId', 'victorHome', 'victorAway', 'maxHome', 'maxAway', 'kickoff', 'league']
const PLAYERS    = ['victor', 'max']
const LEAGUES    = ['esp.1', 'uefa.champions', 'esp.copa_del_rey', 'esp.super_cup']
const BARCA_ID   = '83'

// ── Entry point ──────────────────────────────────────────────────────────────
function doGet(e) {
  const p = (e && e.parameter) || {}
  try {
    if (p.action === 'save') return json(handleSave(p))
    return json(getData(p))
  } catch (err) {
    return json({ error: 'server', message: String(err) })
  }
}

// ── Auth ─────────────────────────────────────────────────────────────────────
function isAuthed(player, pin) {
  if (PLAYERS.indexOf(player) === -1 || !pin) return false
  const expected = PropertiesService.getScriptProperties().getProperty('PIN_' + player.toUpperCase())
  return !!expected && String(pin) === String(expected)
}

// ── Sheet helpers ────────────────────────────────────────────────────────────
function getSheet() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME)
  const lastCol = Math.max(sheet.getLastColumn(), 1)
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String)
  HEADERS.forEach(h => {
    if (headers.indexOf(h) === -1) {
      headers.push(h)
      sheet.getRange(1, headers.length).setValue(h)
    }
  })
  return { sheet, headers }
}

function isEmpty(v) { return v === '' || v === null || v === undefined }

function toTime(v) {
  if (isEmpty(v)) return null
  const t = new Date(v).getTime()
  return isNaN(t) ? null : t
}

// ── getData: ?action=getData&player=..&pin=.. ────────────────────────────────
// Returns every match row. A player's own prediction is always included;
// the other player's values are blanked until kickoff, with a
// `<player>Submitted` flag so the UI can still show "✓ Enviat".
function getData(p) {
  let viewer = null
  if (p.player) {
    if (!isAuthed(p.player, p.pin)) return { error: 'auth' }
    viewer = p.player
  }

  const { sheet, headers } = getSheet()
  const rows = sheet.getDataRange().getValues().slice(1)
  const now  = Date.now()

  // Merge duplicate rows for the same matchId (left by older versions of
  // this script when two saves raced). The first non-empty value wins,
  // because handleSave always writes to the first matching row.
  const byId = {}
  rows.forEach(row => {
    const id = String(row[headers.indexOf('matchId')])
    if (!id) return
    const obj = byId[id] || (byId[id] = { matchId: id })
    headers.forEach((h, i) => { if (isEmpty(obj[h]) && !isEmpty(row[i])) obj[h] = row[i] })
  })

  const predictions = Object.keys(byId).map(id => {
    const r = byId[id]
    const kickoff  = toTime(r.kickoff)
    const revealed = kickoff === null || kickoff <= now
    const out = { matchId: id }
    PLAYERS.forEach(pl => {
      const h = isEmpty(r[pl + 'Home']) ? '' : r[pl + 'Home']
      const a = isEmpty(r[pl + 'Away']) ? '' : r[pl + 'Away']
      out[pl + 'Submitted'] = h !== '' && a !== ''
      const visible = revealed || pl === viewer
      out[pl + 'Home'] = visible ? h : ''
      out[pl + 'Away'] = visible ? a : ''
    })
    return out
  })

  return { predictions, viewer }
}

// ── save: ?action=save&matchId=..&league=..&player=..&pin=..&h=..&a=.. ──────
function handleSave(p) {
  if (!isAuthed(p.player, p.pin)) return { error: 'auth' }

  const matchId = String(p.matchId || '')
  if (!/^\d+$/.test(matchId))         return { error: 'invalid', field: 'matchId' }
  if (LEAGUES.indexOf(p.league) === -1) return { error: 'invalid', field: 'league' }
  const h = Number(p.h), a = Number(p.a)
  if (!isGoals(h) || !isGoals(a))     return { error: 'invalid', field: 'score' }

  // Kickoff comes from ESPN, never from the client.
  const kickoff = fetchKickoff(p.league, matchId)
  if (kickoff === null)       return { error: 'espn' }
  if (kickoff <= Date.now())  return { error: 'locked' }

  const lock = LockService.getScriptLock()
  lock.waitLock(15000)
  try {
    const { sheet, headers } = getSheet()
    const col = name => headers.indexOf(name) + 1
    const rows = sheet.getDataRange().getValues().slice(1)
    const idx  = rows.findIndex(r => String(r[col('matchId') - 1]) === matchId)
    const kickoffIso = new Date(kickoff).toISOString()

    if (idx === -1) {
      const newRow = headers.map(header => {
        if (header === 'matchId')           return matchId
        if (header === p.player + 'Home')   return h
        if (header === p.player + 'Away')   return a
        if (header === 'kickoff')           return kickoffIso
        if (header === 'league')            return p.league
        return ''
      })
      sheet.appendRow(newRow)
    } else {
      const rowNum = idx + 2  // +1 header, +1 one-based
      sheet.getRange(rowNum, col(p.player + 'Home')).setValue(h)
      sheet.getRange(rowNum, col(p.player + 'Away')).setValue(a)
      sheet.getRange(rowNum, col('kickoff')).setValue(kickoffIso)
      sheet.getRange(rowNum, col('league')).setValue(p.league)
    }
    SpreadsheetApp.flush()
  } finally {
    lock.releaseLock()
  }

  return { ok: true, matchId, player: p.player, h, a }
}

function isGoals(n) { return Number.isInteger(n) && n >= 0 && n <= 20 }

// Returns the kickoff time (ms) of a Barça match that hasn't started yet, or
// null if ESPN can't confirm it. A match already in play or finished returns
// a time in the past, which the caller turns into `locked`.
function fetchKickoff(league, matchId) {
  const url = 'https://site.api.espn.com/apis/site/v2/sports/soccer/' + league + '/summary?event=' + matchId
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true })
  if (res.getResponseCode() !== 200) return null
  const data = JSON.parse(res.getContentText())
  const comp = data.header && data.header.competitions && data.header.competitions[0]
  if (!comp) return null
  const hasBarca = (comp.competitors || []).some(c => c.team && String(c.team.id) === BARCA_ID)
  if (!hasBarca) return null
  const state = comp.status && comp.status.type && comp.status.type.state
  if (state && state !== 'pre') return 0  // in play or finished → locked
  return toTime(comp.date)
}

// ── Helper ───────────────────────────────────────────────────────────────────
function json(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON)
}
