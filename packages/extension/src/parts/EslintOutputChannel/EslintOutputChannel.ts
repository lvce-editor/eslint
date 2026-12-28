import { createOutputChannel, type OutputChannel } from '@lvce-editor/api'

export const state: {
  outputChannel: Pick<OutputChannel, 'appendLine'> | undefined
} = {
  outputChannel: undefined,
}

// The Output panel only lists channels that the extension has created through
// the API, so this must run during activation, not only when logging.
export const register = (): void => {
  state.outputChannel ??= createOutputChannel('eslint')
}

export const log = async (message: string): Promise<void> => {
  register()
  await state.outputChannel?.appendLine(message)
}
