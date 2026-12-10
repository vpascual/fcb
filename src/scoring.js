// Pure scoring helpers — no React, no fetch — so they can be unit-tested
// with `npm test` (node --test).

export const PLAYERS = ['victor', 'max']

// A prediction value counts as placed only if it is a real number.
// The sheet returns '' for empty cells.
export function isPlaced(v) {
  return v !== '' && v != null && !Number.isNaN(Number(v))
}

// calcPoints(barcaGoals, oppGoals, predBarca, predOpp)
//   5 = exact score, 3 = correct result + goal difference, 1 = correct result, 0 = wrong
//   null = no prediction
export function calcPoints(barcaGoals, oppGoals, predBarca, predOpp) {
  if (!isPlaced(predBarca) || !isPlaced(predOpp)) return null
  const pb = Number(predBarca), po = Number(predOpp)
  if (barcaGoals === pb && oppGoals === po) return 5
  const aGD = barcaGoals - oppGoals, pGD = pb - po
  if (aGD === pGD) return 3                       // same GD implies same sign
  if (Math.sign(aGD) === Math.sign(pGD)) return 1
  return 0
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

export function pointsFor(match, pred, playerId) {
  const { home, away, placed } = playerPrediction(pred, playerId)
  if (!placed) return null
  const [pb, po] = match.isHome ? [home, away] : [away, home]
  return calcPoints(match.barcaGoals, match.opponentGoals, pb, po)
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
