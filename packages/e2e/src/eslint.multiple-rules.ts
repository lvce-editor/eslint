import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.multiple-rules'

// The standalone runner does not provide the installed ESLint extension and workspace package fixture.
export const skip = 1

const expectedDiagnostics = [
  {
    message: "'unused' is assigned a value but never used.",
    severity: 'warning',
    source: 'no-unused-vars',
  },
  {
    message: "'missing' is not defined.",
    severity: 'error',
    source: 'no-undef',
  },
]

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
  const uri = `${tmpDir}/test.js`
  await FileSystem.writeFile(uri, 'const unused = missing')
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', tmpDir)
  await Main.openUri(uri)

  const text = await FileSystem.readFile(uri)
  const diagnostics = (await Command.executeExtensionCommand('eslint.lint', {
    text,
    uri,
  })) as readonly {
    readonly message: string
    readonly severity: string
    readonly source: string
  }[]
  const actualDiagnostics = diagnostics.map(({ message, severity, source }) => ({ message, severity, source }))
  if (JSON.stringify(actualDiagnostics) !== JSON.stringify(expectedDiagnostics)) {
    throw new Error(`Unexpected diagnostics: ${JSON.stringify(diagnostics)}`)
  }
}
