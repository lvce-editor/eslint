import type { Disposable } from '@lvce-editor/api'
import { activate as activateExtensionApi, registerCodeActionsProvider, registerCommand, registerDiagnosticProvider } from '@lvce-editor/api'
import * as ClearCache from '../ClearCache/ClearCache.ts'
import * as EslintEvaluationWorker from '../EslintEvaluationWorker/EslintEvaluationWorker.ts'
import * as EslintOutputChannel from '../EslintOutputChannel/EslintOutputChannel.ts'
import * as GetCodeActionProviders from '../GetCodeActionProviders/GetCodeActionProviders.ts'
import * as GetDiagnosticProviders from '../GetDiagnosticProviders/GetDiagnosticProviders.ts'
import * as HandleFileChanges from '../HandleFileChanges/HandleFileChanges.ts'
import * as LintDocument from '../LintDocument/LintDocument.ts'
import * as RemoveLegacyCaches from '../RemoveLegacyCaches/RemoveLegacyCaches.ts'
import * as ShowPerformanceTrace from '../ShowPerformanceTrace/ShowPerformanceTrace.ts'

const state = {
  fileChangeHandler: undefined as Disposable | undefined,
  isActivated: false,
}

const registerProviders = (): void => {
  // API message ports snapshot the registry, so register before further awaits.
  EslintOutputChannel.register()
  state.fileChangeHandler = HandleFileChanges.register()
  registerCommand({
    execute: ClearCache.clearCache,
    id: 'eslint.clearCache',
  })
  registerCommand({
    execute: LintDocument.lintDocument,
    id: 'eslint.lint',
  })
  registerCommand({
    execute: ShowPerformanceTrace.showPerformanceTrace,
    id: 'eslint.showPerformanceTrace',
  })
  for (const provider of GetCodeActionProviders.getCodeActionProviders()) {
    registerCodeActionsProvider(provider)
  }
  for (const provider of GetDiagnosticProviders.getDiagnosticProviders()) {
    registerDiagnosticProvider(provider)
  }
}

export const activateWithDependencies = async (
  initializeApi: () => Promise<void>,
  register: () => void,
  cleanup: () => Promise<void>,
): Promise<void> => {
  await initializeApi()
  register()
  await cleanup()
}

export const activate = async (): Promise<void> => {
  if (state.isActivated) {
    return
  }
  state.isActivated = true
  await activateWithDependencies(activateExtensionApi, registerProviders, RemoveLegacyCaches.removeLegacyCaches)
}

export const deactivate = async (): Promise<void> => {
  state.isActivated = false
  state.fileChangeHandler?.dispose()
  state.fileChangeHandler = undefined
  await EslintEvaluationWorker.dispose()
}
