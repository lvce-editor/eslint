import type { Test } from '@fixture/test-api'

export const test: Test = async ({ Workspace }) => {
  await Workspace.close()
}
