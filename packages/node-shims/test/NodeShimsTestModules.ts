import type { createNodeAssert } from '../src/parts/NodeAssert/NodeAssert.ts'
import type { createNodeCrypto } from '../src/parts/NodeCrypto/NodeCrypto.ts'
import type { createNodeEvents } from '../src/parts/NodeEvents/NodeEvents.ts'
import type { createNodeFs } from '../src/parts/NodeFs/NodeFs.ts'
import type { createNodeFsPromises } from '../src/parts/NodeFsPromises/NodeFsPromises.ts'
import type { createNodeModule } from '../src/parts/NodeModule/NodeModule.ts'
import type { createNodeOs } from '../src/parts/NodeOs/NodeOs.ts'
import type { createNodePath } from '../src/parts/NodePath/NodePath.ts'
import type { createNodeStream } from '../src/parts/NodeStream/NodeStream.ts'
import type { createNodeTty } from '../src/parts/NodeTty/NodeTty.ts'
import type { createNodeUrl } from '../src/parts/NodeUrl/NodeUrl.ts'
import type { createNodeUtil } from '../src/parts/NodeUtil/NodeUtil.ts'
import type { createNodeWorkerThreads } from '../src/parts/NodeWorkerThreads/NodeWorkerThreads.ts'

interface NodeModules {
  readonly 'node:assert': ReturnType<typeof createNodeAssert>
  readonly 'node:crypto': ReturnType<typeof createNodeCrypto>
  readonly 'node:events': ReturnType<typeof createNodeEvents>
  readonly 'node:fs': ReturnType<typeof createNodeFs>
  readonly 'node:fs/promises': ReturnType<typeof createNodeFsPromises>
  readonly 'node:module': ReturnType<typeof createNodeModule>
  readonly 'node:os': ReturnType<typeof createNodeOs>
  readonly 'node:path': ReturnType<typeof createNodePath>
  readonly 'node:stream': ReturnType<typeof createNodeStream>
  readonly 'node:tty': ReturnType<typeof createNodeTty>
  readonly 'node:url': ReturnType<typeof createNodeUrl>
  readonly 'node:util': ReturnType<typeof createNodeUtil>
  readonly 'node:worker_threads': ReturnType<typeof createNodeWorkerThreads>
}

export const getNodeModule = <Name extends keyof NodeModules>(
  name: Name,
): NodeModules[Name] => globalThis.modules?.[name] as NodeModules[Name]
