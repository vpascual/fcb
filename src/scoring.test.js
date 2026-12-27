import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  calcPoints, pointsFor, kindFor, rulesFor, leaderOf, resultOf, regulationGoals, sanitizeScoreInput, isPlaced,
} from './scoring.js'

test('calcPoints: exact, goal difference, result, wrong', () => {
  assert.equal(calcPoints(2, 1, 2, 1), 5)
  assert.equal(calcPoints(4, 2, 3, 1), 3)
  assert.equal(calcPoints(2, 2, 1, 1), 3)  // draw with different score = same GD
  assert.equal(calcPoints(3, 1, 1, 0), 1)
  assert.equal(calcPoints(0, 1, 2, 0), 0)
  assert.equal(calcPoints(1, 1, 2, 1), 0)
})

test('calcPoints: missing prediction is null, string numbers accepted', () => {
  assert.equal(calcPoints(1, 0, '', 0), null)
  assert.equal(calcPoints(1, 0, null, 0), null)
  assert.equal(calcPoints(1, 0, '1', '0'), 5)
})

test('pointsFor: home game uses home/away as Barça/opponent', () => {
  const match = { isHome: true, barcaGoals: 3, opponentGoals: 0 }
  const pred = { victorHome: 3, victorAway: 0, maxHome: 0, maxAway: 3 }
  assert.equal(pointsFor(match, pred, 'victor'), 5)
  assert.equal(pointsFor(match, pred, 'max'), 0)
})

test('pointsFor: away game swaps home/away (regression)', () => {
  // Real Madrid 1–2 Barça: Barça is the away team
  const match = { isHome: false, barcaGoals: 2, opponentGoals: 1 }
  const pred = { victorHome: 1, victorAway: 2, maxHome: 2, maxAway: 1 }
  assert.equal(pointsFor(match, pred, 'victor'), 5)
  assert.equal(pointsFor(match, pred, 'max'), 0)
})

test('pointsFor: no row or empty cells -> null', () => {
  const match = { isHome: true, barcaGoals: 1, opponentGoals: 0 }
  assert.equal(pointsFor(match, undefined, 'victor'), null)
  assert.equal(pointsFor(match, { victorHome: '', victorAway: '' }, 'victor'), null)
  assert.equal(pointsFor(match, { victorHome: 1, victorAway: '' }, 'victor'), null)
})

test('regulationGoals: 90-minute score from ESPN linescores', () => {
  // Copa del Rey final 2025, Barça 3–2 Madrid AET (2–2 after 90)
  const bar = [{ displayValue: '1' }, { displayValue: '1' }, { displayValue: '0' }, { displayValue: '1' }]
  const rma = [{ displayValue: '0' }, { displayValue: '2' }, { displayValue: '0' }, { displayValue: '0' }]
  assert.equal(regulationGoals(bar), 2)
  assert.equal(regulationGoals(rma), 2)
  // Shoot-out period is ignored
  assert.equal(regulationGoals([{ value: 1 }, { value: 0 }, { value: 0 }, { value: 0 }, { value: 2 }]), 1)
  assert.equal(regulationGoals([]), null)
  assert.equal(regulationGoals(undefined), null)
})

test('resultOf: penalties count as a draw', () => {
  assert.equal(resultOf(1, 1), 'D')
  assert.equal(resultOf(2, 1), 'W')
  assert.equal(resultOf(0, 1), 'L')
})

test('sanitizeScoreInput', () => {
  assert.equal(sanitizeScoreInput(''), '')
  assert.equal(sanitizeScoreInput('3'), '3')
  assert.equal(sanitizeScoreInput('-1'), '')
  assert.equal(sanitizeScoreInput('1.5'), '1')
  assert.equal(sanitizeScoreInput('99'), '20')
  assert.equal(sanitizeScoreInput('007'), '0')
})

test('isPlaced', () => {
  assert.equal(isPlaced(0), true)
  assert.equal(isPlaced('0'), true)
  assert.equal(isPlaced(''), false)
  assert.equal(isPlaced(null), false)
})

test('bonus rules from 1 Jan 2027: exact = 5 + total goals, the rest unchanged', () => {
  const at = (iso, bg, og) => ({ isHome: true, barcaGoals: bg, opponentGoals: og, date: new Date(iso) })
  const p = (h, a) => ({ victorHome: h, victorAway: a })
  const old = at('2026-12-19T20:00:00Z', 2, 1), neu = at('2027-01-02T20:00:00Z', 2, 1)
  // classic rules kept for every match before 2027
  assert.equal(pointsFor(old, p(2, 1), 'victor'), 5)
  assert.equal(pointsFor(at('2026-12-31T22:59:00Z', 5, 1), p(5, 1), 'victor'), 5)
  assert.equal(pointsFor({ isHome: true, barcaGoals: 2, opponentGoals: 1 }, p(2, 1), 'victor'), 5) // no date
  // new rules
  assert.equal(pointsFor(neu, p(2, 1), 'victor'), 8)
  assert.equal(pointsFor(at('2027-01-02T20:00:00Z', 5, 1), p(5, 1), 'victor'), 11)
  assert.equal(pointsFor(at('2027-01-02T20:00:00Z', 1, 0), p(1, 0), 'victor'), 6)
  assert.equal(pointsFor(at('2027-01-02T20:00:00Z', 0, 0), p(0, 0), 'victor'), 5)
  assert.equal(pointsFor(at('2027-01-02T20:00:00Z', 4, 2), p(3, 1), 'victor'), 3)
  assert.equal(pointsFor(at('2027-01-02T20:00:00Z', 5, 2), p(5, 0), 'victor'), 1) // one team's goals right: no bonus
  assert.equal(pointsFor(at('2027-01-02T20:00:00Z', 1, 2), p(2, 1), 'victor'), 0)
  // away game: still in home/away order
  assert.equal(pointsFor({ isHome: false, barcaGoals: 4, opponentGoals: 1, date: new Date('2027-01-02T20:00:00Z') }, p(1, 4), 'victor'), 10)
  assert.equal(kindFor(neu, p(2, 1), 'victor'), 'exact')
  assert.equal(kindFor(neu, p(3, 1), 'victor'), 'result')
  assert.equal(kindFor(neu, {}, 'victor'), null)
  assert.equal(rulesFor(old), 'classic')
  assert.equal(rulesFor(neu), 'bonus')
})

test('leaderOf: points, then exact hits, else draw', () => {
  assert.equal(leaderOf({ points: 10, exact: 0 }, { points: 9, exact: 3 }), 'victor')
  assert.equal(leaderOf({ points: 10, exact: 1 }, { points: 10, exact: 2 }), 'max')
  assert.equal(leaderOf({ points: 10, exact: 2 }, { points: 10, exact: 2 }), null)
})
