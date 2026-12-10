import { useState, useEffect, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { pointsFor, playerPrediction, resultOf, regulationGoals, sanitizeScoreInput } from './scoring.js'

// ─── Config ───────────────────────────────────────────────────────────────────
const BARCA_ID   = '83'
const SCRIPT_URL = import.meta.env.VITE_SCRIPT_URL ?? ''

const LEAGUES = [
  { slug: 'esp.1',            name: 'La Liga',          abbr: 'LaLiga', color: '#FF4500' },
  { slug: 'uefa.champions',   name: 'Champions League', abbr: 'UCL',    color: '#1B3FAB' },
  { slug: 'esp.copa_del_rey', name: 'Copa del Rey',     abbr: 'Copa',   color: '#C0392B' },
  { slug: 'esp.super_cup',    name: 'Super Cup',        abbr: 'SSC',    color: '#8E44AD' },
]
// Season start year (Aug cutoff) — recomputed from today's date so this file
// doesn't need a manual yearly update. Mirrors getMatchSeason() below.
const CURRENT_SEASON_START = (() => {
  const now = new Date()
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1
})()
const CURRENT_SEASON  = `${CURRENT_SEASON_START}/${String(CURRENT_SEASON_START + 1).slice(2)}`
const PREVIOUS_SEASON = `${CURRENT_SEASON_START - 1}/${String(CURRENT_SEASON_START).slice(2)}`

const RESULT_SEASONS = [0, 1, 2].map(i => String(CURRENT_SEASON_START - i))
const TWO_YEARS_AGO  = new Date(Date.UTC(CURRENT_SEASON_START - (RESULT_SEASONS.length - 1), 7, 1))

const BARCA_LOGO = 'https://a.espncdn.com/i/teamlogos/soccer/500/83.png'

// Hour + CET/CEST, always in Madrid time
const KICKOFF_TIME_FMT = new Intl.DateTimeFormat('ca', {
  hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid', timeZoneName: 'short',
})

// ─── Scoring (logic lives in scoring.js) ─────────────────────────────────────
const PT = {
  5: { icon: '🎯', cls: 'pts-5', text: 'Resultat exacte!'    },
  3: { icon: '⭐', cls: 'pts-3', text: 'Diferència correcta' },
  1: { icon: '✓',  cls: 'pts-1', text: 'Resultat correcte'  },
  0: { icon: '✗',  cls: 'pts-0', text: 'Incorrecte'         },
}

// ─── Countdown helper ─────────────────────────────────────────────────────────
function timeLeft(matchDate) {
  const diff = matchDate - new Date()
  if (diff <= 0) return null
  const totalMin = Math.floor(diff / 60_000)
  const days  = Math.floor(totalMin / (60 * 24))
  const hours = Math.floor((totalMin % (60 * 24)) / 60)
  const mins  = totalMin % 60
  if (days >= 2)  return `${days} dies`
  if (days === 1) return `${hours > 0 ? `1d ${hours}h` : '1 dia'}`
  if (hours > 0)  return `${hours}h ${mins}m`
  return `${mins}m`
}

// ─── Season helper ────────────────────────────────────────────────────────────
function getMatchSeason(date) {
  const y = date.getFullYear()
  const m = date.getMonth()           // 0 = Jan, 7 = Aug
  const startYear = m >= 7 ? y : y - 1
  return `${startYear}/${String(startYear + 1).slice(2)}`
}

// ─── ESPN: upcoming matches ───────────────────────────────────────────────────
function dateStr(d) {
  const y = d.getUTCFullYear()
  const m = String(d.getUTCMonth() + 1).padStart(2, '0')
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${y}${m}${day}`
}

// ESPN's site.api scoreboard endpoint no longer accepts a `dates` range
// (single-date queries still work, but `YYYYMMDD-YYYYMMDD` now 400s). The
// undocumented core API still supports ranged queries scoped to a team, so
// we use it to find upcoming event IDs, then resolve each one individually
// via the site.api summary endpoint (which has the full team/logo/status
// payload the scoreboard endpoint used to give us for free).
// A match that kicked off but hasn't finished is still returned (state 'in'),
// so after a reload during the game the predict card stays on it, locked,
// with the other player's prediction revealed.
const DAY_MS = 24 * 60 * 60 * 1000
const STALE_PRE_MATCH_MS = 3 * 60 * 60 * 1000  // 'pre' but kickoff long past → postponed / stale

async function fetchUpcoming() {
  const now    = new Date()
  const start  = new Date(now.getTime() - DAY_MS)   // catch a game that started before UTC midnight
  const cutoff = new Date(now.getTime() + 90 * DAY_MS)
  const range  = `${dateStr(start)}-${dateStr(cutoff)}`

  const results = await Promise.all(
    LEAGUES.map(async league => {
      try {
        const listRes = await fetch(
          `https://sports.core.api.espn.com/v2/sports/soccer/leagues/${league.slug}/seasons/${CURRENT_SEASON_START}/teams/${BARCA_ID}/events?dates=${range}&limit=1000`
        )
        if (!listRes.ok) return []
        const listData = await listRes.json()
        const ids = (listData.items ?? [])
          .map(it => it.$ref?.match(/\/events\/(\d+)/)?.[1])
          .filter(Boolean)

        const events = await Promise.all(
          ids.map(async id => {
            try {
              const r = await fetch(
                `https://site.api.espn.com/apis/site/v2/sports/soccer/${league.slug}/summary?event=${id}`
              )
              if (!r.ok) return null
              const data = await r.json()
              const comp = data.header?.competitions?.[0]
              if (!comp) return null
              const barca    = comp.competitors?.find(c => c.team?.id === BARCA_ID)
              const opponent = comp.competitors?.find(c => c.team?.id !== BARCA_ID)
              if (!barca || !opponent) return null
              const status = comp.status?.type ?? {}
              if (status.completed || status.state === 'post') return null
              const date = new Date(comp.date)
              if (status.state !== 'in' && date.getTime() < now.getTime() - STALE_PRE_MATCH_MS) return null
              return {
                id,
                date,
                dateStr:      date.toLocaleDateString('ca', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }),
                timeStr:      KICKOFF_TIME_FMT.format(date),
                opponent:     opponent.team?.displayName ?? 'Unknown',
                opponentLogo: opponent.team?.logos?.[0]?.href ?? null,
                isHome:       barca.homeAway === 'home',
                league:       league.name,
                leagueAbbr:   league.abbr,
                leagueColor:  league.color,
                leagueSlug:   league.slug,
              }
            } catch { return null }
          })
        )
        return events.filter(Boolean)
      } catch { return [] }
    })
  )

  const flat = results.flat()
  const seen = new Set()
  const unique = flat.filter(m => { if (seen.has(m.id)) return false; seen.add(m.id); return true })
  unique.sort((a, b) => a.date - b.date)
  return unique
}

