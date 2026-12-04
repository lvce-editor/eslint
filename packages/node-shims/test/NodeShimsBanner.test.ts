/* eslint-disable no-restricted-syntax, unicorn/no-global-object-property-assignment */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  jest,
  test,
} from '@jest/globals'
import { getNodeModule } from './NodeShimsTestModules.ts'

const originalModules = Object.getOwnPropertyDescriptor(globalThis, 'modules')
const originalRequire = globalThis.require
const deprecatedFunction = (): number => 42

beforeAll(async () => {
  globalThis.modules = { sentinel: 'preserved' }
  Reflect.deleteProperty(globalThis, 'require')
  await import('../src/NodeShimsBanner.ts')
})

afterAll(() => {
  if (originalModules === undefined) {
    Reflect.deleteProperty(globalThis, 'modules')
  } else {
    Object.defineProperty(globalThis, 'modules', originalModules)
  }
  if (originalRequire === undefined) {
    Reflect.deleteProperty(globalThis, 'require')
  } else {
    globalThis.require = originalRequire
  }
})

describe('banner path shim', () => {
  test.each([
    ['/workspace/file.test.js', undefined, 'file.test.js'],
    ['/workspace/file.test.js', '.js', 'file.test'],
    ['/workspace/file.test.js', '.ts', 'file.test.js'],
    ['/workspace/', undefined, ''],
  ])('basename(%s, %s)', (value, extension, expected) => {
    expect(getNodeModule('node:path').basename(value, extension)).toBe(expected)
  })

  test.each([
    ['/workspace/src/file.js', '/workspace/src'],
    ['file.js', '/'],
  ])('dirname(%s)', (value, expected) => {
    expect(getNodeModule('node:path').dirname(value)).toBe(expected)
  })

  test.each([
    ['/workspace/file.js', '.js'],
    ['/workspace.with-dot/file', ''],
  ])('extname(%s)', (value, expected) => {
    expect(getNodeModule('node:path').extname(value)).toBe(expected)
  })

  test.each([
    ['/workspace/file.js', true],
    ['workspace/file.js', false],
  ])('isAbsolute(%s)', (value, expected) => {
    expect(getNodeModule('node:path').isAbsolute(value)).toBe(expected)
  })

  test('join removes empty parts and duplicate separators', () => {
    expect(
      getNodeModule('node:path').join('/workspace/', '', '/src', 'a.js'),
    ).toBe('/workspace/src/a.js')
  })

  test.each([
    ['/workspace//src/./file.js', '/workspace/src/file.js'],
    ['/workspace/.', '/workspace'],
  ])('normalize(%s)', (value, expected) => {
    expect(getNodeModule('node:path').normalize(value)).toBe(expected)
  })

  test.each([
    ['/workspace', '/workspace', ''],
    ['/workspace/src', '/workspace/test/file.js', '../test/file.js'],
    ['/workspace', '/workspace/src/file.js', 'src/file.js'],
    ['/workspace/src/deep', '/other/file.js', '../../../other/file.js'],
  ])('relative(%s, %s)', (from, to, expected) => {
    expect(getNodeModule('node:path').relative(from, to)).toBe(expected)
  })

  test('resolve appends relative paths and resets at absolute paths', () => {
    expect(
      getNodeModule('node:path').resolve('ignored', '/workspace', 'src'),
    ).toBe('/workspace/src')
  })

  test('exposes path constants and self references', () => {
    const path = getNodeModule('node:path')
    expect(path.delimiter).toBe(':')
    expect(path.sep).toBe('/')
    expect(path.posix).toBe(path)
    expect(path.win32).toBe(path)
  })
})

