import type assert from 'node:assert'
import type * as NodeFs from 'node:fs'
import { expect, test } from '@jest/globals'
import type { ModuleGraph } from '../src/parts/ModuleGraph/ModuleGraph.ts'
import * as LoadModuleGraph from '../src/parts/LoadModuleGraph/LoadModuleGraph.ts'

/* cspell:disable */

const graph = (modules: Record<string, string>, resolutions: Record<string, string> = {}): ModuleGraph => ({
  entry: '/workspace/eslint.config.js',
  id: 'test-graph',
  modules,
  resolutions,
})

const importStarHelper = `const importStar = mod => {
  if (mod && mod.__esModule) return mod
  const result = {}
  if (mod != null) {
    for (const key of Object.getOwnPropertyNames(mod)) {
      if (key !== 'default') Object.defineProperty(result, key, { enumerable: true, get: () => mod[key] })
    }
  }
  Object.defineProperty(result, 'default', { enumerable: true, value: mod })
  return result
}`

const cachedImportStar = (specifier: string): string =>
  `__importStarWrapperCache(importStar, 'typescript-import-star-test', require(${JSON.stringify(specifier)}))`

test('loads a commonjs config', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = [{ rules: {} }]`,
    }),
  )
  expect(value).toStrictEqual([{ rules: {} }])
})

test('removes dependency source map directives while preserving line numbers', () => {
  expect(
    LoadModuleGraph.removeSourceMappingURL('module.exports = true\n//# sourceMappingURL=html:///workspace/node_modules/eslint/index.js.map\n'),
  ).toBe('module.exports = true\n\n')
})

test('reuses namespace wrappers with live exports and default imports', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/eslint.config.js': `const source = require('./source.js'); const first = require('./first.js'); const second = require('./second.js'); source.setValue(2); module.exports = { same: first === second, live: first.value, defaultIsSource: first.default === source, descriptor: Object.getOwnPropertyDescriptor(first, 'value') }`,
        '/workspace/first.js': `${importStarHelper}; module.exports = ${cachedImportStar('./source.js')}`,
        '/workspace/second.js': `${importStarHelper}; module.exports = ${cachedImportStar('./source.js')}`,
        '/workspace/source.js': `let value = 1; Object.defineProperty(exports, 'value', { configurable: true, enumerable: true, get: () => value }); exports.setValue = next => value = next`,
      },
      {
        '/workspace/eslint.config.js\0./first.js': '/workspace/first.js',
        '/workspace/eslint.config.js\0./second.js': '/workspace/second.js',
        '/workspace/eslint.config.js\0./source.js': '/workspace/source.js',
        '/workspace/first.js\0./source.js': '/workspace/source.js',
        '/workspace/second.js\0./source.js': '/workspace/source.js',
      },
    ),
  )

  expect(value).toStrictEqual({
    defaultIsSource: true,
    descriptor: expect.objectContaining({
      configurable: false,
      enumerable: true,
      get: expect.any(Function),
      set: undefined,
    }),
    live: 2,
    same: true,
  })
})

test('rechecks wrapper shape after circular export initialization', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/a.js': `${importStarHelper}; exports.ready = true; exports.fromCycle = require('./b.js'); exports.later = true`,
        '/workspace/b.js': `${importStarHelper}; module.exports = ${cachedImportStar('./a.js')}`,
        '/workspace/eslint.config.js': `${importStarHelper}; const a = require('./a.js'); const afterInitialization = ${cachedImportStar('./a.js')}; module.exports = { before: a.fromCycle.later, after: afterInitialization.later, reusedAfterInitialization: afterInitialization === a.fromCycle }`,
      },
      {
        '/workspace/a.js\0./b.js': '/workspace/b.js',
        '/workspace/b.js\0./a.js': '/workspace/a.js',
        '/workspace/eslint.config.js\0./a.js': '/workspace/a.js',
      },
    ),
  )

  expect(value).toStrictEqual({
    after: true,
    before: undefined,
    reusedAfterInitialization: false,
  })
})

test('does not reuse a wrapper after module.exports replacement', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/eslint.config.js': `const source = require('./source.js'); module.exports = { previousDefault: source.previous.default.before, currentDefault: source.current.default.after, different: source.previous !== source.current }`,
        '/workspace/source.js': `${importStarHelper}; exports.before = true; const previous = ${cachedImportStar('./source.js')}; module.exports = { after: true, previous }; module.exports.current = ${cachedImportStar('./source.js')}`,
      },
      {
        '/workspace/eslint.config.js\0./source.js': '/workspace/source.js',
        '/workspace/source.js\0./source.js': '/workspace/source.js',
      },
    ),
  )

  expect(value).toStrictEqual({
    currentDefault: true,
    different: true,
    previousDefault: true,
  })
})

test('keeps namespace wrapper caches isolated between module runtimes', () => {
  const source = `${importStarHelper}; module.exports = ${cachedImportStar('./source.js')}`
  const sourceModule = `exports.value = 1`
  const runtime = LoadModuleGraph.createModuleRuntime()
  const first = runtime.evaluate(
    graph(
      {
        '/workspace/eslint.config.js': source,
        '/workspace/source.js': sourceModule,
      },
      { '/workspace/eslint.config.js\0./source.js': '/workspace/source.js' },
    ),
  ).exports
  const second = LoadModuleGraph.createModuleRuntime().evaluate(
    graph(
      {
        '/workspace/eslint.config.js': source,
        '/workspace/source.js': sourceModule,
      },
      { '/workspace/eslint.config.js\0./source.js': '/workspace/source.js' },
    ),
  ).exports

  expect(first).not.toBe(second)
  expect(first).toMatchObject({ value: 1 })
  expect(second).toMatchObject({ value: 1 })
})

test('reuses TypeScript exports across recognized helpers', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/eslint.config.js': `const first = require('./node_modules/@typescript-eslint/first.js'); const second = require('./node_modules/@typescript-eslint/second.js'); module.exports = { same: first === second, version: first.version, default: first.default.version }`,
        '/workspace/node_modules/@typescript-eslint/first.js': `${importStarHelper}; module.exports = ${cachedImportStar('typescript')}`,
        '/workspace/node_modules/@typescript-eslint/second.js': `${importStarHelper}; module.exports = ${cachedImportStar('typescript')}`,
        '/workspace/node_modules/typescript/lib/typescript.js': 'exports.version = "test"',
      },
      {
        '/workspace/eslint.config.js\0./node_modules/@typescript-eslint/first.js': '/workspace/node_modules/@typescript-eslint/first.js',
        '/workspace/eslint.config.js\0./node_modules/@typescript-eslint/second.js': '/workspace/node_modules/@typescript-eslint/second.js',
        '/workspace/node_modules/@typescript-eslint/first.js\0typescript': '/workspace/node_modules/typescript/lib/typescript.js',
        '/workspace/node_modules/@typescript-eslint/second.js\0typescript': '/workspace/node_modules/typescript/lib/typescript.js',
      },
    ),
  )

  expect(value).toStrictEqual({ default: 'test', same: true, version: 'test' })
})

test('runs deferred cspell-compatible work without worker threads', async () => {
  const loaded = LoadModuleGraph.createModuleRuntime().evaluate(
    graph(
      {
        '/workspace/checker.js': `exports.check = async value => ({ errors: [], issues: [value] })`,
        '/workspace/eslint.config.js': `const { createSyncFn } = require('synckit'); module.exports = createSyncFn(require.resolve('./worker.js'))`,
        '/workspace/worker.js': `const { runAsWorker } = require('synckit'); runAsWorker(async value => require('./checker.js').check(value))`,
      },
      {
        '/workspace/eslint.config.js\0./worker.js': '/workspace/worker.js',
        '/workspace/eslint.config.js\0synckit': 'compat:cspell-deferred-sync',
        '/workspace/worker.js\0./checker.js': '/workspace/checker.js',
        '/workspace/worker.js\0synckit': 'compat:cspell-deferred-sync',
      },
    ),
  )

  const lint = loaded.exports as (text: string) => unknown
  expect(lint('mistkae')).toStrictEqual({ errors: [], issues: [] })
  expect(loaded.compatibilityRuntime.hasPending()).toBe(true)
  await loaded.compatibilityRuntime.flush()
  expect(lint('mistkae')).toStrictEqual({
    errors: [],
    issues: ['mistkae'],
  })
  expect(loaded.compatibilityRuntime.hasPending()).toBe(false)
})

test('reads and decompresses binary virtual files', () => {
  const value = LoadModuleGraph.loadModuleGraph({
    ...graph({
      '/workspace/eslint.config.js': `const fs = require('node:fs'); const zlib = require('node:zlib'); module.exports = zlib.gunzipSync(fs.readFileSync('/workspace/words.txt.gz')).toString('utf8')`,
    }),
    files: {
      '/workspace/words.txt.gz': {
        content: 'H4sIAAAAAAAAA8tIzcnJBwCGphA2BQAAAA==',
        encoding: 'base64',
      },
    },
  })
  expect(value).toBe('hello')
})

test('resolves preloaded file urls with cache-busting fragments', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/config.js': `module.exports = 'loaded'`,
      '/workspace/eslint.config.js': `module.exports = require('file:///workspace/config.js#loader=1')`,
    }),
  )
  expect(value).toBe('loaded')
})

test('unwraps a babel esm default export', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `Object.defineProperty(exports, '__esModule', { value: true }); exports.default = [{ rules: {} }]`,
    }),
  )
  expect(value).toStrictEqual([{ rules: {} }])
})

test('loads a relative dependency', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/eslint.config.js': `module.exports = require('./rules.js')`,
        '/workspace/rules.js': `module.exports = [{ rules: { semi: 'error' } }]`,
      },
      {
        '/workspace/eslint.config.js\0./rules.js': '/workspace/rules.js',
      },
    ),
  )
  expect(value).toMatchObject([{ rules: { semi: 'error' } }])
})

test('loads a json dependency', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/config.json': `[{"rules":{"eqeqeq":"warn"}}]`,
        '/workspace/eslint.config.js': `module.exports = require('./config.json')`,
      },
      {
        '/workspace/eslint.config.js\0./config.json': '/workspace/config.json',
      },
    ),
  )
  expect(value).toMatchObject([{ rules: { eqeqeq: 'warn' } }])
})

test('supports circular commonjs modules', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/a.js': `exports.name = 'a'; require('./b.js')`,
        '/workspace/b.js': `require('./a.js')`,
        '/workspace/eslint.config.js': `const a = require('./a.js'); module.exports = [{ name: a.name }]`,
      },
      {
        '/workspace/a.js\0./b.js': '/workspace/b.js',
        '/workspace/b.js\0./a.js': '/workspace/a.js',
        '/workspace/eslint.config.js\0./a.js': '/workspace/a.js',
      },
    ),
  )
  expect(value).toStrictEqual([{ name: 'a' }])
})

test('provides the path shim', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const path = require('node:path'); module.exports = path.basename('/a/file.js', '.js')`,
    }),
  )
  expect(value).toBe('file')
})

