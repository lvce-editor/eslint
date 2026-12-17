import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.plugin-cspell-identifiers'

export const test: Test = async ({ Command, FileSystem }) => {
  const workspaceUri = `file://${new URL('../fixtures/eslint-plugin-cspell-disabled', import.meta.url).pathname.replace(/^\/remote/, '')}`
  const uri = `${workspaceUri}/identifiers.js`
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', workspaceUri)
  const text = await FileSystem.readFile(uri)
  await Command.executeExtensionCommand('eslint.lint', {
    text: `// comment\n${text}`,
    uri,
  })
  const diagnostics = await Command.executeExtensionCommand('eslint.lint', {
    text,
    uri,
  })
  if (JSON.stringify(diagnostics) !== '[]') {
    throw new Error(`Unexpected diagnostics: ${JSON.stringify(diagnostics)}`)
  }
}
