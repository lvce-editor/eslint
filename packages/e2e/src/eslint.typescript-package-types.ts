import type { Test } from '@lvce-editor/test-with-playwright'

export const name = 'eslint.typescript-package-types'

interface Diagnostic {
  readonly message: string
  readonly source: string
}

// The contextual `Test` type is declared in a package that re-exports another
// package. Without those declarations the destructured parameter falls back to
// a mutable `{ Workspace: any }` type and type-aware rules report false positives.
export const test: Test = async ({ Command, FileSystem, Main }) => {
  const workspaceUri = `file://${new URL('../fixtures/typescript-eslint-package-types', import.meta.url).pathname.replace(/^\/remote/, '')}`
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

  for (let iteration = 0; iteration < 2; iteration++) {
    const readonly = await lint(`${workspaceUri}/packages/app/src/test.ts`)
    if (readonly.length > 0) {
      throw new Error(`Unexpected diagnostics for packages/app/src/test.ts: ${JSON.stringify(readonly)}`)
    }
  }

  const mutable = await lint(`${workspaceUri}/packages/app/src/mutable.ts`)
  if (mutable.length !== 1 || mutable[0].source !== '@typescript-eslint/prefer-readonly-parameter-types') {
    throw new Error(`Unexpected diagnostics for packages/app/src/mutable.ts: ${JSON.stringify(mutable)}`)
  }
}