test('preserves trailing separators for directory joins', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const path = require('node:path'); const joined = path.join('/workspace/.eslint-plugin-local', '../'); module.exports = [joined, path.normalize(joined)]`,
    }),
  )
  expect(value).toStrictEqual(['/workspace/', '/workspace/'])
})

test('preserves relative paths for relative joins and normalization', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const path = require('node:path'); const root = path.normalize(path.join('/workspace/.eslint-plugin-local', '../')); const relative = path.normalize('/workspace/src/main.ts').substring(root.length); module.exports = [relative, path.posix.join(path.posix.dirname(relative), './vs/base/common/jsonc.js'), path.join('src', '../build'), path.normalize('src/../main.ts')]`,
    }),
  )
  expect(value).toStrictEqual(['src/main.ts', 'src/vs/base/common/jsonc.js', 'build', 'main.ts'])
})

test('provides path posix and win32 entry points', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = [require('node:path/posix').basename('/a/b'), require('node:path/win32').basename('/a/b')]`,
    }),
  )
  expect(value).toStrictEqual(['b', 'b'])
})

test('resolves paths with node semantics', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const path = require('path'); module.exports = [path.resolve('/workspace', '/'), path.resolve('/workspace', 'src'), path.resolve('src')]`,
    }),
  )
  expect(value).toStrictEqual(['/', '/workspace/src', '/workspace/src'])
})

