import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.suppressions-nested-file'

const expectedDiagnostics = []

export const test: Test = async ({ Command, FileSystem, Main }) => {
  const tmpDir = await FileSystem.getTmpDir({ scheme: 'file' })
  const eslintDirectory = `${tmpDir}/node_modules/eslint`
  const eslintEntry = decodeURIComponent(new URL(import.meta.resolve('../../../node_modules/eslint/lib/api.js')).pathname.replace(/^\/remote/, ''))
  await FileSystem.mkdir(`${tmpDir}/node_modules`)
  await FileSystem.mkdir(eslintDirectory)
  await FileSystem.mkdir(`${tmpDir}/src`)
  await FileSystem.mkdir(`${tmpDir}/src/nested`)
  const uri = `${tmpDir}/src/nested/test.js`
  const text = 'debugger'
  await FileSystem.setFiles([
    {
      content: JSON.stringify({ main: 'index.cjs', name: 'eslint' }),
      uri: `${eslintDirectory}/package.json`,
    },
    {
      content: `module.exports = require(${JSON.stringify(eslintEntry)})`,
      uri: `${eslintDirectory}/index.cjs`,
    },
    {
      content: JSON.stringify({
        'src/nested/test.js': { 'no-debugger': { count: 1 } },
      }),
      uri: `${tmpDir}/eslint-suppressions.json`,
    },
    {
      content: text,
      uri,
    },
  ])
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', tmpDir)
  await Main.openUri(uri)

  const diagnostics = (await Command.executeExtensionCommand('eslint.lint', {
    text,
    uri,
  })) as readonly { source: string; type: string }[]
  const actualDiagnostics = diagnostics.map(({ source, type }) => ({
    source,
    type,
  }))
  if (JSON.stringify(actualDiagnostics) !== JSON.stringify(expectedDiagnostics)) {
    throw new Error(`Unexpected diagnostics: ${JSON.stringify(diagnostics)}`)
  }
}
