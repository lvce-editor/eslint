import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.plugin-react-hooks'

export const test: Test = async ({ Command, Editor, expect, Locator, Main, Panel, Settings }) => {
  const workspaceUri = `file://${new URL('../fixtures/eslint-plugin-react-hooks', import.meta.url).pathname.replace(/^\/remote/, '')}`
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', workspaceUri)
  await Settings.update({ 'editor.diagnostics': true })
  await Main.openUri(`${workspaceUri}/App.tsx`)

  await Editor.shouldHaveDiagnostics([
    {
      columnIndex: 4,
      endColumnIndex: 13,
      endRowIndex: 4,
      message: 'React Hook "useEffect" is called conditionally. React Hooks must be called in the exact same order in every component render.',
      rowIndex: 4,
      source: 'react-hooks/rules-of-hooks',
      type: 'error',
    },
    {
      columnIndex: 7,
      endColumnIndex: 9,
      endRowIndex: 6,
      message: "React Hook useEffect has a missing dependency: 'value'. Either include it or remove the dependency array.",
      rowIndex: 6,
      source: 'react-hooks/exhaustive-deps',
      type: 'warning',
    },
  ])
  const diagnostic = Locator('.Diagnostic.DiagnosticError')
  await expect(diagnostic).toBeVisible()
  await Panel.open('Problems')
  const problems = Locator('.Problem')
  await expect(problems).toHaveCount(3)
}