test('provides the performance hooks shim', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = typeof require('node:perf_hooks').performance.now()`,
    }),
  )
  expect(value).toBe('number')
})

test('provides a single-cpu os shim', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const os = require('os'); module.exports = [os.cpus().length, os.availableParallelism(), os.release()]`,
    }),
  )
  expect(value).toStrictEqual([1, 1, ''])
})

test('provides a safe process shim to config dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const processModule = require('node:process'); module.exports = [processModule.version, processModule.versions.node, processModule.argv.length, processModule.features.typescript, typeof processModule.hrtime.bigint(), processModule.platform, processModule.stdout.isTTY, processModule.stderr.fd]`,
    }),
  )
  expect(value).toStrictEqual(['v0.0.0', '0.0.0', 0, false, 'bigint', 'linux', false, 2])
})

test('provides process as a commonjs module global', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = process.cwd()`,
    }),
  )
  expect(value).toBe('/workspace')
})

test('allows a dependency to declare a process binding', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/dependency.js': `const process = require('./process.js'); module.exports = process.name`,
        '/workspace/eslint.config.js': `module.exports = require('./dependency.js')`,
        '/workspace/process.js': `exports.name = 'local process module'`,
      },
      {
        '/workspace/dependency.js\0./process.js': '/workspace/process.js',
        '/workspace/eslint.config.js\0./dependency.js': '/workspace/dependency.js',
      },
    ),
  )
  expect(value).toBe('local process module')
})

test('provides a non-interactive tty shim', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = require('tty').isatty(2)`,
    }),
  )
  expect(value).toBe(false)
})

