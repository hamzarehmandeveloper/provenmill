import { test } from 'node:test'
import assert from 'node:assert/strict'
import { amount, markdown, seconds, terminal, waitNote } from '../src/report.mjs'

const RESULT = {
  verdict: 'REVIEW', files: ['a.js', 'b.js'],
  gates: [
    { name: 'lint', status: 'pass', problems: 42, seconds: 1.23, output: '' },
    { name: 'test', status: 'fail', problems: null, seconds: 75, output: Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') },
  ],
  bugs: { planted: 4, caught: 3 },
  findings: [
    { level: 'stop', guard: 'test', where: null, message: 'It failed.' },
    { level: 'review', guard: 'zone', where: 'b.js', message: 'Look here.' },
    { level: 'note', guard: 'bugs', where: 'a.js:3', message: 'By the way.' },
  ],
}

test('the terminal shows the gates, the bugs, every finding and the verdict', () => {
  const lines = terminal(RESULT).split('\n')
  assert.deepEqual(lines.slice(0, 11), [
    '',
    '  ✔ lint      pass, 42 known problems  1.2s',
    '  ✖ test      fail  1m 15s',
    '  ● bugs      3 of 4 caught',
    '',
    '  ✖ test', '    It failed.',
    '  ● zone  b.js', '    Look here.',
    '  · bugs  a.js:3', '    By the way.',
  ])
  assert.deepEqual(lines.slice(11, 14), ['', '  ── test ──', '  line 6']) // the last 25 lines
  assert.deepEqual(lines.slice(-4), ['  line 30', '', '  REVIEW  The gates are green, but a person should look at the points below. (2 files)', ''])
})

test('bugs get a tick only when every one was caught', () => {
  const line = (bugs) => terminal({ ...RESULT, gates: [], findings: [], bugs }).split('\n')[1]
  assert.equal(line({ planted: 4, caught: 4 }), '  ✔ bugs      4 of 4 caught')
  assert.equal(line({ planted: 4, caught: 2, partial: true }), '  ● bugs      2 of 4 caught (ran out of time before planting them all)')
  assert.equal(line({ planted: 0, caught: 0 }), '  ✔ bugs      none planted; this change has no logic to break')
  assert.equal(line(null), '  ● bugs      not planted, because the line had already stopped')
})

test('the pull request report groups the findings, worst first', () => {
  assert.equal(markdown(RESULT, { attempts: 2, cost: null }), `### REVIEW: The gates are green, but a person should look at the points below.

| Check | Result | Time |
|---|---|---|
| lint | pass, 42 known problems | 1.2s |
| test | fail | 1m 15s |
| planted bugs | 3 of 4 caught | |

**Stopped by**

- **test**: It failed.

**Look at**

- **zone** \`b.js\`: Look here.

**Also seen**

- **bugs** \`a.js:3\`: By the way.

<sub>2 files · attempts: 2 · checked by provenmill</sub>
`)
})

test('says how long planting will take, once that is a minute or more', () => {
  assert.equal(waitNote({ seconds: 9.9, planned: 5, jobs: 1 }), null)
  assert.match(waitNote({ seconds: 10, planned: 5, jobs: 1 }), /takes 10s, so 5 planted bugs need about 1 minute,.*\n.*--jobs 3/)
  assert.match(waitNote({ seconds: 60, planned: 6, jobs: 3 }), /about 3 minutes/)
  assert.doesNotMatch(waitNote({ seconds: 60, planned: 6, jobs: 3 }), /--jobs/)
})

test('writes times and amounts the way people do', () => {
  assert.deepEqual([59.94, 60, 135].map(seconds), ['59.9s', '1m 0s', '2m 15s'])
  assert.deepEqual([0, 1, 2].map(amount), ['0 files', '1 file', '2 files'])
})
