import { CODE, EVERY_LINE, EDGES, run } from './example.mjs'

// Found by provenmill in the code above, in the order it lists them.
const BUGS = [
  { at: 57, from: '<', to: '<=' }, { at: 57, from: '<', to: '>=' },
  { at: 93, from: '<', to: '<=' }, { at: 93, from: '<', to: '>=' },
  { at: 161, from: '100', to: '101' }, { at: 202, from: '-', to: '+' },
]
const SUITES = { lines: EVERY_LINE, edges: EDGES }
const $ = (selector) => document.querySelector(selector)
const results = new Map()
let current = null
let playing = null

const spots = new Map()
const code = $('#code')
code.textContent = ''
let from = 0
for (const at of new Set(BUGS.map((bug) => bug.at))) {
  const token = BUGS.find((bug) => bug.at === at).from
  const spot = Object.assign(document.createElement('button'), { type: 'button', className: 'spot', textContent: token })
  spot.addEventListener('click', () => { stop(); show(after(at)) })
  code.append(CODE.slice(from, at), spot)
  spots.set(at, spot)
  from = at + token.length
}
code.append(CODE.slice(from))

// Clicking a spot again tries its next bug, and then takes it out.
function after(at) {
  const here = BUGS.filter((bug) => bug.at === at)
  return here[current?.at === at ? here.indexOf(current) + 1 : 0] ?? null
}

function show(bug) {
  current = bug
  if (bug) results.set(bug, Object.fromEntries(Object.entries(SUITES).map(([name, tests]) => [name, run(tests, bug)])))
  draw()
}

function draw() {
  for (const [at, spot] of spots) {
    const planted = current?.at === at
    const original = BUGS.find((bug) => bug.at === at).from
    spot.textContent = planted ? current.to : original
    spot.setAttribute('aria-pressed', planted)
    spot.setAttribute('aria-label', planted ? `Bug planted: ${original} changed to ${current.to}` : `Plant a bug at ${original}`)
  }
  for (const name of Object.keys(SUITES)) {
    const box = $(`[data-suite="${name}"]`)
    const caught = [...results.values()].filter((result) => result[name].caught).length
    const done = !current && results.size === BUGS.length
    let [state, says] = ['', 'All green.']
    if (current) {
      const { failed } = results.get(current)[name]
      ;[state, says] = failed.length ? ['caught', `Caught by “${failed[0]}”.`] : ['missed', 'Still green. The bug got through.']
    } else if (done) {
      const open = caught / BUGS.length >= 0.8
      ;[state, says] = [open ? 'caught' : 'partly', `${caught} of ${BUGS.length} caught, so the file is ${open ? 'open' : 'guarded'}.`]
    }
    box.className = `suite ${state}`
    box.querySelector('.suite-says').textContent = says
    box.querySelector('.cells').replaceChildren(...BUGS.map((bug) => {
      const result = results.get(bug)?.[name]
      return Object.assign(document.createElement('i'), { className: result ? (result.caught ? 'yes' : 'no') : '', textContent: result ? (result.caught ? '✓' : '×') : '' })
    }))
  }
  $('#all').disabled = Boolean(playing)
}

function stop() {
  clearTimeout(playing)
  playing = null
}
function play(index) {
  playing = index < BUGS.length ? setTimeout(() => play(index + 1), 1100) : null
  show(BUGS[index] ?? null)
}
$('#all').addEventListener('click', () => { stop(); results.clear(); play(0) })
$('#reset').addEventListener('click', () => { stop(); results.clear(); show(null) })

for (const button of document.querySelectorAll('[data-copy]')) {
  button.hidden = false
  button.addEventListener('click', async () => {
    const text = [...button.previousElementSibling.children].map((line) => line.textContent).join('\n')
    try { await navigator.clipboard.writeText(text); button.textContent = 'Copied' } catch { getSelection().selectAllChildren(button.previousElementSibling); button.textContent = 'Selected' }
    setTimeout(() => { button.textContent = 'Copy' }, 1600)
  })
}
draw()
