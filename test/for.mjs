// Runs the tests about one source file, for prove.run in .factory/factory.json.
// A file without tests of its own passes here, and the whole suite judges it.
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { basename } from 'node:path'

const own = `test/${basename(process.argv[2], '.mjs')}.test.mjs`
process.exit(existsSync(own) ? spawnSync('node', ['--test', own], { stdio: 'inherit' }).status ?? 1 : 0)
