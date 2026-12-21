import { WebWorkerRpcClient } from '@lvce-editor/rpc'
import * as CommandMap from './parts/CommandMap/CommandMap.ts'

export { commandMap } from './parts/CommandMap/CommandMap.ts'

const main = async (): Promise<void> => {
  if (!globalThis.rpc) {
    // eslint-disable-next-line unicorn/no-global-object-property-assignment -- The worker entry point must register its RPC before responding to requests.
    globalThis.rpc = await WebWorkerRpcClient.create({
      commandMap: CommandMap.commandMap,
    })
  }
}

main()
