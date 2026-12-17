import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.code-actions.disable-file'

export const test: Test = async ({ Editor, EditorSourceAction, expect, FileSystem, Locator, Main, Workspace }) => {
  const content = "console.log('test')"
  const workspaceUri = `file://${new URL('../fixtures/eslint-code-actions', import.meta.url).pathname.replace(/^\/remote/, '')}`
  const uri = `${workspaceUri}/disable-file.js`
  await FileSystem.writeFile(uri, content)
  await Workspace.setUri(workspaceUri)
  await Main.openUri(uri)
  await Editor.setCursor(0, 5)
  await Editor.openSourceActions()

  const action = Locator('.SourceActionItem', {
    hasText: 'Disable for the entire file: no-console',
  })
  await expect(action).toBeVisible()
  await EditorSourceAction.selectItem('Disable for the entire file: no-console')
  await Editor.shouldHaveText(`/* eslint-disable no-console */\n${content}`)
}
