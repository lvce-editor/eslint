import { beforeEach, expect, jest, test } from '@jest/globals'
import * as EslintOutputChannel from '../src/parts/EslintOutputChannel/EslintOutputChannel.ts'

const appendLine = jest.fn(async (_message: string): Promise<void> => {})

beforeEach(() => {
  jest.clearAllMocks()
  EslintOutputChannel.state.outputChannel = undefined
})

test('log appends the message to the ESLint output channel', async () => {
  EslintOutputChannel.state.outputChannel = { appendLine }

  await EslintOutputChannel.log('lint finished')

  expect(appendLine).toHaveBeenCalledTimes(1)
  expect(appendLine).toHaveBeenCalledWith('lint finished')
})

test('register keeps an existing channel instead of creating another one', () => {
  EslintOutputChannel.state.outputChannel = { appendLine }

  EslintOutputChannel.register()

  expect(EslintOutputChannel.state.outputChannel).toStrictEqual({ appendLine })
})