test('provides a readable stream shim for synchronous dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const { Readable } = require('stream'); const stream = new Readable(); const values = []; stream.on('data', value => values.push(value)); stream.push('value'); stream.push(null); module.exports = values`,
    }),
  )
  expect(value).toStrictEqual(['value'])
})

test('provides the node global alias to config dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = [global.Array === Array, global.console === console, global.globalThis === globalThis]`,
    }),
  )
  expect(value).toStrictEqual([true, true, true])
})

test('provides a SharedArrayBuffer fallback to config dependencies', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'SharedArrayBuffer')!
  Object.defineProperty(globalThis, 'SharedArrayBuffer', {
    ...descriptor,
    value: undefined,
  })
  try {
    const value = LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `const buffer = new SharedArrayBuffer(4); module.exports = [buffer.byteLength, buffer instanceof SharedArrayBuffer]`,
      }),
    )
    expect(value).toStrictEqual([4, true])
  } finally {
    Object.defineProperty(globalThis, 'SharedArrayBuffer', descriptor)
  }
})

test('provides node immediate timer shims to config dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const handle = setImmediate(() => {}); clearImmediate(handle); module.exports = [typeof setImmediate, typeof clearImmediate]`,
    }),
  )
  expect(value).toStrictEqual(['function', 'function'])
})

test('provides receiver-independent timers to config dependencies', async () => {
  // Browsers throw "Illegal invocation" when a native timer is called with a
  // receiver other than the global object, for example after TypeScript's
  // project service copies setTimeout onto its server host.
  const names = ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'] as const
  const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, descriptor] of originals) {
    const original = descriptor?.value as (...args: unknown[]) => unknown
    Object.defineProperty(globalThis, name, {
      configurable: true,
      value: function (this: unknown, ...args: unknown[]): unknown {
        if (this !== undefined && this !== globalThis) {
          throw new TypeError('Illegal invocation')
        }
        return original.apply(globalThis, args)
      },
      writable: true,
    })
  }
  try {
    const value = LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `const host = { setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask }
module.exports = new Promise((resolve) => {
  const calls = []
  host.clearTimeout(host.setTimeout(() => calls.push('cancelled'), 0))
  const interval = host.setInterval(() => {
    host.clearInterval(interval)
    calls.push('interval')
  }, 0)
  host.queueMicrotask(() => calls.push('microtask'))
  host.setTimeout((value) => {
    calls.push(value)
    resolve(calls)
  }, 5, 'timeout')
})`,
      }),
    )
    await expect(value).resolves.toStrictEqual(['microtask', 'interval', 'timeout'])
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    }
  }
})

test('provides deep strict equality to config dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const { isDeepStrictEqual } = require('node:util'); module.exports = [isDeepStrictEqual(['.ts'], ['.ts']), isDeepStrictEqual({ nested: [1] }, { nested: [2] })]`,
    }),
  )
  expect(value).toStrictEqual([true, false])
})

test('provides util.deprecate to config dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const util = require('util'); const add = util.deprecate((a, b) => a + b, 'add is deprecated', 'DEP0001'); module.exports = add(1, 2)`,
    }),
  )
  expect(value).toBe(3)
})

test('provides node module builtin metadata', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const moduleApi = require('node:module'); module.exports = [moduleApi.isBuiltin('fs'), moduleApi.isBuiltin('http'), moduleApi.builtinModules.includes('worker_threads')]`,
    }),
  )
  expect(value).toStrictEqual([true, false, true])
})

test('provides commonjs extension metadata', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = Object.keys(require.extensions)`,
    }),
  )
  expect(value).toStrictEqual(['.js', '.json'])
})

