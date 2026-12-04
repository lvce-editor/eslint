import { WebWorkerRpcClient } from '@lvce-editor/rpc'
import * as CommandMap from './parts/CommandMap/CommandMap.ts'

export { commandMap } from './parts/CommandMap/CommandMap.ts'

if (!globalThis.rpc) {
  // eslint-disable-next-line unicorn/no-global-object-property-assignment, unicorn/no-top-level-side-effects -- The worker entry point must register its RPC before responding to requests.
  globalThis.rpc = await WebWorkerRpcClient.create({
    commandMap: CommandMap.commandMap,
  })
}
