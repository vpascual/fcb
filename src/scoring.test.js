import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  calcPoints, pointsFor, resultOf, regulationGoals, sanitizeScoreInput, isPlaced,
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
