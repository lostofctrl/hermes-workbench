// Test-only: expose tests/stubs/plugin-sdk.mjs as node_modules/@hermes/plugin-sdk so
// desktop/plugin.js resolves its real import specifiers under plain `node --test`.
// React and react/jsx-runtime are the REAL npm packages, as in the desktop app.
import fs from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const dir = path.join(root, 'node_modules', '@hermes', 'plugin-sdk')
await fs.mkdir(dir, { recursive: true })
await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: '@hermes/plugin-sdk', type: 'module', main: 'index.mjs' }))
await fs.writeFile(path.join(dir, 'index.mjs'), "export * from '../../../tests/stubs/plugin-sdk.mjs'\n")
console.log('installed @hermes/plugin-sdk test stub')