describe('banner file system shims', () => {
  test('provides file descriptor constants', () => {
    expect(getNodeModule('node:fs').constants).toEqual({
      O_RDONLY: 0,
      O_RDWR: 2,
      O_WRONLY: 1,
    })
  })

  test('existsSync reports files as unavailable', () => {
    expect(getNodeModule('node:fs').existsSync()).toBe(false)
  })

  test.each([
    ['closeSync', 'fs.closeSync is not available in web worker'],
    ['openSync', 'fs.openSync is not available in web worker'],
    ['readdirSync', 'fs.readdirSync is not available in web worker'],
    ['readFileSync', 'fs.readFileSync is not available in web worker'],
    ['statSync', 'fs.statSync is not available in web worker'],
    ['writeFileSync', 'fs.writeFileSync is not available in web worker'],
  ])('%s throws a descriptive error', (method, message) => {
    expect(() => getNodeModule('node:fs')[method]()).toThrow(message)
  })

  test('read stream exposes no-op stream methods', () => {
    const stream = getNodeModule('node:fs').createReadStream()
    expect(stream.fd).toBeUndefined()
    expect(stream.close()).toBeUndefined()
    expect(stream.destroy()).toBeUndefined()
    expect(stream.emit()).toBeUndefined()
    expect(stream.on()).toBeUndefined()
    expect(stream.once()).toBeUndefined()
  })

  test('write stream exposes no-op stream methods', () => {
    const stream = getNodeModule('node:fs').createWriteStream()
    expect(stream.fd).toBeUndefined()
    expect(stream.close()).toBeUndefined()
    expect(stream.destroy()).toBeUndefined()
    expect(stream.emit()).toBeUndefined()
    expect(stream.end()).toBeUndefined()
    expect(stream.on()).toBeUndefined()
    expect(stream.once()).toBeUndefined()
    expect(stream.write()).toBeUndefined()
  })

  test.each([
    ['readdir', 'fs.promises.readdir is not available in web worker'],
    ['readFile', 'fs.promises.readFile is not available in web worker'],
    ['stat', 'fs.promises.stat is not available in web worker'],
    ['writeFile', 'fs.promises.writeFile is not available in web worker'],
  ])('%s rejects with a descriptive error', async (method, message) => {
    await expect(getNodeModule('node:fs/promises')[method]()).rejects.toThrow(
      message,
    )
  })
})

describe('banner util shim', () => {
  test('deprecate returns the original function', () => {
    expect(
      getNodeModule('node:util').deprecate(deprecatedFunction, 'old'),
    ).toBe(deprecatedFunction)
  })

  test('inspect formats values as indented JSON', () => {
    expect(getNodeModule('node:util').inspect({ answer: 42 })).toBe(
      '{\n  "answer": 42\n}',
    )
  })

  test('promisify resolves a synchronous result', async () => {
    const add = getNodeModule('node:util').promisify(
      (left: number, right: number) => left + right,
    )
    await expect(add(20, 22)).resolves.toBe(42)
  })

  test.each([
    ['isArray', [], true],
    ['isArray', {}, false],
    ['isAsyncFunction', async () => {}, true],
    ['isAsyncFunction', () => {}, false],
    ['isBigInt', 1n, true],
    ['isBigInt64Array', new BigInt64Array(1), true],
    ['isBigUint64Array', new BigUint64Array(1), true],
    ['isBoolean', false, true],
    ['isDate', new Date(0), true],
    ['isFunction', () => {}, true],
    ['isGeneratorFunction', function* generator() {}, true],
    ['isGeneratorFunction', undefined, false],
    ['isMap', new Map(), true],
    ['isNull', null, true],
    ['isNumber', 42, true],
    ['isObject', {}, true],
    ['isObject', null, false],
    ['isPromise', Promise.resolve(), true],
    ['isRegExp', /value/, true],
    ['isSet', new Set(), true],
    ['isString', 'value', true],
    ['isUndefined', undefined, true],
    ['isWeakMap', new WeakMap(), true],
    ['isWeakSet', new WeakSet(), true],
  ])('%s identifies its value', (method, value, expected) => {
    expect(getNodeModule('node:util').types[method](value)).toBe(expected)
  })
})

describe('banner assert and os shims', () => {
  test.each(['equal', 'strictEqual'])('%s accepts equal values', (method) => {
    expect(() => getNodeModule('node:assert')[method](1, 1)).not.toThrow()
  })

  test.each(['equal', 'strictEqual'])('%s rejects unequal values', (method) => {
    expect(() => getNodeModule('node:assert')[method](1, 2)).toThrow(
      'Expected 2, but got 1',
    )
  })

  test('assert methods honor custom messages', () => {
    expect(() => getNodeModule('node:assert').equal(1, 2, 'equal')).toThrow(
      'equal',
    )
    expect(() => getNodeModule('node:assert').ok(false, 'ok')).toThrow('ok')
  })

  test('ok accepts truthy values and reports falsy values', () => {
    expect(() => getNodeModule('node:assert').ok(true)).not.toThrow()
    expect(() => getNodeModule('node:assert').ok(false)).toThrow(
      'Assertion failed',
    )
  })

  test('os exposes stable browser values and a non-prefixed alias', () => {
    const os = getNodeModule('node:os')
    expect(os.arch()).toBe('x64')
    expect(os.EOL).toBe('\n')
    expect(os.homedir()).toBe('/')
    expect(os.platform()).toBe('browser')
    expect(os.tmpdir()).toBe('/tmp')
    expect(globalThis.modules?.os).toBe(os)
  })
})

