import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.plugin-cspell-disabled'

export const test: Test = async ({ Command, FileSystem, Main }) => {
  const workspaceUri = `file://${new URL('../fixtures/eslint-plugin-cspell-disabled', import.meta.url).pathname.replace(/^\/remote/, '')}`
  // Preserve the filesystem-path input used by this Cspell fixture.
  const uri = `${decodeURIComponent(new URL(workspaceUri).pathname)}/test.js`
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', workspaceUri)
  await Main.openUri(uri)

  const text = await FileSystem.readFile(uri)
  const diagnostics = (await Command.executeExtensionCommand('eslint.lint', {
    text,
    uri,
  })) as readonly { readonly source: string; readonly type: string }[]
  const actual = diagnostics.map(({ source, type }) => ({ source, type }))
  const expected = [
    { source: '@cspell/spellchecker', type: 'error' },
    { source: 'no-debugger', type: 'error' },
  ]
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Unexpected diagnostics: ${JSON.stringify(diagnostics)}`)
  }
}
