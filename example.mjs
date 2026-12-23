// The code and the tests shown on the page. Everything here really runs.
export const CODE = `function price(amount, deal, today) {
  if (deal.expires < today) return amount
  if (amount < deal.minimum) return amount
  const off = amount * deal.percent / 100
  return Math.max(deal.floor, amount - off)
}`

const deal = { expires: '2026-06-30', minimum: 20, percent: 10, floor: 5 }
const JUNE = '2026-06-15'
const is = (name, run, expected) => ({ name, passes: (price) => { try { return run(price) === expected } catch { return false } } })

// Three tests. Together they run every line.
export const EVERY_LINE = [
  is('takes 10% off', (price) => price(100, deal, JUNE), 90),
  is('ignores an old deal', (price) => price(100, deal, '2027-01-01'), 100),
  is('ignores a small order', (price) => price(6, deal, JUNE), 6),
]

// The same three, and the edges.
export const EDGES = [
  ...EVERY_LINE,
  is('still works on its last day', (price) => price(100, deal, '2026-06-30'), 90),
  is('works from the exact minimum', (price) => price(20, deal, JUNE), 18),
  is('never goes below the floor', (price) => price(40, { ...deal, percent: 95 }, JUNE), 5),
]

const load = (code) => new Function(`return ${code}`)()
export const plant = (bug) => (bug ? CODE.slice(0, bug.at) + bug.to + CODE.slice(bug.at + bug.from.length) : CODE)
export function run(tests, bug) {
  const price = load(plant(bug))
  const failed = tests.filter((test) => !test.passes(price)).map(({ name }) => name)
  return { caught: failed.length > 0, failed }
}
