import { beforeEach, expect, jest, test } from '@jest/globals'
import * as CommandMap from '../src/parts/CommandMap/CommandMap.ts'
import * as EslintOutputChannel from '../src/parts/EslintOutputChannel/EslintOutputChannel.ts'

const appendLine = jest.fn(async (_message: string): Promise<void> => {})

beforeEach(() => {
  jest.clearAllMocks()
  EslintOutputChannel.state.outputChannel = { appendLine }
})

test('OutputChannel.log writes to the ESLint output channel', async () => {
  const log = CommandMap.getFn('OutputChannel.log') as (message: string) => Promise<void>

  await log('hello')

  expect(appendLine).toHaveBeenCalledWith('hello')
})