test('provides a chainable crypto hash shim', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = require('node:crypto').createHash('md5').update('config').digest('hex')`,
    }),
  )
  expect(typeof value).toBe('string')
  expect(value).not.toHaveLength(0)
})

test('validates vm source without evaluating it', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const vm = require('vm'); globalThis.__eslintVmExecuted = false; vm.runInNewContext('globalThis.__eslintVmExecuted = true'); let rejected = false; try { vm.runInNewContext('const =') } catch { rejected = true }; module.exports = [globalThis.__eslintVmExecuted, rejected]`,
    }),
  )
  expect(value).toStrictEqual([false, true])
})

test('prevents child process execution', () => {
  expect(() =>
    LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `module.exports = require('node:child_process').execFileSync('git')`,
      }),
    ),
  ).toThrow('Child processes are not available in the ESLint config sandbox')
})

test('supports commonjs EventEmitter subclasses', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const EventEmitter = require('events'); class Plugin extends EventEmitter {}; const plugin = new Plugin(); let called = false; plugin.on('load', () => { called = true }); plugin.emit('load'); module.exports = called`,
    }),
  )
  expect(value).toBe(true)
})

test('supports packages that initialize a worker during module load', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const { MessageChannel, Worker } = require('node:worker_threads'); const { port2 } = new MessageChannel(); const worker = new Worker('worker.js', { transferList: [port2] }); worker.unref(); module.exports = [{ worker }]`,
    }),
  )
  const [{ worker }] = value as readonly {
    readonly worker: Pick<Worker, 'postMessage'>
  }[]
  expect(worker).toBeDefined()
  expect(() => worker.postMessage({})).toThrow('Worker threads are not available in the ESLint config sandbox')
})

test('limits fs reads to preloaded virtual files', () => {
  const value = LoadModuleGraph.loadModuleGraph({
    ...graph({
      '/workspace/eslint.config.js': `const fs = require('node:fs'); module.exports = fs.readFileSync('/workspace/data.json', 'utf8')`,
    }),
    files: { '/workspace/data.json': 'safe' },
  })
  expect(value).toBe('safe')
})

test('reads preloaded virtual files through file URL objects', () => {
  const value = LoadModuleGraph.loadModuleGraph({
    ...graph({
      '/workspace/eslint.config.js': `const fs = require('node:fs'); const url = new URL('file:///workspace/data%20file.json'); module.exports = [fs.readFileSync(url, 'utf8'), fs.readFileSync(url, { encoding: 'utf8' }), fs.existsSync(url), fs.statSync(url).isFile()]`,
    }),
    files: { '/workspace/data file.json': 'safe' },
  })
  expect(value).toStrictEqual(['safe', 'safe', true, true])
})

test('evaluates plugin modules that read preloaded files through relative URL objects', () => {
  // Module-level readFileSync(new URL(name, import.meta.url)) in a plugin, after import.meta.url is substituted.
  const value = LoadModuleGraph.loadModuleGraph({
    ...graph(
      {
        '/workspace/eslint.config.js': `module.exports = require('plugin')`,
        '/workspace/node_modules/plugin/dist/index.js': `const fs = require('node:fs'); const data = JSON.parse(fs.readFileSync(new URL('test-api-methods.json', 'file:///workspace/node_modules/plugin/dist/index.js'), 'utf8')); module.exports = data`,
      },
      { '/workspace/eslint.config.js\0plugin': '/workspace/node_modules/plugin/dist/index.js' },
    ),
    files: { '/workspace/node_modules/plugin/dist/test-api-methods.json': '["a"]' },
  })
  expect(value).toStrictEqual(['a'])
})

test('exposes non-module workspace files with node buffer decoding', () => {
  const value = LoadModuleGraph.loadModuleGraph({
    ...graph({
      '/workspace/eslint.config.js': `module.exports = require('fs').readFileSync('/workspace/source.ts').toString('utf8')`,
    }),
    files: {
      '/workspace/source.ts': 'export const value = 1',
    },
  })
  expect(value).toBe('export const value = 1')
})

test('provides virtual fs stat and realpath helpers', () => {
  const value = LoadModuleGraph.loadModuleGraph({
    ...graph({
      '/workspace/eslint.config.js': `const fs = require('fs'); module.exports = [fs.statSync('/workspace/data.json').isFile(), fs.statSync('/workspace').isDirectory(), fs.realpathSync.native('/workspace/../workspace')]`,
    }),
    files: { '/workspace/data.json': 'safe' },
  })
  expect(value).toStrictEqual([true, true, '/workspace'])
})

