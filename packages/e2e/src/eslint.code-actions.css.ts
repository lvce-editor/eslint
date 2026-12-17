import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.code-actions.css'

export const test: Test = async ({ Command, Editor, expect, FileSystem, Locator, Main }) => {
  const content = '.example {\n  color: red !important;\n}'
  const workspaceUri = `file://${new URL('../fixtures/eslint-plugin-css', import.meta.url).pathname.replace(/^\/remote/, '')}`
  const uri = `${workspaceUri}/code-action.css`
  await FileSystem.writeFile(uri, content)
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', workspaceUri)
  await Main.openUri(uri)
  await Editor.setCursor(1, 16)
  await Editor.openSourceActions()

  const action = Locator('.SourceActionItem', {
    hasText: 'Disable for this line: css/no-important',
  })
  await expect(action).toBeVisible()
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('EditorSourceAction.selectItem', 'Disable for this line: css/no-important')
  await Editor.shouldHaveText('.example {\n  /* eslint-disable-next-line css/no-important */\n  color: red !important;\n}')
}
