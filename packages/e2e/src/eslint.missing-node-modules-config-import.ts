import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.missing-node-modules-config-import'

export const test: Test = async ({ Command, expect, FileSystem, Locator, Main, Panel, Settings }) => {
  const tmpDir = await FileSystem.getTmpDir({ scheme: 'file' })
  await FileSystem.writeFiles([
    {
      content: "import { defineConfig } from 'eslint/config'; export default defineConfig([])",
      uri: `${tmpDir}/eslint.config.js`,
    },
    {
      content: '{"private":true,"devDependencies":{"eslint":"^10.0.0"}}',
      uri: `${tmpDir}/package.json`,
    },
    { content: 'const value = 1', uri: `${tmpDir}/test.js` },
  ])
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', tmpDir)
  await Settings.update({ 'editor.diagnostics': true })
  await Main.openUri(`${tmpDir}/test.js`)

  await Panel.open('Problems')
  const message =
    'ESLint could not find "eslint/config". Project dependencies may not be installed. Run "npm ci" (or "npm install" if there is no package-lock.json) in the project folder.'
  const problems = Locator('.Problem')
  await expect(problems).toHaveCount(2)
  const problem = problems.nth(1)
  await expect(problem).toBeVisible()
  await expect(problem).toHaveText(`${message}eslint [Ln 1, Col 1]`)
}