describe('banner url and crypto shims', () => {
  test('converts string file URLs to paths', () => {
    expect(
      getNodeModule('node:url').fileURLToPath('file:///workspace/a.js'),
    ).toBe('/workspace/a.js')
  })

  test('converts URL objects to paths', () => {
    expect(
      getNodeModule('node:url').fileURLToPath(
        new URL('file:///workspace/a.js'),
      ),
    ).toBe('/workspace/a.js')
  })

  test('converts paths to file URLs and exposes an alias', () => {
    expect(
      getNodeModule('node:url').pathToFileURL('/workspace/a.js').href,
    ).toBe('file:///workspace/a.js')
    expect(globalThis.modules?.url).toBe(getNodeModule('node:url'))
  })

  test('creates deterministic string and non-string hashes', () => {
    const stringHash = getNodeModule('node:crypto').createHash('sha256')
    stringHash.update('value')
    const first = stringHash.digest('hex')
    expect(first).toMatch(/^[0-9a-f]+$/)

    const numberHash = getNodeModule('node:crypto').createHash('sha256')
    numberHash.update(42)
    expect(numberHash.digest('base64')).toMatch(/^[0-9a-f]+$/)
    expect(globalThis.modules?.crypto).toBe(getNodeModule('node:crypto'))
  })

  test('creates buffer-like random bytes', () => {
    const bytes = getNodeModule('node:crypto').randomBytes(8)
    expect(bytes).toHaveLength(8)
    expect(bytes.toString('hex')).toHaveLength(16)
    expect(bytes.toString('utf8')).toHaveLength(8)
  })
})

describe('banner events and module shims', () => {
  test('creates require functions from module paths', () => {
    expect(getNodeModule('node:module')._cache).toEqual({})
    expect(getNodeModule('node:module').createRequire('/file.js')).toBe(
      globalThis.require,
    )
    expect(globalThis.modules?.module).toBe(getNodeModule('node:module'))
  })

  test('event emitters add, invoke, and remove listeners', () => {
    const emitter = new (getNodeModule('node:events').EventEmitter)()
    const listener = jest.fn()
    expect(emitter.emit('event', 1)).toBe(false)
    expect(emitter.on('event', listener)).toBe(emitter)
    expect(emitter.emit('event', 1, 2)).toBe(true)
    expect(listener).toHaveBeenCalledWith(1, 2)
    expect(emitter.removeListener('event', listener)).toBe(emitter)
    expect(emitter.removeListener('event', listener)).toBe(emitter)
    expect(emitter.emit('event')).toBe(false)
    expect(globalThis.modules?.events).toBe(getNodeModule('node:events'))
  })
})

describe('banner compatibility classes and registry', () => {
  test('provides tty and stream compatibility classes', () => {
    const tty = getNodeModule('node:tty')
    expect(tty.isatty()).toBe(false)
    Reflect.construct(tty.ReadStream, [])
    Reflect.construct(tty.WriteStream, [])
    expect(globalThis.modules?.tty).toBe(tty)

    for (const name of [
      'Duplex',
      'PassThrough',
      'Readable',
      'Transform',
      'Writable',
    ]) {
      Reflect.construct(getNodeModule('node:stream')[name], [])
    }
    expect(globalThis.modules?.stream).toBe(getNodeModule('node:stream'))
  })

  test('reports worker thread support accurately', () => {
    const workerThreads = getNodeModule('node:worker_threads')
    expect(workerThreads.isMainThread).toBe(false)
    expect(workerThreads.parentPort).toBeNull()
    expect(workerThreads.workerData).toBeNull()
    expect(() => new workerThreads.Worker()).toThrow(
      'Worker threads are not available in web worker',
    )
    expect(globalThis.modules?.worker_threads).toBe(workerThreads)
  })

  test('preserves existing modules and provides common aliases', () => {
    expect(globalThis.modules?.sentinel).toBe('preserved')
    for (const name of ['path', 'fs', 'util', 'assert']) {
      expect(globalThis.modules?.[name]).toBe(
        globalThis.modules?.[`node:${name}`],
      )
    }
  })

  test('requires prefixed and non-prefixed registered modules', () => {
    expect(globalThis.require!('node:path')).toBe(getNodeModule('node:path'))
    expect(globalThis.require!('path')).toBe(globalThis.modules?.path)
  })

  test('rejects unknown modules', () => {
    expect(() => globalThis.require!('node:missing')).toThrow(
      "Cannot find module 'node:missing'",
    )
    expect(() => globalThis.require!('missing')).toThrow(
      "Cannot find module 'missing'",
    )
  })
})
