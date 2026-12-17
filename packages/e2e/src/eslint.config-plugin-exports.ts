import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.config-plugin-exports'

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
  const pluginDir = `${tmpDir}/node_modules/eslint-plugin-demo`
  await FileSystem.mkdir(`${tmpDir}/node_modules`)
  await FileSystem.mkdir(pluginDir)
  await FileSystem.writeFiles([
    {
      content: `import demo from 'eslint-plugin-demo'; export default [{ plugins: { demo }, rules: { 'demo/no-bar': 'warn' } }]`,
      uri: `${tmpDir}/eslint.config.js`,
    },
    {
      content: `export default { rules: { 'no-bar': { create(context) { return { Identifier(node) { if (node.name === 'bar') context.report({ node, message: 'Avoid bar' }) } } } } } }`,
      uri: `${pluginDir}/browser.js`,
    },
    {
      content: `{"exports":{".":{"import":"./browser.js","require":"./node.cjs"}}}`,
      uri: `${pluginDir}/package.json`,
    },
    { content: 'const bar = 1', uri: `${tmpDir}/test.js` },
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
  if (diagnostics.length !== 1 || diagnostics[0].source !== 'demo/no-bar') {
    throw new Error(`Unexpected diagnostics: ${JSON.stringify(diagnostics)}`)
  }
}