test('rejects fs reads outside the virtual graph', () => {
  expect(() =>
    LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `require('node:fs').readFileSync('/etc/passwd', 'utf8')`,
      }),
    ),
  ).toThrow('Virtual file is not available: /etc/passwd')
})

test('rejects modules absent from the graph', () => {
  expect(() =>
    LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `module.exports = require('http')`,
      }),
    ),
  ).toThrow("Module 'http' was not preloaded")
})

test('provides IP address helpers', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const net = require('node:net'); module.exports = [net.isIP('127.0.0.1'), net.isIP('::1'), net.isIP('example.com')]`,
    }),
  )
  expect(value).toStrictEqual([4, 6, 0])
})

test('lets config modules catch missing optional dependencies', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `let loaded = true; try { require('optional-plugin') } catch { loaded = false }; module.exports = loaded`,
    }),
  )
  expect(value).toBe(false)
})

test('supports require.resolve for preloaded modules', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/eslint.config.js': `module.exports = require.resolve('./worker.js')`,
        '/workspace/worker.js': `module.exports = true`,
      },
      {
        '/workspace/eslint.config.js\0./worker.js': '/workspace/worker.js',
      },
    ),
  )
  expect(value).toBe('/workspace/worker.js')
})

test('supports virtual directory discovery and absolute dynamic requires', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const fs = require('fs'); const path = require('path'); const rules = fs.readdirSync('/workspace/rules').map(file => require(path.join('/workspace/rules', file))); module.exports = rules`,
      '/workspace/rules/first.js': `module.exports = 'first'`,
      '/workspace/rules/second.js': `module.exports = 'second'`,
    }),
  )
  expect(value).toStrictEqual(['first', 'second'])
})

