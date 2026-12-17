import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.performance-trace-config-not-found'

export const test: Test = async ({ Command, Editor, FileSystem, Main }) => {
  const tmpDir = await FileSystem.getTmpDir({ scheme: 'file' })
  const uri = `${tmpDir}/test.js`
  await FileSystem.writeFile(uri, 'debugger')
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', tmpDir)
  await Main.openUri(uri)

  const trace = (await Command.executeExtensionCommand('eslint.showPerformanceTrace', {
    text: 'debugger',
    uri,
  })) as PerformanceTrace
  await Editor.shouldHaveText(JSON.stringify(trace, null, 2))
  if (
    !trace.configDiscovery ||
    trace.error?.stage !== 'configDiscovery' ||
    trace.error?.details?.code !== 'ESLINT_CONFIG_NOT_FOUND' ||
    trace.configPath !== null ||
    trace.configDiscovery.directoryReadCount < 1
  ) {
    throw new Error(`Unexpected missing config trace: ${JSON.stringify(trace)}`)
  }
}
