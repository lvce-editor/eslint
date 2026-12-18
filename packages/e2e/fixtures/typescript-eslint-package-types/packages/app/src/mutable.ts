import type { TestApi } from '@fixture/test-api'

interface MutableOptions {
  api: TestApi
}

export const run = async (options: MutableOptions): Promise<void> => {
  await options.api.Workspace.close()
}
