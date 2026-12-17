import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.config-json-import'

// The standalone runner does not provide the installed ESLint extension and workspace package fixture.
export const skip = 1

export const test: Test = async ({ Command, FileSystem, Main }) => {
  const tmpDir = await FileSystem.getTmpDir({ scheme: 'file' })
  const eslintDirectory = `${tmpDir}/node_modules/eslint`
  const eslintEntry = decodeURIComponent(new URL(import.meta.resolve('../../../node_modules/eslint/lib/api.js')).pathname.replace(/^\/remote/, ''))
  await FileSystem.mkdir(`${tmpDir}/node_modules`)
  await FileSystem.mkdir(eslintDirectory)
  await FileSystem.setFiles([
    {
      content: JSON.stringify({ main: 'index.cjs', name: 'eslint' }),
      uri: `${eslintDirectory}/package.json`,
    },
    {
      content: `module.exports = require(${JSON.stringify(eslintEntry)})`,
      uri: `${eslintDirectory}/index.cjs`,
    },
  ])
  await FileSystem.writeFiles([
    {
      content: `module.exports = require('./config.json')`,
      uri: `${tmpDir}/eslint.config.cjs`,
    },
    {
      content: `[{"rules":{"no-constant-condition":"error"}}]`,
      uri: `${tmpDir}/config.json`,
    },
    { content: `if (true) console.log('x')`, uri: `${tmpDir}/test.js` },
  ])
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', tmpDir)
  await Main.openUri(`${tmpDir}/test.js`)

  const uri = `${tmpDir}/test.js`
  const text = await FileSystem.readFile(uri)
  const diagnostics = (await Command.executeExtensionCommand('eslint.lint', {
    text,
    uri,
  })) as readonly {
    readonly message: string
    readonly severity: string
    readonly source: string
  }[]
  if (diagnostics.length !== 1 || diagnostics[0].source !== 'no-constant-condition') {
    throw new Error(`Unexpected diagnostics: ${JSON.stringify(diagnostics)}`)
  }
}