// ─── ESPN: completed results ──────────────────────────────────────────────────
// Game rule: only the 90-minute score counts. Extra-time goals are ignored and
// a penalty shoot-out is a draw. The schedule endpoint only gives the final
// score (including extra time), so for any match that didn't end in plain
// full time we fetch its summary, which has per-period `linescores`.
async function fetchRegulationScore(leagueSlug, eventId) {
  try {
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueSlug}/summary?event=${eventId}`)
    if (!r.ok) return null
    const data = await r.json()
    const comps = data.header?.competitions?.[0]?.competitors ?? []
    const barca    = comps.find(c => c.team?.id === BARCA_ID)
    const opponent = comps.find(c => c.team?.id !== BARCA_ID)
    const bg = regulationGoals(barca?.linescores)
    const og = regulationGoals(opponent?.linescores)
    return bg == null || og == null ? null : { barcaGoals: bg, opponentGoals: og }
  } catch { return null }
}

async function fetchCompleted() {
  const now = new Date()
  const promises = LEAGUES.flatMap(l =>
    RESULT_SEASONS.map(s =>
      fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${l.slug}/teams/${BARCA_ID}/schedule?season=${s}`)
        .then(r => r.ok ? r.json() : { events: [] })
        .then(data => (data.events ?? []).flatMap(event => {
          const comp     = event.competitions?.[0]
          if (!comp) return []
          const barca    = comp.competitors?.find(c => c.team?.id === BARCA_ID)
          const opponent = comp.competitors?.find(c => c.team?.id !== BARCA_ID)
          if (!barca || !opponent) return []
          if (!comp.status?.type?.completed) return []
          const date = new Date(event.date)
          if (date < TWO_YEARS_AGO || date > now) return []
          const barcaGoals    = Math.round(barca.score?.value    ?? -1)
          const opponentGoals = Math.round(opponent.score?.value ?? -1)
          const statusName    = comp.status?.type?.name ?? ''
          const extended      = statusName !== 'STATUS_FULL_TIME' && statusName !== 'STATUS_FINAL'
          const shootout = barca.shootoutScore != null && opponent.shootoutScore != null
            ? { barca: barca.shootoutScore, opponent: opponent.shootoutScore }
            : null
          return [{
            id:            event.id,
            date,
            dateStr:       date.toLocaleDateString('ca', { day: '2-digit', month: 'short', year: 'numeric' }),
            opponent:      opponent.team?.displayName ?? 'Unknown',
            opponentLogo:  opponent.team?.logos?.[0]?.href ?? null,
            isHome:        barca.homeAway === 'home',
            // Overwritten with the 90-minute score below when `extended`
            barcaGoals,
            opponentGoals,
            finalGoals:    { barca: barcaGoals, opponent: opponentGoals },
            extended,
            shootout,
            scoreReliable: !extended,
            result:        resultOf(barcaGoals, opponentGoals),
            season:      getMatchSeason(date),
            league:      l.name,
            leagueAbbr:  l.abbr,
            leagueColor: l.color,
            leagueSlug:  l.slug,
          }]
        }))
        .catch(() => [])
    )
  )
  const flat = (await Promise.all(promises)).flat()
  const seen = new Set()
  const unique = flat.filter(m => { if (seen.has(m.id)) return false; seen.add(m.id); return true })

  // Replace final score with the 90-minute score for extra-time / penalty games.
  // If ESPN doesn't give us the breakdown, the match keeps scoreReliable=false
  // and is left out of scoring rather than scored on the extra-time result.
  await Promise.all(unique.filter(m => m.extended).map(async m => {
    const reg = await fetchRegulationScore(m.leagueSlug, m.id)
    if (!reg) return
    m.barcaGoals    = reg.barcaGoals
    m.opponentGoals = reg.opponentGoals
    m.result        = resultOf(reg.barcaGoals, reg.opponentGoals)
    m.scoreReliable = true
    // Plain full time reported with an unusual status name: nothing extra to show
    if (!m.shootout && reg.barcaGoals === m.finalGoals.barca && reg.opponentGoals === m.finalGoals.opponent) {
      m.extended = false
    }
  }))

  unique.sort((a, b) => b.date - a.date)
  return unique
}

// ─── Google Sheets / Apps Script ─────────────────────────────────────────────
// Sheet columns: matchId | victorHome | victorAway | maxHome | maxAway | kickoff | league
// The script enforces the rules (PIN, kickoff lock, hiding the other player's
// prediction until kickoff). See google-apps-script.js.
const PIN_KEY    = 'barca_pin'
const PLAYER_KEY = 'barca_player'

function readStorage(key) { try { return localStorage.getItem(key) } catch { return null } }
function writeStorage(key, val) {
  try { val == null ? localStorage.removeItem(key) : localStorage.setItem(key, val) } catch { /* ignore */ }
}

function scriptUrl(params) {
  return `${SCRIPT_URL}?${new URLSearchParams(params).toString()}`
}

// → { ok: true, predictions } | { ok: false, error: 'auth' | 'network' | ... }
async function fetchPredictions(player, pin) {
  if (!SCRIPT_URL) return { ok: true, predictions: {} }
  try {
    const params = { action: 'getData' }
    if (player && pin) Object.assign(params, { player, pin })
    const r = await fetch(scriptUrl(params))
    if (!r.ok) return { ok: false, error: 'network' }
    const data = await r.json()
    if (data.error) return { ok: false, error: data.error }
    const map = {}
    ;(data.predictions ?? []).forEach(p => { map[String(p.matchId)] = p })
    return { ok: true, predictions: map }
  } catch { return { ok: false, error: 'network' } }
}

// GET-based save avoids CORS preflight.
// → { ok: true } | { ok: false, error: 'auth' | 'locked' | 'invalid' | 'espn' | 'network' | 'server' }
async function savePrediction({ matchId, league, player, pin, h, a }) {
  if (!SCRIPT_URL) return { ok: false, error: 'config' }
  try {
    const r = await fetch(scriptUrl({ action: 'save', matchId, league, player, pin, h: Number(h), a: Number(a) }))
    if (!r.ok) return { ok: false, error: 'network' }
    const data = await r.json()
    return data.ok ? { ok: true } : { ok: false, error: data.error ?? 'server' }
  } catch { return { ok: false, error: 'network' } }
}

const SAVE_ERRORS = {
  auth:    'PIN incorrecte. Torna a triar jugador.',
  locked:  'El partit ja ha començat: pronòstic tancat.',
  invalid: 'Pronòstic no vàlid.',
  espn:    "No s'ha pogut verificar el partit amb ESPN. Torna-ho a provar.",
  network: "Error de connexió: el pronòstic NO s'ha desat.",
  server:  "Error del servidor: el pronòstic NO s'ha desat.",
  config:  'Google Sheets no està configurat.',
}

// ─── ESPN: player stats ───────────────────────────────────────────────────────
// ESPN season year = start year of season (2025 → 2025/26, 2024 → 2024/25)
const PLAYER_SEASON_LABELS = Object.fromEntries(
  RESULT_SEASONS.map(y => [y, `${y}/${String(Number(y) + 1).slice(2)}`])
)
const PLAYER_CACHE_TTL = 12 * 60 * 60 * 1000  // 12 h

// Radar axes: attacking at top (0°, 60°, 300°), rest at bottom (120°, 180°, 240°).
// Labels say exactly what ESPN measures: totals for the season, not per match.
// foulsWon = ESPN `foulsSuffered`, foulsCommitted = ESPN `foulsCommitted`.
const RADAR_AXES = [
  { key: 'goals',          label: 'Gols'       },  // 0°   top
  { key: 'assists',        label: 'Assist.'    },  // 60°  sup-dreta
  { key: 'totalShots',     label: 'Tirs'       },  // 120° inf-dreta
  { key: 'foulsCommitted', label: 'F. fetes'   },  // 180° baix
  { key: 'foulsWon',       label: 'F. rebudes' },  // 240° inf-esquerra
  { key: 'shotsOnTarget',  label: 'Tirs/P'     },  // 300° sup-esquerra
]

// Position → display group
function posGroup(pos) {
  const p = (pos ?? '').toUpperCase()
  if (['G', 'GK'].includes(p)) return 'Porter'
  if (p.startsWith('CD') || ['CB','LB','RB','LWB','RWB','DF','SW','D'].includes(p)) return 'Defenses'
  if (['F','FW','ST','CF','LW','RW','SS'].includes(p)) return 'Davanters'
  return 'Migcampistes'
}