test('resolves absolute dynamic requires without an extension', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = require('/workspace/rules/first')`,
      '/workspace/rules/first.js': `module.exports = 'first'`,
    }),
  )
  expect(value).toBe('first')
})

test('resolves relative dynamic requires without an extension', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `module.exports = require('./rules/first')`,
      '/workspace/rules/first.js': `module.exports = 'first'`,
    }),
  )
  expect(value).toBe('first')
})

test('reuses a known bare package resolution for a dynamic require', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph(
      {
        '/workspace/config.js': `module.exports = require('example')`,
        '/workspace/dynamic.js': `module.exports = require('example')`,
        '/workspace/eslint.config.js': `require('./config.js'); module.exports = require('./dynamic.js')`,
        '/workspace/node_modules/example/index.js': `module.exports = 'example'`,
      },
      {
        '/workspace/config.js\0example': '/workspace/node_modules/example/index.js',
        '/workspace/eslint.config.js\0./config.js': '/workspace/config.js',
        '/workspace/eslint.config.js\0./dynamic.js': '/workspace/dynamic.js',
      },
    ),
  )
  expect(value).toBe('example')
})

test('reuses shared module identity across graphs in one runtime', () => {
  const runtime = LoadModuleGraph.createModuleRuntime()
  const sharedPath = '/workspace/node_modules/shared/index.js'
  const sharedSource = `module.exports = { marker: true }`
  const first = runtime.evaluate({
    entry: '/workspace/first.js',
    id: 'first',
    modules: {
      '/workspace/first.js': `module.exports = require('shared')`,
      [sharedPath]: sharedSource,
    },
    resolutions: { '/workspace/first.js\0shared': sharedPath },
  })
  const second = runtime.evaluate({
    entry: '/workspace/second.js',
    id: 'second',
    modules: {
      '/workspace/second.js': `module.exports = require('shared')`,
      [sharedPath]: sharedSource,
    },
    resolutions: { '/workspace/second.js\0shared': sharedPath },
  })

  expect(second.exports).toBe(first.exports)
})

test('discovers lazy modules through virtual directory listings', () => {
  const runtime = LoadModuleGraph.createModuleRuntime()
  const result = runtime.evaluate({
    entry: '/workspace/eslint.config.js',
    id: 'lazy-modules',
    lazyModules: {
      '/workspace/rules/first.js': `module.exports = 'first'`,
      '/workspace/rules/second.json': `"second"`,
    },
    modules: {
      '/workspace/eslint.config.js': `const fs = require('fs'); const path = require('path'); module.exports = fs.readdirSync('/workspace/rules').sort().map(file => require(path.join('/workspace/rules', file)))`,
    },
    resolutions: {},
  })

  expect(result.exports).toStrictEqual(['first', 'second'])
})

test('does not expose executable sources through readFileSync', () => {
  expect(() =>
    LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `module.exports = require('fs').readFileSync('/workspace/rule.js', 'utf8')`,
        '/workspace/rule.js': `module.exports = true`,
      }),
    ),
  ).toThrow('Virtual file is not available: /workspace/rule.js')
})

test('rejects conflicting module sources in a shared runtime', () => {
  const runtime = LoadModuleGraph.createModuleRuntime()
  runtime.evaluate(
    graph({
      '/workspace/eslint.config.js': `module.exports = 'first'`,
    }),
  )

  expect(() =>
    runtime.evaluate(
      graph({
        '/workspace/eslint.config.js': `module.exports = 'second'`,
      }),
    ),
  ).toThrow(LoadModuleGraph.ModuleRuntimeConflictError)
})

test('rejects conflicting resolutions in a shared runtime', () => {
  const runtime = LoadModuleGraph.createModuleRuntime()
  runtime.evaluate(
    graph(
      {
        '/workspace/eslint.config.js': `module.exports = require('value')`,
        '/workspace/one.js': `module.exports = 1`,
      },
      { '/workspace/eslint.config.js\0value': '/workspace/one.js' },
    ),
  )

  expect(() =>
    runtime.evaluate({
      ...graph({
        '/workspace/other.js': `module.exports = 2`,
      }),
      resolutions: {
        '/workspace/eslint.config.js\0value': '/workspace/other.js',
      },
    }),
  ).toThrow(LoadModuleGraph.ModuleRuntimeConflictError)
})

test('retains failed module sources for a later retry', () => {
  const runtime = LoadModuleGraph.createModuleRuntime()
  const retryGraph = graph({
    '/workspace/eslint.config.js': `if (!global.__eslintRuntimeRetried) { global.__eslintRuntimeRetried = true; throw new Error('temporary') } module.exports = 'recovered'`,
  })
  try {
    expect(() => runtime.evaluate(retryGraph)).toThrow('temporary')
    expect(runtime.evaluate(retryGraph).exports).toBe('recovered')
  } finally {
    delete (globalThis as Record<string, unknown>).__eslintRuntimeRetried
  }
})

test('supports deep strict assertions used by cspell to reuse document validators', () => {
  const value = LoadModuleGraph.loadModuleGraph(
    graph({
      '/workspace/eslint.config.js': `const assert = require('node:assert'); module.exports = assert.deepStrictEqual({ words: ['hello'], patterns: [/word/g] }, { patterns: [/word/g], words: ['hello'] })`,
    }),
  )
  expect(value).toBeUndefined()
})

test('rejects different spellchecker settings in deep strict assertions', () => {
  expect(() =>
    LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `const assert = require('node:assert/strict'); assert.deepStrictEqual({ words: ['hello'] }, { words: ['world'] }, 'settings changed')`,
      }),
    ),
  ).toThrow('settings changed')
})

test.each([
  ['source', '/word/g', '/other/g'],
  ['flags', '/word/g', '/word/i'],
  ['last index', 'Object.assign(/word/g, { lastIndex: 1 })', '/word/g'],
])('compares regular expression %s in spellchecker settings', (_name, actual, expected) => {
  expect(() =>
    LoadModuleGraph.loadModuleGraph(
      graph({
        '/workspace/eslint.config.js': `const assert = require('node:assert'); assert.deepStrictEqual({ patterns: [${actual}] }, { patterns: [${expected}] }, 'patterns changed')`,
      }),
    ),
  ).toThrow('patterns changed')
})

test('preserves remote module URLs through node url and path shims', () => {
  const entry = 'remote-ssh://user@host:2222/work%20space/eslint.config.js'
  const sibling = 'remote-ssh://user@host:2222/work%20space/value.json'
  const value = LoadModuleGraph.loadModuleGraph({
    entry,
    id: 'remote-url-graph',
    modules: {
      [entry]: `const { fileURLToPath, pathToFileURL } = require('node:url'); const path = require('node:path'); const file = fileURLToPath(${JSON.stringify(entry)}); module.exports = [file, pathToFileURL(file).href, require(path.join(path.dirname(file), 'value.json'))]`,
      [sibling]: '{"remote":true}',
    },
    resolutions: {},
  })
  expect(value).toStrictEqual([entry, entry, { remote: true }])
})

test('exposes remote files to native-path consumers without sharing hosts', () => {
  const runtime = LoadModuleGraph.createModuleRuntime()
  const source = `const fs = require('node:fs'); const path = require('node:path'); module.exports = [process.cwd(), path.resolve('tsconfig.json'), fs.existsSync('/workspace/tsconfig.json'), fs.readFileSync('/workspace/tsconfig.json', 'utf8'), fs.readdirSync('/workspace'), fs.statSync('/workspace/tsconfig.json').isFile()]`
  for (const host of ['first', 'second']) {
    const entry = `remote-ssh://${host}/workspace/eslint.config.js`
    const result = runtime.evaluate({
      entry,
      files: { [`remote-ssh://${host}/workspace/tsconfig.json`]: host },
      id: host,
      modules: { [entry]: source },
      resolutions: {},
    })
    expect(result.exports).toStrictEqual(['/workspace', '/workspace/tsconfig.json', true, host, ['tsconfig.json', 'eslint.config.js'], true])
  }
})

