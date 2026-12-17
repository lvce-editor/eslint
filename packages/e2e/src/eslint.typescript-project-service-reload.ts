import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.typescript-project-service-reload'

interface Diagnostic {
  readonly message: string
  readonly source: string
}

// A file outside every tsconfig makes typescript-eslint reload its project
// service, which schedules work through the TypeScript server host timers.
export const test: Test = async ({ Command, FileSystem, Main }) => {
  const workspaceUri = `file://${new URL('../fixtures/typescript-eslint-project-service', import.meta.url).pathname.replace(/^\/remote/, '')}`
  // eslint-disable-next-line e2e/prefer-typed-api -- pinned @lvce-editor/test-with-playwright does not type this fixture call
  await Command.execute('Workspace.setUri', workspaceUri)
  const lint = async (uri: string): Promise<readonly Diagnostic[]> => {
    await Main.openUri(uri)
    const text = await FileSystem.readFile(uri)
    return (await Command.executeExtensionCommand('eslint.lint', {
      text,
      uri,
    })) as readonly Diagnostic[]
  }

  const included = await lint(`${workspaceUri}/src/included.ts`)
  const includedSources = included.map(({ source }) => source)
  if (JSON.stringify(includedSources) !== JSON.stringify(['@typescript-eslint/no-explicit-any'])) {
    throw new Error(`Unexpected diagnostics for src/included.ts: ${JSON.stringify(included)}`)
  }

  const outside = await lint(`${workspaceUri}/test.ts`)
  const [diagnostic] = outside
  if (
    outside.length !== 1 ||
    diagnostic.source !== 'eslint' ||
    !diagnostic.message.startsWith('Parsing error: ') ||
    !diagnostic.message.endsWith(
      '/test.ts was not found by the project service. Consider either including it in the tsconfig.json or including it in allowDefaultProject.',
    )
  ) {
    throw new Error(`Unexpected diagnostics for test.ts: ${JSON.stringify(outside)}`)
  }
}
