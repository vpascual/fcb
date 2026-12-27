// Pure scoring helpers — no React, no fetch — so they can be unit-tested
// with `npm test` (node --test).

export const PLAYERS = ['victor', 'max']

// A prediction value counts as placed only if it is a real number.
// The sheet returns '' for empty cells.
export function isPlaced(v) {
  return v !== '' && v != null && !Number.isNaN(Number(v))
}

// Scoring rules change on 1 January 2027 (Madrid time); the first match under
// the new rules is Espanyol–Barça on 2 Jan 2027. Earlier matches keep the
// classic rules, so past points never change.
//   classic: exact 5 · goal difference 3 · result 1 · wrong 0
//   bonus:   exact 5 + total goals of the match (90') · goal difference 3 · result 1 · wrong 0
// The bonus is only for an exact hit: getting one team's goals right is worth nothing extra.
export const BONUS_RULES_FROM = new Date('2027-01-01T00:00:00+01:00')

export function rulesFor(match) {
  const d = match?.date ? new Date(match.date) : null
  return d && d >= BONUS_RULES_FROM ? 'bonus' : 'classic'
}

// hitKind(barcaGoals, oppGoals, predBarca, predOpp)
//   'exact' | 'gd' (correct result + goal difference) | 'result' | 'wrong'
//   null = no prediction
export function hitKind(barcaGoals, oppGoals, predBarca, predOpp) {
  if (!isPlaced(predBarca) || !isPlaced(predOpp)) return null
  const pb = Number(predBarca), po = Number(predOpp)
  if (barcaGoals === pb && oppGoals === po) return 'exact'
  const aGD = barcaGoals - oppGoals, pGD = pb - po
  if (aGD === pGD) return 'gd'                    // same GD implies same sign
  if (Math.sign(aGD) === Math.sign(pGD)) return 'result'
  return 'wrong'
}

// calcPoints(barcaGoals, oppGoals, predBarca, predOpp, rules = 'classic') → number | null
export function calcPoints(barcaGoals, oppGoals, predBarca, predOpp, rules = 'classic') {
  const kind = hitKind(barcaGoals, oppGoals, predBarca, predOpp)
  if (kind == null) return null
  if (kind === 'exact') return rules === 'bonus' ? 5 + barcaGoals + oppGoals : 5
  return { gd: 3, result: 1, wrong: 0 }[kind]
}

// Predictions are stored in home/away order (`victorHome`, `victorAway`),
// while calcPoints works in Barça/opponent order. This is the single place
// that does the swap.
export function playerPrediction(pred, playerId) {
  if (!pred) return { home: null, away: null, placed: false }
  const home = pred[`${playerId}Home`]
  const away = pred[`${playerId}Away`]
  return { home, away, placed: isPlaced(home) && isPlaced(away) }
}

function barcaOrder(match, pred, playerId) {
  const { home, away, placed } = playerPrediction(pred, playerId)
  if (!placed) return null
  return match.isHome ? [home, away] : [away, home]
}

export function pointsFor(match, pred, playerId) {
  const p = barcaOrder(match, pred, playerId)
  return p && calcPoints(match.barcaGoals, match.opponentGoals, p[0], p[1], rulesFor(match))
}

export function kindFor(match, pred, playerId) {
  const p = barcaOrder(match, pred, playerId)
  return p && hitKind(match.barcaGoals, match.opponentGoals, p[0], p[1])
}

// Who leads: more points; on a tie, more exact hits; else null (draw).
export function leaderOf(a, b) {
  if (a.points !== b.points) return a.points > b.points ? 'victor' : 'max'
  if (a.exact  !== b.exact)  return a.exact  > b.exact  ? 'victor' : 'max'
  return null
}

// Result after 90 minutes. Extra time is ignored; a penalty shoot-out is a draw.
export function resultOf(barcaGoals, oppGoals) {
  return barcaGoals > oppGoals ? 'W' : barcaGoals < oppGoals ? 'L' : 'D'
}

// ESPN `linescores` per competitor: [1st half, 2nd half, ET1, ET2, shoot-out].
// The 90-minute score is the sum of the first two periods.
// Returns null when the breakdown is missing, so callers never fall back to
// the extra-time score silently.
export function regulationGoals(linescores) {
  if (!Array.isArray(linescores) || linescores.length < 2) return null
  const goals = linescores.slice(0, 2).map(l => Number(l?.value ?? l?.displayValue))
  if (goals.some(g => Number.isNaN(g))) return null
  return goals[0] + goals[1]
}

// Sanitise what the user types into a score box: '' or an integer 0..20.
export function sanitizeScoreInput(raw) {
  const str = String(raw ?? '').trim()
  if (str.startsWith('-')) return ''
  const digits = str.split(/[.,]/)[0].replace(/\D/g, '').slice(0, 2)
  if (digits === '') return ''
  return String(Math.min(20, Number(digits)))
}