test('discovers deferred dictionaries synchronously and reads fresh contents asynchronously', async () => {
  const calls: unknown[] = []
  let content = 'first'
  const previousRpc = Object.getOwnPropertyDescriptor(globalThis, 'rpc')
  Object.defineProperty(globalThis, 'rpc', {
    configurable: true,
    value: {
      invoke: async (method: string, path: string) => {
        calls.push([method, path])
        return method === 'FileSystem.readFileAsBase64' ? btoa(content) : content
      },
    },
  })
  try {
    const runtime = LoadModuleGraph.createModuleRuntime()
    const loaded = runtime.evaluate({
      ...graph({
        '/workspace/eslint.config.js': `module.exports = require('fs')`,
      }),
      deferredFiles: {
        '/workspace/dicts/words.txt': 'utf8',
        '/workspace/dicts/words.txt.gz': 'base64',
      },
      files: { '/workspace/cspell.json': '{}' },
    })
    const fs = loaded.exports as typeof NodeFs
    expect(fs.existsSync('/workspace/dicts/words.txt')).toBe(true)
    expect(fs.statSync('/workspace/dicts/words.txt.gz').isFile()).toBe(true)
    expect(fs.readdirSync('/workspace/dicts', { withFileTypes: true }).map((entry) => [entry.name, entry.isFile()])).toStrictEqual([
      ['words.txt', true],
      ['words.txt.gz', true],
    ])
    expect(fs.readFileSync('/workspace/cspell.json', 'utf8')).toBe('{}')
    expect(calls).toStrictEqual([])
    await expect(fs.promises.readFile('/workspace/dicts/words.txt', 'utf8')).resolves.toBe('first')
    content = 'second'
    // No cached raw copy: subsequent readers see the current file, including
    // reads from another evaluated graph in the same project runtime.
    runtime.evaluate({
      ...graph({ '/workspace/other.js': 'module.exports = true' }),
      entry: '/workspace/other.js',
    })
    await expect(fs.promises.readFile('/workspace/dicts/words.txt', 'utf8')).resolves.toBe('second')
    const binary = await fs.promises.readFile('/workspace/dicts/words.txt.gz')
    expect(binary.toString()).toBe('second')
    await expect(fs.promises.readFile('/workspace/missing.txt')).rejects.toThrow('Virtual file is not available')
    expect(calls).toHaveLength(3)
  } finally {
    if (previousRpc) Object.defineProperty(globalThis, 'rpc', previousRpc)
    else delete (globalThis as typeof globalThis & { rpc?: unknown }).rpc
  }
})

const createAssert = () =>
  LoadModuleGraph.createModuleRuntime().evaluate(
    graph({
      '/workspace/eslint.config.js': `module.exports = require('node:assert')`,
    }),
  ).exports as typeof assert

test('keeps callable assert shims isolated between runtimes', () => {
  const first = createAssert()
  const firstDeepStrictEqual = first.deepStrictEqual
  const second = createAssert()

  expect(first).not.toBe(second)
  expect(first.deepStrictEqual).toBe(firstDeepStrictEqual)
  expect(() => first(true)).not.toThrow()
  expect(() => second(false)).toThrow('Assertion failed')
  expect(() => first.deepStrictEqual({ value: 1 }, { value: 1 })).not.toThrow()
  expect(() => second.deepStrictEqual({ value: 1 }, { value: 2 })).toThrow('Assertion failed')
})