// Single API call with localStorage caching
async function fetchPlayerStats(seasonYear) {
  const cacheKey = `barca_players_${seasonYear}`
  try {
    const cached = localStorage.getItem(cacheKey)
    if (cached) {
      const { ts, data } = JSON.parse(cached)
      if (Date.now() - ts < PLAYER_CACHE_TTL) return data
    }
  } catch { /* ignore */ }

  try {
    const res = await fetch(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/teams/${BARCA_ID}/roster?enable=stats&season=${seasonYear}`
    )
    if (!res.ok) return []
    const d = await res.json()

    const players = (d.athletes ?? []).map(ath => {
      const statsMap = {}
      ;(ath.statistics?.splits?.categories ?? []).forEach(cat => {
        ;(cat.stats ?? []).forEach(s => { statsMap[s.name] = s.value ?? 0 })
      })
      const appearances = statsMap.appearances ?? 0
      if (appearances === 0) return null
      return {
        id:             ath.id,
        name:           ath.fullName ?? ath.displayName ?? '',
        shortName:      ath.shortName ?? ath.displayName ?? '',
        jersey:         ath.jersey ?? '',
        position:       ath.position?.abbreviation ?? '?',
        goals:          statsMap.totalGoals    ?? 0,
        assists:        statsMap.goalAssists   ?? 0,
        shotsOnTarget:  statsMap.shotsOnTarget ?? 0,
        totalShots:     statsMap.totalShots    ?? 0,
        foulsWon:       statsMap.foulsSuffered ?? 0,
        foulsCommitted: statsMap.foulsCommitted ?? 0,
        yellowCards:    statsMap.yellowCards   ?? 0,
        redCards:       statsMap.redCards      ?? 0,
        appearances,
        saves:          statsMap.saves         ?? 0,
        shotsFaced:     statsMap.shotsFaced    ?? 0,
        goalsConceded:  statsMap.goalsConceded ?? 0,
      }
    }).filter(Boolean)
      .sort((a, b) => b.goals - a.goals || b.assists - a.assists || b.appearances - a.appearances)

    // Don't cache an empty roster for 12 h — it's usually a transient ESPN hiccup
    if (players.length > 0) {
      try { localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), data: players })) } catch { }
    }
    return players
  } catch { return [] }
}

// ─── Root App ─────────────────────────────────────────────────────────────────
export default function App() {
  // Identity: player + PIN, both remembered on this device. The PIN is
  // checked by the Apps Script on every request.
  const [player, setPlayer] = useState(() => readStorage(PLAYER_KEY))
  const [pin,    setPin   ] = useState(() => readStorage(PIN_KEY))
  const loggedIn = !!player && (!!pin || !SCRIPT_URL)

  const TABS = ['predict', 'results', 'standings', 'players']
  const [tab, setTab] = useState(() => {
    const hash = window.location.hash.slice(1)
    return TABS.includes(hash) ? hash : 'predict'
  })

  // Keep URL in sync with active tab
  useEffect(() => { window.location.hash = tab }, [tab])

  // Handle browser back/forward buttons
  useEffect(() => {
    const onHashChange = () => {
      const hash = window.location.hash.slice(1)
      if (TABS.includes(hash)) setTab(hash)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])


  const [upcoming,     setUpcoming    ] = useState([])
  const [completed,    setCompleted   ] = useState([])
  const [predictions,  setPredictions ] = useState({})
  const [loadingUp,    setLoadingUp   ] = useState(true)
  const [loadingComp,  setLoadingComp ] = useState(true)
  const [loadingPreds, setLoadingPreds] = useState(true)
  const [predsError,   setPredsError  ] = useState(null)

  const [predH,    setPredH   ] = useState('')
  const [predA,    setPredA   ] = useState('')
  const [saving,   setSaving  ] = useState(false)
  const [saveMsg,  setSaveMsg ] = useState(null)   // { ok: bool, text }
  const [filterRes,    setFilterRes    ] = useState('all')
  const [filterSeason, setFilterSeason ] = useState('all')

  // Player stats keyed by season, so switching back and forth never shows a
  // stale or empty list, and a late response can't overwrite another season.
  const [playerSeason,  setPlayerSeason ] = useState(RESULT_SEASONS[0])
  const [statsBySeason, setStatsBySeason] = useState({})
  const requestedSeasonsRef = useRef(new Set())

  // Live clock — updates every 30 s so the lock engages at kickoff
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    fetchUpcoming().then(u => { setUpcoming(u); setLoadingUp(false) })
    fetchCompleted().then(c => { setCompleted(c); setLoadingComp(false) })
  }, [])

  function logout(message) {
    writeStorage(PLAYER_KEY, null)
    writeStorage(PIN_KEY, null)
    setPlayer(null)
    setPin(null)
    setPredictions({})
    setPredsError(message ?? null)
  }

  async function loadPredictions() {
    const res = await fetchPredictions(player, pin)
    if (res.ok) {
      setPredictions(res.predictions)
      setPredsError(null)
    } else if (res.error === 'auth') {
      logout('El PIN ha canviat o no és correcte. Torna a entrar.')
    } else {
      setPredsError("No s'han pogut carregar els pronòstics.")
    }
    setLoadingPreds(false)
  }

  useEffect(() => {
    if (!loggedIn) return
    setLoadingPreds(true)
    loadPredictions()
  }, [loggedIn, player, pin])

  // Fetch player stats lazily when the Players tab is visited (once per season)
  useEffect(() => {
    if (tab !== 'players') return
    if (requestedSeasonsRef.current.has(playerSeason)) return
    requestedSeasonsRef.current.add(playerSeason)
    const season = playerSeason
    fetchPlayerStats(season).then(stats => {
      setStatsBySeason(prev => ({ ...prev, [season]: stats }))
    })
  }, [tab, playerSeason])
  const playerStats    = statsBySeason[playerSeason] ?? []
  const loadingPlayers = !(playerSeason in statsBySeason)

  const nextMatch     = upcoming[0] ?? null
  const futureMatches = upcoming.slice(1, 6)
  const isMatchLocked = nextMatch ? nextMatch.date <= now : false

  // At kickoff the server starts revealing the other player's prediction:
  // reload then, and once more a minute later in case clocks disagree.
  useEffect(() => {
    if (!isMatchLocked || !loggedIn || !SCRIPT_URL) return
    loadPredictions()
    const id = setTimeout(loadPredictions, 60_000)
    return () => clearTimeout(id)
  }, [isMatchLocked, nextMatch?.id, loggedIn])

  // Pre-fill form with stored prediction
  useEffect(() => {
    if (!nextMatch || !player) return
    const { home, away } = playerPrediction(predictions[nextMatch.id], player)
    setPredH(home !== '' && home != null ? String(home) : '')
    setPredA(away !== '' && away != null ? String(away) : '')
  }, [nextMatch?.id, player, predictions])

  // Standings: merge predictions with completed results by ESPN event id.
  // Matches whose 90-minute score couldn't be confirmed are left out.
  const scoredMatches = useMemo(() =>
    completed.filter(m => predictions[m.id] && m.scoreReliable).map(m => {
      const p = predictions[m.id]
      return { ...m, pred: p, victorPts: pointsFor(m, p, 'victor'), maxPts: pointsFor(m, p, 'max') }
    }),
    [completed, predictions]
  )

  // Only this season's matches count toward the live standings — both players
  // start each season at 0 pts, no manual reset needed. Every completed match
  // of the season is listed, including ones nobody predicted (no sheet row),
  // so the breakdown never silently skips a match.
  const currentSeasonMatches = useMemo(() =>
    completed.filter(m => m.season === CURRENT_SEASON && m.scoreReliable).map(m => {
      const p = predictions[m.id]
      return { ...m, pred: p ?? {}, victorPts: pointsFor(m, p, 'victor'), maxPts: pointsFor(m, p, 'max') }
    }),
    [completed, predictions]
  )

  const standings = useMemo(() => ({
    victor: currentSeasonMatches.reduce((s, m) => s + (m.victorPts ?? 0), 0),
    max:    currentSeasonMatches.reduce((s, m) => s + (m.maxPts    ?? 0), 0),
  }), [currentSeasonMatches])

  // Previous season recap: iterate ALL completed matches of that season (not
  // just scoredMatches) so missed predictions ("oblidats") get counted too.
  const previousSeasonStats = useMemo(() => {
    const matches = completed.filter(m => m.season === PREVIOUS_SEASON && m.scoreReliable)
    const mk = playerId => {
      let placed = 0, forgotten = 0, exact = 0, gd = 0, result = 0, wrong = 0, points = 0
      matches.forEach(m => {
        const pts = pointsFor(m, predictions[m.id], playerId)
        if (pts == null) { forgotten++; return }
        placed++
        points += pts
        if      (pts === 5) exact++
        else if (pts === 3) gd++
        else if (pts === 1) result++
        else                wrong++
      })
      const hits = exact + gd + result
      return {
        placed, forgotten, exact, gd, result, wrong, hits, points,
        accuracy: placed > 0 ? Math.round((hits / placed) * 100) : 0,
      }
    }
    return { total: matches.length, victor: mk('victor'), max: mk('max') }
  }, [completed, predictions])

  const nextPred     = nextMatch ? predictions[nextMatch.id] : null
  const myPredStored = !!nextMatch && playerPrediction(nextPred, player).placed

  const oppId = player === 'victor' ? 'max' : 'victor'
  // Before kickoff the server blanks the values but still says whether the
  // other player has submitted.
  const oppPrediction = playerPrediction(nextPred, oppId)
  const oppPred = oppPrediction.placed ? { h: oppPrediction.home, a: oppPrediction.away } : null
  const oppSubmitted = !!nextPred?.[`${oppId}Submitted`] || oppPrediction.placed

  async function handleSave() {
    if (!nextMatch || predH === '' || predA === '' || !player) return
    if (nextMatch.date <= new Date()) return  // client-side guard; the server enforces it too
    setSaving(true)
    setSaveMsg(null)
    const res = await savePrediction({
      matchId: nextMatch.id, league: nextMatch.leagueSlug, player, pin, h: predH, a: predA,
    })
    setSaving(false)
    if (!res.ok) {
      setSaveMsg({ ok: false, text: SAVE_ERRORS[res.error] ?? SAVE_ERRORS.server })
      if (res.error === 'auth') logout(SAVE_ERRORS.auth)
      return
    }
    setPredictions(prev => ({
      ...prev,
      [nextMatch.id]: {
        ...(prev[nextMatch.id] ?? { matchId: nextMatch.id }),
        [`${player}Home`]: Number(predH),
        [`${player}Away`]: Number(predA),
        [`${player}Submitted`]: true,
      }
    }))
    setSaveMsg({ ok: true, text: 'Desat ✓' })
    setTimeout(() => setSaveMsg(null), 3000)
  }

  const seasons = useMemo(() =>
    Array.from(new Set(completed.map(m => m.season))).filter(Boolean).sort().reverse(),
    [completed]
  )

  const filteredCompleted = useMemo(() => {
    let list = completed
    if (filterSeason !== 'all') list = list.filter(m => m.season === filterSeason)
    if (filterRes    !== 'all') list = list.filter(m => m.result === filterRes)
    return list
  }, [completed, filterSeason, filterRes])

  // Called by the gate once the PIN has been accepted by the server
  function login(p, newPin, preds) {
    writeStorage(PLAYER_KEY, p)
    writeStorage(PIN_KEY, newPin)
    if (preds) { setPredictions(preds); setLoadingPreds(false) }
    setPredsError(null)
    setPlayer(p)
    setPin(newPin)
  }

  return (
    <div className="app">
      <Header player={loggedIn ? player : null} standings={standings} onSwitch={() => logout()} />

      {!loggedIn
        ? <PlayerGate onLogin={login} notice={predsError} />
        : <>
            <Nav tab={tab} onTab={setTab} />
            <main className="main">
              {predsError && <div className="error-banner">{predsError}</div>}

              {tab === 'predict' && (
                <PredictTab
                  nextMatch={nextMatch}
                  futureMatches={futureMatches}
                  loadingUp={loadingUp}
                  isLocked={isMatchLocked}
                  player={player}
                  oppId={oppId}
                  predH={predH} predA={predA}
                  onH={v => setPredH(sanitizeScoreInput(v))}
                  onA={v => setPredA(sanitizeScoreInput(v))}
                  onSave={handleSave}
                  saving={saving} saveMsg={saveMsg}
                  myPredStored={myPredStored}
                  oppPred={oppPred}
                  oppSubmitted={oppSubmitted}
                  standings={standings}
                  hasScored={currentSeasonMatches.length > 0}
                  scriptConfigured={!!SCRIPT_URL}
                />
              )}

              {tab === 'results' && (
                <ResultsTab
                  scoredMatches={scoredMatches}
                  completed={completed}
                  filtered={filteredCompleted}
                  filterRes={filterRes}
                  onFilter={setFilterRes}
                  filterSeason={filterSeason}
                  onFilterSeason={setFilterSeason}
                  seasons={seasons}
                  loadingComp={loadingComp}
                  loadingPreds={loadingPreds}
                />
              )}

              {tab === 'standings' && (
                <StandingsTab
                  scoredMatches={currentSeasonMatches}
                  standings={standings}
                  previousSeasonStats={previousSeasonStats}
                  loading={loadingComp || loadingPreds}
                />
              )}

              {tab === 'players' && (
                <PlayersTab
                  stats={playerStats}
                  loading={loadingPlayers}
                  season={playerSeason}
                  onSeason={setPlayerSeason}
                />
              )}

            </main>
          </>
      }
    </div>
  )
}

// ─── Header ───────────────────────────────────────────────────────────────────
function Header({ player, standings, onSwitch }) {
  const p = player ? { victor: { emoji: '👨', label: 'Victor' }, max: { emoji: '👦', label: 'Max' } }[player] : null
  return (
    <header className="header">
      <div className="header-inner">
        <img src={BARCA_LOGO} alt="FCB" className="crest"
          onError={e => { e.target.style.display = 'none' }} />
        <div className="header-text">
          <h1>Pronòstics FCB</h1>
          <p>Victor 👨 vs Max 👦 · {CURRENT_SEASON}</p>
        </div>
        {p && (
          <button className="player-chip" onClick={onSwitch} title="Canvia de jugador">
            {p.emoji} {p.label}
            <span className="chip-pts">{standings[player]}pts</span>
          </button>
        )}
      </div>
    </header>
  )
}

// ─── Player gate ──────────────────────────────────────────────────────────────
const GATE_PLAYERS = [{ id: 'victor', emoji: '👨', label: 'Victor' }, { id: 'max', emoji: '👦', label: 'Max' }]

function PlayerGate({ onLogin, notice }) {
  const [chosen,   setChosen  ] = useState(null)
  const [pinInput, setPinInput] = useState('')
  const [checking, setChecking] = useState(false)
  const [error,    setError   ] = useState(null)

  async function choose(id) {
    if (!SCRIPT_URL) { onLogin(id, null, null); return }
    setChosen(id)
    setPinInput('')
    setError(null)
  }

  async function submit(e) {
    e.preventDefault()
    if (!pinInput) return
    setChecking(true)
    setError(null)
    const res = await fetchPredictions(chosen, pinInput)
    setChecking(false)
    if (res.ok) onLogin(chosen, pinInput, res.predictions)
    else setError(res.error === 'auth' ? 'PIN incorrecte' : "Error de connexió. Torna-ho a provar.")
  }

  if (chosen) {
    const p = GATE_PLAYERS.find(x => x.id === chosen)
    return (
      <form className="player-gate" onSubmit={submit}>
        <p className="gate-label">{p.emoji} {p.label}, quin és el teu PIN?</p>
        <input type="password" inputMode="numeric" autoComplete="current-password" autoFocus
          className="pin-input" value={pinInput} onChange={e => setPinInput(e.target.value)} />
        {error && <p className="gate-error">{error}</p>}
        <div className="gate-actions">
          <button type="button" className="pill" onClick={() => setChosen(null)}>← Enrere</button>
          <button type="submit" className="save-btn" disabled={checking || !pinInput}>
            {checking ? '…' : 'Entra'}
          </button>
        </div>
      </form>
    )
  }

  return (
    <div className="player-gate">
      {notice && <p className="gate-error">{notice}</p>}
      <p className="gate-label">Qui juga?</p>
      <div className="gate-buttons">
        {GATE_PLAYERS.map(p => (
          <button key={p.id} className="gate-btn" onClick={() => choose(p.id)}>
            <span className="gate-emoji">{p.emoji}</span>
            <span>{p.label}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

// ─── Nav ──────────────────────────────────────────────────────────────────────
function Nav({ tab, onTab }) {
  return (
    <nav className="nav">
      {[
        { id: 'predict',   label: '🔮 Pronostica'    },
        { id: 'results',   label: '📊 Resultats'    },
        { id: 'standings', label: '🏆 Classificació' },
        { id: 'players',   label: '👥 Jugadors'      },
      ].map(t => (
        <button key={t.id} className={tab === t.id ? 'nav-btn active' : 'nav-btn'} onClick={() => onTab(t.id)}>
          {t.label}
        </button>
      ))}
    </nav>
  )
}

// ─── Predict tab ──────────────────────────────────────────────────────────────
function PredictTab({
  nextMatch, futureMatches, loadingUp, isLocked,
  player, oppId, predH, predA, onH, onA,
  onSave, saving, saveMsg,
  myPredStored, oppPred, oppSubmitted,
  standings, hasScored, scriptConfigured,
}) {
  return (
    <div>
      {!scriptConfigured && <SetupBanner />}

      {loadingUp
        ? <Spinner label="Cercant el proper partit…" />
        : !nextMatch
        ? <EmptyCard icon="⏳" text="No s'ha trobat cap partit en els propers 90 dies." />
        : <PredictCard
            match={nextMatch}
            isLocked={isLocked}
            player={player} oppId={oppId}
            predH={predH} predA={predA}
            onH={onH} onA={onA}
            onSave={onSave} saving={saving} saveMsg={saveMsg}
            myPredStored={myPredStored} oppPred={oppPred} oppSubmitted={oppSubmitted}
            scriptConfigured={scriptConfigured}
          />
      }

      {/* Upcoming fixtures */}
      {!loadingUp && futureMatches.length > 0 && (
        <section style={{ marginTop: '2rem' }}>
          <h2 className="section-title">Pròxims partits</h2>
          <div className="upcoming-list">
            {futureMatches.map(m => <UpcomingRow key={m.id} match={m} />)}
          </div>
        </section>
      )}

      {/* Mini standings */}
      {hasScored && (
        <section style={{ marginTop: '2rem' }}>
          <MiniStandings standings={standings} />
        </section>
      )}
    </div>
  )
}

const PLAYER_LABEL = { victor: '👨 Victor', max: '👦 Max' }

function PredictCard({
  match, isLocked, player, oppId, predH, predA, onH, onA,
  onSave, saving, saveMsg, myPredStored, oppPred, oppSubmitted, scriptConfigured,
}) {
  const remaining = !isLocked ? timeLeft(match.date) : null

  // Home team on left, away team on right
  const homeName = match.isHome ? 'FC Barcelona' : match.opponent
  const homeLogo = match.isHome ? BARCA_LOGO : match.opponentLogo
  const awayName = match.isHome ? match.opponent : 'FC Barcelona'
  const awayLogo = match.isHome ? match.opponentLogo : BARCA_LOGO

  // predH = home team goals, predA = away team goals — always left=home, right=away
  const oppScore = oppPred ? `${oppPred.h} – ${oppPred.a}` : null

  return (
    <div className="predict-card">
      {/* League + date */}
      <div className="pc-header">
        <span className="pc-league" style={{ background: match.leagueColor }}>{match.league}</span>
        <span className="pc-date">{match.dateStr} · {match.timeStr}</span>
        {isLocked
          ? <span className="locked-badge">🔒 Tancat</span>
          : remaining && <span className="time-left">⏱ {remaining} per apostar</span>
        }
      </div>

      {/* Teams: home on left, away on right */}
      <div className="pc-teams">
        <div className="pc-team">
          {homeLogo && <img src={homeLogo} alt={homeName} className="pc-logo"
            onError={e => { e.target.style.display = 'none' }} />}
          <span>{homeName}</span>
        </div>
        <div className="pc-vs">vs</div>
        <div className="pc-team pc-team-r">
          <span>{awayName}</span>
          {awayLogo && <img src={awayLogo} alt={awayName} className="pc-logo"
            onError={e => { e.target.style.display = 'none' }} />}
        </div>
      </div>
      <p className="pc-venue-note">{match.isHome ? '🏟️ Camp Nou — Partit a casa' : `✈️ Fora, contra el ${match.opponent}`}</p>

      {/* Your prediction */}
      <div className="pc-pred-section">
        <div className="pc-pred-label">Pronòstic de {PLAYER_LABEL[player]}</div>
        <div className="pc-inputs-wrap">
          <div className="pc-inputs-row">
            <div className="pc-input-side">
              <input type="number" min="0" max="20" step="1" inputMode="numeric" className="score-input" placeholder="–"
                aria-label={`Gols ${homeName}`}
                value={predH} onChange={e => onH(e.target.value)} disabled={isLocked} />
            </div>
            <span className="input-sep">–</span>
            <div className="pc-input-side pc-input-side-r">
              <input type="number" min="0" max="20" step="1" inputMode="numeric" className="score-input" placeholder="–"
                aria-label={`Gols ${awayName}`}
                value={predA} onChange={e => onA(e.target.value)} disabled={isLocked} />
            </div>
          </div>
          {!isLocked && (
            <button className="save-btn" onClick={onSave}
              disabled={!scriptConfigured || saving || predH === '' || predA === ''}>
              {saving ? '…' : myPredStored ? 'Actualitza' : 'Desa'}
            </button>
          )}
        </div>
        {saveMsg && <div className={saveMsg.ok ? 'saved-msg' : 'save-error'} role="status">{saveMsg.text}</div>}
      </div>

      {/* Other player's prediction — only revealed once the match has started */}
      <div className="pc-opp-pred">
        <div className="pc-pred-label">
          Pronòstic de {PLAYER_LABEL[oppId]}
          {!isLocked && oppSubmitted && <span className="opp-submitted-badge">✓ Enviat</span>}
        </div>
        {isLocked
          ? oppScore
            ? <div className="opp-revealed">{oppScore}</div>
            : <div className="opp-pending">{oppSubmitted ? 'Carregant…' : 'No enviat'}</div>
          : <div className="opp-hidden">🙈 Es revela quan comenci el partit</div>
        }
      </div>
    </div>
  )
}

function UpcomingRow({ match }) {
  return (
    <div className="upcoming-row">
      <span className="ur-league" style={{ background: match.leagueColor }}>{match.leagueAbbr}</span>
      <span className="ur-date">{match.dateStr}</span>
      <span className="ur-team">{match.isHome ? 'vs' : '@'} {match.opponent}</span>
    </div>
  )
}

function MiniStandings({ standings }) {
  const total = standings.victor + standings.max
  const vPct  = total > 0 ? (standings.victor / total) * 100 : 50
  const leader = standings.victor > standings.max ? '👨 Victor guanya'
               : standings.max > standings.victor ? '👦 Max guanya'
               : 'Empatats!'
  return (
    <div className="mini-standings">
      <div className="ms-title">Classificació · {leader}</div>
      {[
        { label: '👨 Victor', pts: standings.victor, pct: vPct,       color: 'var(--barca-blue)' },
        { label: '👦 Max',    pts: standings.max,    pct: 100 - vPct, color: 'var(--barca-red)' },
      ].map(({ label, pts, pct, color }) => (
        <div key={label} className="ms-row">
          <span className="ms-player">{label}</span>
          <div className="ms-bar-wrap"><div className="ms-bar" style={{ width: `${pct}%`, background: color }} /></div>
          <span className="ms-pts">{pts} pts</span>
        </div>
      ))}
    </div>
  )
}

// ─── Results tab ──────────────────────────────────────────────────────────────
function ResultsTab({ scoredMatches, completed, filtered, filterRes, onFilter, filterSeason, onFilterSeason, seasons, loadingComp, loadingPreds }) {
  const loading = loadingComp || loadingPreds

  // Stats computed from the season-filtered subset (or all if no season selected)
  const base = filterSeason === 'all' ? completed : completed.filter(m => m.season === filterSeason)
  const w  = base.filter(m => m.result === 'W').length
  const d  = base.filter(m => m.result === 'D').length
  const l  = base.filter(m => m.result === 'L').length
  const wr = base.length > 0 ? Math.round(w / base.length * 100) : 0

  return (
    <div>
      {/* Prediction game results section */}
      {!loading && scoredMatches.length > 0 && (
        <section style={{ marginBottom: '2.5rem' }}>
          <h2 className="section-title">🎯 Resultats dels pronòstics</h2>
          <div className="matches-list">
            {scoredMatches.map(m => <ScoredMatchCard key={m.id} match={m} />)}
          </div>
        </section>
      )}

      {/* ESPN history */}
      <section>
        <h2 className="section-title">📋 Historial · Últims 2 anys</h2>

        {/* Season filter */}
        {!loading && seasons.length > 1 && (
          <div className="filter-bar">
            {[{ val: 'all', label: 'Totes' }, ...seasons.map(s => ({ val: s, label: s }))].map(o => (
              <button key={o.val}
                className={filterSeason === o.val ? 'pill active' : 'pill'}
                style={filterSeason === o.val ? { background: 'var(--barca-blue)', borderColor: 'var(--barca-blue)' } : {}}
                onClick={() => onFilterSeason(o.val)}
              >{o.label}</button>
            ))}
          </div>
        )}

        {/* Stats */}
        {!loading && (
          <div className="stats-bar">
            {[
              { label: 'Jugats',      val: base.length, color: 'var(--text)' },
              { label: 'Guanyats',   val: w,            color: '#27ae60' },
              { label: 'Empats',     val: d,            color: '#f39c12' },
              { label: 'Perduts',    val: l,            color: '#e74c3c' },
              { label: '% Victòries', val: `${wr}%`,   color: '#27ae60' },
            ].map(s => (
              <div key={s.label} className="stat-pill" style={{ borderTopColor: s.color }}>
                <span className="sp-val" style={{ color: s.color }}>{s.val}</span>
                <span className="sp-label">{s.label}</span>
              </div>
            ))}
          </div>
        )}

        {/* Result filter */}
        {!loading && (
          <div className="filter-bar">
            {[
              { val: 'all', label: 'Tots',      color: 'var(--barca-blue)' },
              { val: 'W',   label: 'Victòries', color: '#27ae60' },
              { val: 'D',   label: 'Empats',    color: '#f39c12' },
              { val: 'L',   label: 'Derrotes',  color: '#e74c3c' },
            ].map(o => (
              <button key={o.val}
                className={filterRes === o.val ? 'pill active' : 'pill'}
                style={filterRes === o.val ? { background: o.color, borderColor: o.color } : {}}
                onClick={() => onFilter(o.val)}
              >{o.label}</button>
            ))}
          </div>
        )}

        {loading
          ? <Spinner label="Carregant historial de partits…" />
          : <>
              <p className="matches-count">
                Mostrant <strong>{filtered.length}</strong> de {completed.length} partits
              </p>
              <div className="matches-list">
                {filtered.map(m => <HistoryCard key={m.id} match={m} />)}
              </div>
            </>
        }
      </section>
    </div>
  )
}

// Shown under the score when the 90-minute result isn't the whole story.
// Scores are in home–away order, like everything else on screen.
function ExtraTimeNote({ match: m }) {
  if (!m.extended) return null
  const ha = (b, o) => m.isHome ? `${b}–${o}` : `${o}–${b}`
  if (!m.scoreReliable) {
    return <div className="extra-note">Inclou pròrroga · resultat dels 90' no disponible, no puntua</div>
  }
  const parts = ["Resultat als 90'"]
  if (m.finalGoals.barca !== m.barcaGoals || m.finalGoals.opponent !== m.opponentGoals) {
    parts.push(`pròrroga ${ha(m.finalGoals.barca, m.finalGoals.opponent)}`)
  }
  if (m.shootout) parts.push(`penals ${ha(m.shootout.barca, m.shootout.opponent)}`)
  return <div className="extra-note">{parts.join(' · ')}</div>
}

function ScoredMatchCard({ match }) {
  const { barcaGoals: bh, opponentGoals: bo, pred, victorPts: vp, maxPts: mp } = match
  const resultColor = bh > bo ? '#27ae60' : bh === bo ? '#f39c12' : '#e74c3c'
  const resultChar  = bh > bo ? 'V' : bh === bo ? 'E' : 'D'

  return (
    <div className="scored-card" style={{ borderLeftColor: resultColor }}>
      <div className="sc-top">
        <span className="sc-date">{match.dateStr}</span>
        <span className="sc-comp" style={{ background: match.leagueColor }}>{match.leagueAbbr}</span>
        <span className="sc-badge" style={{ background: resultColor }}>{resultChar}</span>
      </div>
      <div className="sc-match">
        <span>{match.isHome ? 'FC Barcelona' : match.opponent}</span>
        <strong className="sc-score">{match.isHome ? bh : bo} – {match.isHome ? bo : bh}</strong>
        <span>{match.isHome ? match.opponent : 'FC Barcelona'}</span>
      </div>
      <ExtraTimeNote match={match} />
      <div className="sc-preds">
        <PredResultRow label="👨 Victor" h={pred.victorHome} a={pred.victorAway} pts={vp} />
        <PredResultRow label="👦 Max"    h={pred.maxHome}    a={pred.maxAway}    pts={mp} />
      </div>
    </div>
  )
}

function PredResultRow({ label, h, a, pts }) {
  const hasPred = h !== '' && h != null
  const ptInfo  = pts != null ? PT[pts] : null
  return (
    <div className="pred-row">
      <span className="pred-player">{label}</span>
      <span className="pred-score">{hasPred ? `${h}–${a}` : '—'}</span>
      {ptInfo
        ? <span className={`pred-pts ${ptInfo.cls}`}>{ptInfo.icon} {pts}pt{pts !== 1 ? 's' : ''}</span>
        : <span className="pred-pts pts-0">✗ 0pts</span>
      }
    </div>
  )
}

const RESULT_COLOR = { W: '#27ae60', D: '#f39c12', L: '#e74c3c' }
function HistoryCard({ match }) {
  const color = RESULT_COLOR[match.result]
  return (
    <div className="match-card" style={{ '--accent': color }}>
      <div className="mc-meta">
        <span className="mc-date">{match.dateStr}</span>
        <span className="mc-league" style={{ background: match.leagueColor }}>{match.leagueAbbr}</span>
        <span className="mc-venue">{match.isHome ? 'Casa' : 'Fora'}</span>
      </div>
      <div className="mc-body">
        <div className="mc-team">
          {match.isHome ? (
            <img src={BARCA_LOGO} alt="FCB" className="mc-logo"
              onError={e => { e.target.style.display = 'none' }} />
          ) : (
            match.opponentLogo && <img src={match.opponentLogo} alt={match.opponent} className="mc-logo"
              onError={e => { e.target.style.display = 'none' }} />
          )}
          <span className="mc-name">{match.isHome ? 'FC Barcelona' : match.opponent}</span>
        </div>
        <div className="mc-score-wrap">
          <div className="mc-score">
            <span>{match.isHome ? (match.barcaGoals >= 0 ? match.barcaGoals : '?') : (match.opponentGoals >= 0 ? match.opponentGoals : '?')}</span>
            <span className="mc-dash">–</span>
            <span>{match.isHome ? (match.opponentGoals >= 0 ? match.opponentGoals : '?') : (match.barcaGoals >= 0 ? match.barcaGoals : '?')}</span>
          </div>
          <div className="mc-result-badge">{{ W: 'V', D: 'E', L: 'D' }[match.result]}</div>
        </div>
        <div className="mc-team mc-opponent">
          <span className="mc-name">{match.isHome ? match.opponent : 'FC Barcelona'}</span>
          {match.isHome ? (
            match.opponentLogo && <img src={match.opponentLogo} alt={match.opponent} className="mc-logo"
              onError={e => { e.target.style.display = 'none' }} />
          ) : (
            <img src={BARCA_LOGO} alt="FCB" className="mc-logo"
              onError={e => { e.target.style.display = 'none' }} />
          )}
        </div>
      </div>
      <ExtraTimeNote match={match} />
    </div>
  )
}

// ─── Standings tab ────────────────────────────────────────────────────────────
function StandingsTab({ scoredMatches, standings, previousSeasonStats, loading }) {
  if (loading) return <Spinner label="Carregant classificació…" />

  const leader = standings.victor > standings.max ? 'victor'
               : standings.max > standings.victor ? 'max' : null

  return (
    <div>
      {scoredMatches.length === 0
        ? (
          <EmptyCard icon="🏆" text={`Encara no hi ha partits puntuats de la temporada ${CURRENT_SEASON}.`}>
            <p className="muted" style={{ marginTop: '0.5rem' }}>
              Un cop envieu els pronòstics i es jugui un partit,<br />els punts apareixeran aquí automàticament.
            </p>
          </EmptyCard>
        )
        : (
          <>
            <div className="big-scoreboard">
              <BigPlayerCard id="victor" emoji="👨" label="Victor" pts={standings.victor} leading={leader === 'victor'} />
              <div className="bsc-vs">vs</div>
              <BigPlayerCard id="max"    emoji="👦" label="Max"    pts={standings.max}    leading={leader === 'max'}    />
            </div>

            <h2 className="section-title" style={{ marginTop: '2rem' }}>Resum per partits</h2>
            <div className="breakdown">
              <div className="bd-header">
                <span>Partit</span>
                <span>Resultat</span>
                <span>👨 Victor</span>
                <span>👦 Max</span>
              </div>
              {scoredMatches.map(m => {
                const { victorPts: vp, maxPts: mp, pred } = m
                return (
                  <div key={m.id} className="bd-row">
                    <span className="bd-match">
                      <span className="bd-opp">{m.opponent}</span>
                      <span className="bd-date muted">{m.dateStr}</span>
                    </span>
                    <span className="bd-result"
                      style={{ color: m.barcaGoals > m.opponentGoals ? '#27ae60' : m.barcaGoals === m.opponentGoals ? '#f39c12' : '#e74c3c' }}>
                      {m.isHome ? `${m.barcaGoals}–${m.opponentGoals}` : `${m.opponentGoals}–${m.barcaGoals}`}
                    </span>
                    <span className={`bd-pts ${vp != null ? PT[vp].cls : 'pts-0'}`}>
                      {vp != null ? `${PT[vp].icon} ${vp}` : '✗ 0'}
                      {pred.victorHome !== '' && pred.victorHome != null
                        ? <span className="bd-pred">({pred.victorHome}–{pred.victorAway})</span>
                        : <span className="bd-pred muted">sense pronòstic</span>}
                    </span>
                    <span className={`bd-pts ${mp != null ? PT[mp].cls : 'pts-0'}`}>
                      {mp != null ? `${PT[mp].icon} ${mp}` : '✗ 0'}
                      {pred.maxHome !== '' && pred.maxHome != null
                        ? <span className="bd-pred">({pred.maxHome}–{pred.maxAway})</span>
                        : <span className="bd-pred muted">sense pronòstic</span>}
                    </span>
                  </div>
                )
              })}
              <div className="bd-row bd-total">
                <span><strong>Total</strong></span>
                <span></span>
                <span className="bd-pts"><strong>{standings.victor} pts</strong></span>
                <span className="bd-pts"><strong>{standings.max} pts</strong></span>
              </div>
            </div>
          </>
        )
      }

      <ScoringGuide />

      <h2 className="section-title" style={{ marginTop: '2rem' }}>🏅 Temporada passada · {PREVIOUS_SEASON}</h2>
      <LastSeasonSummary stats={previousSeasonStats} />
    </div>
  )
}

function LastSeasonSummary({ stats }) {
  if (!stats || stats.total === 0) {
    return <EmptyCard icon="🏅" text="No hi ha dades de la temporada anterior." />
  }

  const { victor: v, max: m } = stats
  const leader = v.points > m.points ? 'victor' : m.points > v.points ? 'max' : null
  const leaderLabel = leader === 'victor' ? '👨 Victor' : leader === 'max' ? '👦 Max' : null

  const rows = [
    { label: 'Pronòstics fets',       v: v.placed,        m: m.placed        },
    { label: 'Oblidats',              v: v.forgotten,     m: m.forgotten     },
    { label: '🎯 Exactes',            v: v.exact,          m: m.exact         },
    { label: '⭐ Diferència correcta', v: v.gd,             m: m.gd            },
    { label: '✓ Resultat',            v: v.result,         m: m.result        },
    { label: '✗ Errats',              v: v.wrong,          m: m.wrong         },
    { label: 'Encerts',               v: v.hits,           m: m.hits          },
    { label: '% Encert',              v: `${v.accuracy}%`, m: `${m.accuracy}%` },
    { label: 'Punts',                 v: v.points,         m: m.points        },
  ]

  return (
    <div>
      <div className="big-scoreboard">
        <BigPlayerCard id="victor" emoji="👨" label="Victor" pts={v.points} leading={leader === 'victor'} />
        <div className="bsc-vs">vs</div>
        <BigPlayerCard id="max"    emoji="👦" label="Max"    pts={m.points} leading={leader === 'max'}    />
      </div>

      <p className="ls-winner">
        {leaderLabel ? `👑 ${leaderLabel} va guanyar la temporada passada` : '🤝 Empat la temporada passada'}
      </p>

      <div className="ls-table">
        <div className="ls-row ls-row-header">
          <span></span>
          <span>👨 Victor</span>
          <span>👦 Max</span>
        </div>
        {rows.map(r => (
          <div key={r.label} className="ls-row">
            <span className="ls-label">{r.label}</span>
            <span className="ls-val">{r.v}</span>
            <span className="ls-val">{r.m}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function BigPlayerCard({ emoji, label, pts, leading }) {
  return (
    <div className={`bpc ${leading ? 'bpc-leading' : ''}`}>
      {leading && <div className="bpc-crown">👑 Guanyant</div>}
      <div className="bpc-emoji">{emoji}</div>
      <div className="bpc-name">{label}</div>
      <div className="bpc-pts">{pts}<span className="bpc-label">pts</span></div>
    </div>
  )
}

// ─── Scoring guide ────────────────────────────────────────────────────────────
function ScoringGuide() {
  const rules = [
    { icon: '🎯', cls: 'pts-5', pts: '5 punts', desc: 'Resultat exacte — tots dos gols encertats',         example: 'ex. pronòstic 2–1, resultat 2–1' },
    { icon: '⭐', cls: 'pts-3', pts: '3 punts', desc: 'Resultat correcte i diferència de gols exacta',     example: 'ex. pronòstic 3–1, resultat 4–2 (totes dues victòries per 2)' },
    { icon: '✓',  cls: 'pts-1', pts: '1 punt',  desc: 'Resultat correcte (victòria / empat / derrota)',    example: 'ex. pronòstic 1–0, resultat 3–1' },
    { icon: '✗',  cls: 'pts-0', pts: '0 punts', desc: 'Resultat incorrecte',                               example: 'ex. pronòstic victòria, el Barça perd' },
  ]
  return (
    <div className="scoring-guide">
      <h2 className="scoring-guide-title">Com s'atorguen els punts</h2>
      <div className="scoring-rules">
        {rules.map(r => (
          <div key={r.pts} className="scoring-rule">
            <span className={`sr-icon ${r.cls}`}>{r.icon}</span>
            <div className="sr-body">
              <span className={`sr-pts ${r.cls}`}>{r.pts}</span>
              <span className="sr-desc">{r.desc}</span>
              <span className="sr-example">{r.example}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Utility components ───────────────────────────────────────────────────────
function Spinner({ label }) {
  return (
    <div className="spinner-wrap">
      <div className="spinner" />
      {label && <p className="muted">{label}</p>}
    </div>
  )
}

function EmptyCard({ icon, text, children }) {
  return (
    <div className="empty-card">
      {icon && <span className="empty-icon">{icon}</span>}
      <p>{text}</p>
      {children}
    </div>
  )
}

function SetupBanner() {
  return (
    <div className="setup-banner">
      <strong>⚙️ Connecta Google Sheets per desar els pronòstics</strong>
      <p>Afegeix la URL del teu Apps Script a <code>.env.local</code> com a <code>VITE_SCRIPT_URL</code>.</p>
    </div>
  )
}

// ─── Players tab ───────────────────────────────────────────────────────────────
const POS_COLOR = { G: '#f39c12', GK: '#f39c12', D: '#3498db', M: '#27ae60', F: '#e74c3c', FW: '#e74c3c' }
const GROUPS    = ['Porter', 'Defenses', 'Migcampistes', 'Davanters']

function downloadCsv(stats, season) {
  const label = PLAYER_SEASON_LABELS[season] ?? season
  const headers = [
    'Nom', 'Posició', 'Grup', 'Dorsal', 'Partits',
    'Gols', 'Assistències', 'Tirs a porta', 'Tirs totals',
    'Faltes rebudes', 'Faltes comeses',
    'Targetes grogues', 'Targetes vermelles',
    'Aturades', 'Gols encaixats',
  ]
  const rows = stats.map(p => [
    p.name, p.position, posGroup(p.position), p.jersey, p.appearances,
    p.goals, p.assists, p.shotsOnTarget, p.totalShots,
    p.foulsWon, p.foulsCommitted,
    p.yellowCards, p.redCards,
    p.saves, p.goalsConceded,
  ])
  // ';' + BOM: what Excel expects with a Catalan/Spanish locale, so columns
  // split and accents survive. Fields are quoted when needed.
  const cell = v => {
    const str = String(v ?? '')
    return /[";\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }
  const csv = '\uFEFF' + [headers, ...rows].map(r => r.map(cell).join(';')).join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url  = URL.createObjectURL(blob)
  const a    = document.createElement('a')
  a.href     = url
  a.download = `barca-jugadors-${label.replace('/', '-')}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function PlayersTab({ stats, loading, season, onSeason }) {
  // Team max values per metric for radar normalization
  const maxValues = useMemo(() => {
    const m = {}
    RADAR_AXES.forEach(ax => {
      m[ax.key] = Math.max(1, ...stats.map(p => p[ax.key] ?? 0))
    })
    return m
  }, [stats])

  // Group by position
  const grouped = useMemo(() => {
    const g = {}
    GROUPS.forEach(grp => { g[grp] = [] })
    stats.forEach(p => {
      const grp = posGroup(p.position)
      ;(g[grp] ?? g['Migcampistes']).push(p)
    })
    return g
  }, [stats])

  return (
    <div>
      {/* Season selector + CSV download */}
      <div className="filter-bar" style={{ marginBottom: '1.5rem' }}>
        {Object.entries(PLAYER_SEASON_LABELS).map(([year, label]) => (
          <button key={year}
            className={season === year ? 'pill active' : 'pill'}
            style={season === year ? { background: 'var(--barca-blue)', borderColor: 'var(--barca-blue)' } : {}}
            onClick={() => onSeason(year)}
          >{label} · La Liga</button>
        ))}
        {stats.length > 0 && (
          <button className="pill csv-btn" onClick={() => downloadCsv(stats, season)}
            title="Descarrega les estadístiques en format CSV">
            ↓ CSV
          </button>
        )}
      </div>

      {loading
        ? <Spinner label="Carregant estadístiques dels jugadors…" />
        : stats.length === 0
        ? <EmptyCard icon="📊" text="No s'han trobat estadístiques per a aquesta temporada." />
        : GROUPS.filter(g => (grouped[g]?.length ?? 0) > 0).map(grp => (
            <section key={grp} style={{ marginBottom: '2rem' }}>
              <h2 className="section-title">{grp}</h2>
              <div className="players-grid">
                {grouped[grp].map(p => (
                  <PlayerCard key={p.id} player={p} maxValues={maxValues}
                    showPhoto={season === RESULT_SEASONS[0]} />
                ))}
              </div>
            </section>
          ))
      }
    </div>
  )
}

// Photos in public/players/ are named after the CURRENT squad's shirt numbers,
// so they're only shown for the current season (numbers change between seasons).
function PlayerCard({ player: p, maxValues, showPhoto }) {
  const posColor  = POS_COLOR[p.position] ?? POS_COLOR[p.position?.[0]] ?? 'var(--muted)'
  const isGK      = ['G', 'GK'].includes(p.position)
  const initials  = (p.shortName || p.name).split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase()
  const photoSrc  = `${import.meta.env.BASE_URL}players/${String(p.jersey).padStart(2, '0')}.jpg`
  const [photoErr,    setPhotoErr   ] = useState(false)
  const [expanded,    setExpanded   ] = useState(false)

  // Close the radar modal with Escape
  useEffect(() => {
    if (!expanded) return
    const onKey = e => { if (e.key === 'Escape') setExpanded(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded])

  return (
    <div className="player-card">
      {/* Header: photo/avatar + name */}
      <div className="plc-header">
        {showPhoto && p.jersey && !photoErr
          ? <div className="plc-avatar" style={{ borderColor: posColor, padding: 0, overflow: 'hidden' }}>
              <img src={photoSrc} alt={p.shortName} className="plc-photo"
                onError={() => setPhotoErr(true)} />
              <span className="plc-avatar-pos" style={{ background: posColor }}>{p.position}</span>
            </div>
          : <div className="plc-avatar" style={{ borderColor: posColor }}>
              <span className="plc-avatar-num">{p.jersey || initials}</span>
              <span className="plc-avatar-pos" style={{ background: posColor }}>{p.position}</span>
            </div>
        }
        <div className="plc-info">
          <span className="plc-name">{p.shortName || p.name}</span>
          <span className="plc-apps">{p.appearances} partits</span>
        </div>
      </div>

      {/* Radar or GK stats */}
      {isGK
        ? <div className="plc-gk-grid">
            <GkStat val={p.appearances}   label="Partits" />
            <GkStat val={p.saves}         label="Aturades" />
            <GkStat val={p.shotsFaced}    label="Tirs rebuts" />
            <GkStat val={p.goalsConceded} label="Gols encaixats" />
          </div>
        : <>
            <div className="radar-wrap" onClick={() => setExpanded(true)} title="Amplia el radar">
              <RadarChart player={p} maxValues={maxValues} size={180} />
              <span className="radar-hint">⊕</span>
            </div>
            {expanded && createPortal(
              <div className="radar-modal" onClick={() => setExpanded(false)}>
                <div className="radar-modal-inner" onClick={e => e.stopPropagation()}>
                  <p className="radar-modal-name">{p.shortName || p.name}</p>
                  <RadarChart player={p} maxValues={maxValues} size={280} />
                  <div className="radar-modal-strip">
                    <StripStat icon="⚽" val={p.goals}         label="Gols" gold />
                    <StripStat icon="🎯" val={p.assists}       label="Assist." />
                    <StripStat icon="👟" val={p.shotsOnTarget} label="Tirs/P" />
                    <StripStat icon="💪" val={p.foulsWon}      label="F. rebudes" />
                    <StripStat icon="🔫" val={p.totalShots}    label="Tirs" />
                    <StripStat icon="🛡️" val={p.foulsCommitted} label="F. fetes" />
                  </div>
                  <button className="radar-modal-close" onClick={() => setExpanded(false)}>✕ Tanca</button>
                </div>
              </div>,
              document.body
            )}
          </>
      }

      {/* Bottom stats strip (outfield only) */}
      {!isGK && (
        <div className="plc-strip">
          <StripStat icon="⚽" val={p.goals}         label="Gols" gold />
          <StripStat icon="🎯" val={p.assists}       label="Assist." />
          <StripStat icon="👟" val={p.shotsOnTarget} label="Tirs/P" />
          <StripStat icon="💪" val={p.foulsWon}      label="F. rebudes" />
          {p.yellowCards > 0 && <span className="card-y">{p.yellowCards}</span>}
          {p.redCards    > 0 && <span className="card-r">{p.redCards}</span>}
        </div>
      )}
    </div>
  )
}

function GkStat({ val, label }) {
  return (
    <div className="plc-gk-stat">
      <span className="plc-gk-val">{Math.round(val)}</span>
      <span className="plc-gk-label">{label}</span>
    </div>
  )
}

function StripStat({ icon, val, label, gold }) {
  return (
    <div className="plc-strip-stat">
      <span className={`plc-strip-val${gold ? ' gold' : ''}`}>{Math.round(val)}</span>
      <span className="plc-strip-label">{icon} {label}</span>
    </div>
  )
}

// ─── Radar chart ───────────────────────────────────────────────────────────────
function RadarChart({ player, maxValues, size = 180 }) {
  const N  = RADAR_AXES.length
  const cx = size / 2
  const cy = size / 2
  const R  = size * 0.30      // polygon radius
  const LABEL_OFFSET = 18
  const LEVELS = 4

  const angleOf = i => (i / N) * 2 * Math.PI - Math.PI / 2   // 0 = top

  const toXY = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)]

  // Grid polygon points for one level
  const gridPoints = level => {
    const r = R * ((level + 1) / LEVELS)
    return RADAR_AXES.map((_, i) => toXY(r, angleOf(i)).join(',')).join(' ')
  }

  // Data polygon
  const dataPts = RADAR_AXES.map((ax, i) => {
    const frac = Math.min((player[ax.key] ?? 0) / maxValues[ax.key], 1)
    return toXY(R * frac, angleOf(i))
  })
  const dataPath = dataPts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ') + 'Z'

  // Label positions
  const labels = RADAR_AXES.map((ax, i) => {
    const a = angleOf(i)
    const [x, y] = toXY(R + LABEL_OFFSET, a)
    const anchor = x > cx + 4 ? 'start' : x < cx - 4 ? 'end' : 'middle'
    return { ...ax, x: x.toFixed(1), y: y.toFixed(1), anchor }
  })

  const vb = `${-LABEL_OFFSET} ${-LABEL_OFFSET} ${size + LABEL_OFFSET * 2} ${size + LABEL_OFFSET * 2}`

  return (
    <svg width={size} height={size} viewBox={vb} className="radar-svg">
      {/* Subtle attack/defense shading */}
      <path d={`M${cx},${cy} ${RADAR_AXES.slice(0,3).concat(RADAR_AXES[5]).map((_,i2) => {
        const idx = [0,1,2,5][i2]; const [x,y] = toXY(R,angleOf(idx)); return `L${x.toFixed(1)},${y.toFixed(1)}`
      }).join(' ')} Z`} fill="rgba(237,187,0,0.04)" />
      <path d={`M${cx},${cy} ${[2,3,4].map(idx => {
        const [x,y]=toXY(R,angleOf(idx)); return `L${x.toFixed(1)},${y.toFixed(1)}`
      }).join(' ')} Z`} fill="rgba(120,120,160,0.05)" />

      {/* Grid levels */}
      {Array.from({ length: LEVELS }, (_, l) => (
        <polygon key={l} points={gridPoints(l)} fill="none"
          stroke={`rgba(255,255,255,${0.05 + l * 0.025})`} strokeWidth="0.75" />
      ))}

      {/* Axes */}
      {RADAR_AXES.map((_, i) => {
        const [x2, y2] = toXY(R, angleOf(i))
        return <line key={i} x1={cx} y1={cy} x2={x2.toFixed(1)} y2={y2.toFixed(1)}
          stroke="rgba(255,255,255,0.12)" strokeWidth="0.75" />
      })}

      {/* Axis labels */}
      {labels.map((l, i) => (
        <text key={i} x={l.x} y={l.y} textAnchor={l.anchor} dominantBaseline="middle"
          fontSize="8.5" fontWeight="600"
          fill={i < 2 || i === 5 ? 'rgba(237,187,0,0.85)' : 'rgba(150,150,200,0.85)'}>
          {l.label}
        </text>
      ))}

      {/* Data fill */}
      <path d={dataPath} fill="rgba(0,77,152,0.28)" stroke="#004D98" strokeWidth="1.75" strokeLinejoin="round" />

      {/* Data points */}
      {dataPts.map(([x, y], i) => (
        <circle key={i} cx={x.toFixed(1)} cy={y.toFixed(1)} r="2.5"
          fill="#004D98" stroke="rgba(255,255,255,0.6)" strokeWidth="0.75" />
      ))}
    </svg>
  )
}
