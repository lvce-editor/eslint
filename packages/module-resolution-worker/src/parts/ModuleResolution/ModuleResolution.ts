import type { PluginObj } from '@babel/core'
import type { ParserOptions } from '@babel/parser'
import type {
  ArrowFunctionExpression,
  FunctionDeclaration,
  FunctionExpression,
  Node,
  Statement,
} from '@babel/types'
import { packages, type transform, transformFromAst } from '@babel/standalone'
import * as ComputeTextHash from '../ComputeTextHash/ComputeTextHash.ts'
import * as FileSystem from '../FileSystem/FileSystem.ts'
import * as ModuleAnalysisCache from '../ModuleAnalysisCache/ModuleAnalysisCache.ts'
import * as ModuleGraphCache from '../ModuleGraphCache/ModuleGraphCache.ts'
import packageCompatibility from './packageCompatibility.json' with { type: 'json' }

export interface FileChanges {
  readonly changed?: readonly string[]
  readonly deleted?: readonly string[]
  readonly renamed?: readonly (readonly string[])[]
}

const configFileName = 'eslint.config.js'
const suppressionsFileName = 'eslint-suppressions.json'

export interface ModuleGraph {
  readonly deferredFiles?: Readonly<Record<string, 'base64' | 'utf8'>>
  readonly entry: string
  readonly files: Readonly<Record<string, VirtualFile>>
  readonly id: string
  readonly lazyModules: Readonly<Record<string, string>>
  readonly modules: Readonly<Record<string, string>>
  readonly resolutions: Readonly<Record<string, string>>
}

interface EncodedVirtualFile {
  readonly content: string
  readonly encoding: 'base64'
}

type VirtualFile = EncodedVirtualFile | string

interface ErrorDetails {
  readonly code?: string | number
  readonly message: string
  readonly name: string
  readonly stack?: string
}

interface ResolutionStats {
  readonly durationMs: number
  readonly fileReadCount: number
  readonly files: readonly FileSystem.FileRead[]
  readonly totalContentLength: number
  readonly uniqueFileCount: number
}

export interface ModuleResolutionTrace {
  readonly error?: ErrorDetails
  readonly graph?: ModuleGraph
  readonly stats: ResolutionStats
}

interface PackageJson {
  readonly browser?: Readonly<Record<string, string | false>> | string
  readonly dependencies?: Readonly<Record<string, string>>
  readonly exports?: Record<string, unknown> | string
  readonly main?: string
  readonly module?: string
  readonly name?: string
  readonly version?: string
}

interface CompatibilityRule {
  readonly additionalDependencies: Readonly<Record<string, readonly string[]>>
  readonly assetPackage: string
  readonly assetPackageDependencyPattern: string
  readonly majorVersions: readonly number[]
  readonly moduleSubstitutions: Readonly<Record<string, string>>
  readonly package: string
}

const compatibilityRules = packageCompatibility as readonly CompatibilityRule[]

type FileType = 'directory' | 'file' | 'missing'

const builtins = new Set([
  'assert',
  'assert/strict',
  'async_hooks',
  'buffer',
  'child_process',
  'crypto',
  'events',
  'fs',
  'fs/promises',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'path/posix',
  'path/win32',
  'perf_hooks',
  'process',
  'stream',
  'tty',
  'url',
  'util',
  'util/types',
  'vm',
  'worker_threads',
  'zlib',
])
const extensions = ['', '.js', '.cjs', '.mjs', '.json', '.ts', '.tsx']
const virtualFileExtensions = [
  '.cjs',
  '.js',
  '.jsx',
  '.json',
  '.mjs',
  '.ts',
  '.tsx',
]
const cspellVirtualFileExtensions = [
  '.json',
  '.jsonc',
  '.trie',
  '.txt',
  '.yaml',
  '.yml',
]
const cspellBinaryFileExtensions = ['.gz', '.trie']
const ignoredWorkspaceDirectories = new Set([
  '.git',
  '.tmp',
  'coverage',
  'dist',
  'node_modules',
])
const maxModuleCount = 8192
const maxTotalBytes = 64 * 1024 * 1024
const cache = new Map<string, { entrySource: string; graph: ModuleGraph }>()
const directoryEntriesCache = new Map<
  string,
  Promise<Awaited<ReturnType<typeof FileSystem.readDirWithFileTypes>>>
>()

const toErrorDetails = (error: unknown): ErrorDetails => {
  if (!(error instanceof Error)) {
    return {
      message: String(error),
      name: 'Error',
    }
  }
  const { code } = error as Error & { readonly code?: unknown }
  return {
    ...((typeof code === 'string' || typeof code === 'number') && { code }),
    message: error.message,
    name: error.name,
    ...(error.stack && { stack: error.stack }),
  }
}

const captureResolution = async (
  task: () => Promise<ModuleGraph>,
): Promise<ModuleResolutionTrace> => {
  const capture = await FileSystem.captureFileReads(task)
  const files = capture.reads
  const stats = {
    durationMs: capture.durationMs,
    fileReadCount: files.length,
    files,
    totalContentLength: files.reduce(
      (total, file) => total + (file.contentLength ?? 0),
      0,
    ),
    uniqueFileCount: new Set(files.map((file) => file.path)).size,
  }
  return capture.error
    ? { error: toErrorDetails(capture.error), stats }
    : { graph: capture.result, stats }
}
const fileTypeCache = new Map<string, Promise<FileType>>()
const packageJsonCache = new Map<string, Promise<PackageJson | undefined>>()
const graphIdState = { next: 1 }

const clearResolutionCaches = (): void => {
  directoryEntriesCache.clear()
  fileTypeCache.clear()
  packageJsonCache.clear()
}

const toPath = (uri: string): string => {
  if (/^file:\/+/.test(uri)) {
    return decodeURIComponent(new URL(uri).pathname)
  }
  return uri
}

const getChangedPaths = (changes: Readonly<FileChanges>): readonly string[] => {
  return [
    ...(changes.changed ?? []),
    ...(changes.deleted ?? []),
    ...(changes.renamed ?? []).flat(),
  ].map((uri) => normalize(toPath(uri)))
}

const isConfigFile = (path: string): boolean => {
  const fileName = path.slice(path.lastIndexOf('/') + 1)
  return fileName === configFileName || fileName === suppressionsFileName
}

const isVirtualWorkspaceFile = (path: string, entry: string): boolean => {
  const workspaceDirectory = dirname(entry)
  if (!path.startsWith(`${workspaceDirectory}/`)) {
    return false
  }
  const relativePath = path.slice(workspaceDirectory.length + 1)
  const pathParts = relativePath.split('/')
  return (
    pathParts.every((part) => !ignoredWorkspaceDirectories.has(part)) &&
    [...virtualFileExtensions, ...cspellVirtualFileExtensions, '.gz'].some(
      (extension) => path.endsWith(extension),
    )
  )
}

export const invalidateForFileChanges = (
  changes: Readonly<FileChanges>,
): boolean => {
  const changedPaths = getChangedPaths(changes)
  let shouldRefresh = changedPaths.some(isConfigFile)
  for (const [cacheKey, cached] of cache) {
    const hasChangedModule = changedPaths.some(
      (path) =>
        path === cached.graph.entry ||
        Object.hasOwn(cached.graph.modules, path) ||
        Object.hasOwn(cached.graph.files, path) ||
        Object.hasOwn(cached.graph.deferredFiles ?? {}, path) ||
        isVirtualWorkspaceFile(path, cached.graph.entry),
    )
    if (!hasChangedModule) {
      continue
    }
    cache.delete(cacheKey)
    void ModuleGraphCache.remove(cacheKey)
    shouldRefresh = true
  }
  if (shouldRefresh) {
    clearResolutionCaches()
  }
  return shouldRefresh
}

export const invalidateCacheKeys = async (
  cacheKeys: readonly string[],
): Promise<void> => {
  for (const cacheKey of cacheKeys) {
    cache.delete(cacheKey)
  }
  clearResolutionCaches()
  await Promise.all(cacheKeys.map(ModuleGraphCache.remove))
}

const splitAuthority = (
  prefix: string,
  remainder: string,
): [string, string] => {
  const separator = remainder.indexOf('/')
  if (!prefix || separator === 0) {
    return ['', remainder]
  }
  if (separator === -1) {
    return [remainder, '']
  }
  return [remainder.slice(0, separator), remainder.slice(separator)]
}

const normalize = (path: string): string => {
  if (
    path.startsWith('/') &&
    !path.endsWith('/') &&
    !/\\|\/(?:\/|\.{1,2}(?:\/|$))/.test(path)
  ) {
    return path
  }
  const normalizedSlashes = toPath(path).replaceAll('\\', '/')
  const match = /^([a-z][a-z\d+.-]*:\/\/)(.*)$/i.exec(normalizedSlashes)
  const prefix = match?.[1] ?? ''
  const remainder = match?.[2] ?? normalizedSlashes
  const [authority, pathValue] = splitAuthority(prefix, remainder)
  const parts: string[] = []
  for (const part of pathValue.split('/')) {
    if (!part || part === '.') {
      continue
    }
    if (part === '..') {
      if (parts.length > 0) {
        parts.pop()
      }
    } else {
      parts.push(part)
    }
  }
  return `${prefix}${authority}/${parts.join('/')}`
}

const dirname = (path: string): string => {
  const normalized = normalize(path)
  const match = /^([a-z][a-z\d+.-]*:\/\/)/i.exec(normalized)
  const authorityMatch = /^([a-z][a-z\d+.-]*:\/\/[^/]+\/)/i.exec(normalized)
  const windowsDriveRoot = /^\/[a-z]:/i.exec(normalized)?.[0]
  const root =
    authorityMatch?.[1] ?? (match ? `${match[1]}/` : (windowsDriveRoot ?? '/'))
  const index = normalized.lastIndexOf('/')
  return index < root.length ? root : normalized.slice(0, index)
}

const join = (...parts: readonly string[]): string => normalize(parts.join('/'))

const readDirectoryEntries = (
  directory: string,
): Promise<Awaited<ReturnType<typeof FileSystem.readDirWithFileTypes>>> => {
  const normalized = normalize(directory)
  const cached = directoryEntriesCache.get(normalized)
  if (cached) {
    return cached
  }
  const fileSystemPath = /^\/[a-z]:$/i.test(normalized)
    ? `${normalized}/`
    : normalized
  const entries = FileSystem.readDirWithFileTypes(fileSystemPath)
  directoryEntriesCache.set(normalized, entries)
  return entries
}

const getFileTypeFromParentEntries = async (
  path: string,
): Promise<FileType | undefined> => {
  const parent = dirname(path)
  if (parent === path) {
    await readDirectoryEntries(path)
    return 'directory'
  }
  const name = path.slice(path.lastIndexOf('/') + 1)
  const entries = await readDirectoryEntries(parent)
  const isWindowsPath = /^\/[a-z]:(?:\/|$)/i.test(path)
  const entry = entries.find(
    (candidate) =>
      candidate.name === name ||
      (isWindowsPath && candidate.name.toLowerCase() === name.toLowerCase()),
  )
  if (entry?.isFile) {
    return 'file'
  }
  if (entry?.isDirectory) {
    return 'directory'
  }
  return entry ? undefined : 'missing'
}

const getFileTypeFromAncestors = async (
  path: string,
  root?: string,
): Promise<FileType> => {
  if (root && path === root) {
    return 'directory'
  }
  if (/^\/[a-z]:$/i.test(path)) {
    return 'directory'
  }
  const parent = dirname(path)
  if (parent !== path && (await getFileType(parent, root)) !== 'directory') {
    return 'missing'
  }
  const fileType = await getFileTypeFromParentEntries(path)
  if (fileType === undefined) {
    return getFileTypeFromStat(path)
  }
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (
    fileType === 'missing' &&
    /^\/[a-z]:\//i.test(path) &&
    /~\d/i.test(name)
  ) {
    return getFileTypeFromStat(path)
  }
  return fileType
}

const getFileTypeFromStat = async (path: string): Promise<FileType> => {
  try {
    const stat = await FileSystem.stat(path)
    if (stat.isFile) {
      return 'file'
    }
    return stat.isDirectory ? 'directory' : 'missing'
  } catch {
    try {
      return (await getFileTypeFromParentEntries(path)) ?? 'missing'
    } catch {
      return 'missing'
    }
  }
}

const getFileType = async (path: string, root?: string): Promise<FileType> => {
  const normalized = normalize(path)
  const normalizedRoot = root ? normalize(root) : undefined
  if (
    normalizedRoot &&
    normalized !== normalizedRoot &&
    !normalized.startsWith(`${normalizedRoot}/`)
  ) {
    return 'missing'
  }
  const cacheKey = `${normalizedRoot ?? ''}\0${normalized}`
  const cached = fileTypeCache.get(cacheKey)
  if (cached) {
    return cached
  }
  const result = /^[a-z][a-z\d+.-]*:\/\//i.test(normalized)
    ? getFileTypeFromStat(normalized)
    : getFileTypeFromAncestors(normalized, normalizedRoot)
  fileTypeCache.set(cacheKey, result)
  return result
}

const isFile = async (path: string, root?: string): Promise<boolean> =>
  (await getFileType(path, root)) === 'file'

const isDirectory = async (path: string, root?: string): Promise<boolean> =>
  (await getFileType(path, root)) === 'directory'

const isWithinDirectory = (directory: string, path: string): boolean =>
  path === directory || path.startsWith(`${directory}/`)

const findTypeScriptProjectDirectory = async (
  workspaceDirectory: string,
  filePath: string,
): Promise<string> => {
  let directory = dirname(normalize(filePath))
  while (isWithinDirectory(workspaceDirectory, directory)) {
    if (await isFile(join(directory, 'tsconfig.json'), workspaceDirectory)) {
      return directory
    }
    if (directory === workspaceDirectory) {
      break
    }
    directory = dirname(directory)
  }
  return dirname(normalize(filePath))
}

type TypeScriptConfigPaths = {
  readonly extendsPaths: readonly string[]
  readonly filePaths: readonly string[]
  readonly referencePaths: readonly string[]
}

const getObjectProperty = (
  object: Node | null | undefined,
  name: string,
): Node | undefined => {
  if (object?.type !== 'ObjectExpression') {
    return undefined
  }
  return object.properties.find(
    (
      property,
    ): property is Extract<
      typeof property,
      { readonly type: 'ObjectProperty' }
    > =>
      property.type === 'ObjectProperty' &&
      ((property.key.type === 'Identifier' && property.key.name === name) ||
        (property.key.type === 'StringLiteral' && property.key.value === name)),
  )?.value
}

const getStringValues = (value: Node | null | undefined): readonly string[] => {
  if (value?.type === 'StringLiteral') {
    return [value.value]
  }
  if (value?.type !== 'ArrayExpression') {
    return []
  }
  return value.elements
    .filter((element) => element?.type === 'StringLiteral')
    .map((element) => element.value)
}

const getTypeScriptConfigPaths = (source: string): TypeScriptConfigPaths => {
  try {
    const config = packages.parser.parseExpression(`(${source})`)
    const references = getObjectProperty(config, 'references')
    const referencePaths =
      references?.type === 'ArrayExpression'
        ? references.elements.flatMap((reference) =>
            getStringValues(getObjectProperty(reference, 'path')),
          )
        : []
    return {
      extendsPaths: getStringValues(getObjectProperty(config, 'extends')),
      filePaths: [
        ...getStringValues(getObjectProperty(config, 'files')),
        ...getStringValues(getObjectProperty(config, 'include')),
      ],
      referencePaths,
    }
  } catch {
    return { extendsPaths: [], filePaths: [], referencePaths: [] }
  }
}

const readPackageJson = async (
  directory: string,
  root?: string,
): Promise<PackageJson | undefined> => {
  const normalized = normalize(directory)
  const normalizedRoot = root ? normalize(root) : ''
  const cacheKey = `${normalizedRoot}\0${normalized}`
  const cached = packageJsonCache.get(cacheKey)
  if (cached) {
    return cached
  }
  const result = (async (): Promise<PackageJson | undefined> => {
    const path = join(normalized, 'package.json')
    if (!(await isFile(path, root))) {
      return undefined
    }
    const content = await FileSystem.readFile(path)
    return JSON.parse(content)
  })()
  packageJsonCache.set(cacheKey, result)
  return result
}

interface MatchedCompatibility {
  readonly packageDirectory: string
  readonly relativePath: string
  readonly rule: CompatibilityRule
}

const matchCompatibility = async (
  path: string,
  root?: string,
): Promise<MatchedCompatibility | undefined> => {
  for (const rule of compatibilityRules) {
    const marker = `/node_modules/${rule.package}/`
    const markerIndex = path.lastIndexOf(marker)
    if (markerIndex === -1) {
      continue
    }
    const packageDirectory = path.slice(0, markerIndex + marker.length - 1)
    const manifest = await readPackageJson(packageDirectory, root)
    const major = Number(manifest?.version?.split('.', 1)[0])
    if (
      manifest?.name !== rule.package ||
      !Number.isSafeInteger(major) ||
      !rule.majorVersions.includes(major)
    ) {
      continue
    }
    return {
      packageDirectory,
      relativePath: path.slice(packageDirectory.length + 1),
      rule,
    }
  }
  return undefined
}

const selectExport = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    return value.map(selectExport).find(Boolean)
  }
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const conditions = value as Readonly<Record<string, unknown>>
  return (
    selectExport(conditions.worker) ||
    selectExport(conditions.require) ||
    selectExport(conditions.import) ||
    selectExport(conditions.browser) ||
    selectExport(conditions.default)
  )
}

const resolveAsFile = async (
  candidate: string,
  root?: string,
): Promise<string | undefined> => {
  const candidates = extensions.map((extension) => `${candidate}${extension}`)
  const matches = await Promise.all(
    candidates.map((candidate) => isFile(candidate, root)),
  )
  const index = matches.indexOf(true)
  return index === -1 ? undefined : normalize(candidates[index])
}

const resolveAsFileOrDirectory = async (
  candidate: string,
  root?: string,
): Promise<string | undefined> => {
  const file = await resolveAsFile(candidate, root)
  if (file) {
    return file
  }
  if (!(await isDirectory(candidate, root))) {
    return undefined
  }
  const packageJson = await readPackageJson(candidate, root)
  if (packageJson) {
    const exportMap =
      typeof packageJson.exports === 'object' ? packageJson.exports : undefined
    const exportsValue = exportMap?.['.'] || packageJson.exports
    const browserEntry =
      typeof packageJson.browser === 'string' ? packageJson.browser : undefined
    const entry =
      selectExport(exportsValue) ||
      browserEntry ||
      packageJson.main ||
      packageJson.module
    if (typeof entry === 'string') {
      const resolvedEntry = await resolveAsFileOrDirectory(
        join(candidate, entry),
        root,
      )
      if (resolvedEntry) {
        return resolvedEntry
      }
    }
  }
  return resolveAsFile(join(candidate, 'index'), root)
}

const parsePackageSpecifier = (
  specifier: string,
): { packageName: string; subpath: string } => {
  const parts = specifier.split('/')
  const packageName = specifier.startsWith('@')
    ? parts.slice(0, 2).join('/')
    : parts[0]
  const rest = parts.slice(packageName.startsWith('@') ? 2 : 1).join('/')
  return { packageName, subpath: rest ? `./${rest}` : '.' }
}

const getAncestorDirectories = (
  parent: string,
  root?: string,
): readonly string[] => {
  const directories: string[] = []
  const normalizedRoot = root ? normalize(root) : undefined
  let directory = dirname(parent)
  while (true) {
    if (normalizedRoot && !isWithinDirectory(normalizedRoot, directory)) {
      return directories
    }
    directories.push(directory)
    if (directory === normalizedRoot) {
      return directories
    }
    const next = dirname(directory)
    if (next === directory) {
      return directories
    }
    directory = next
  }
}

const resolvePackage = async (
  parent: string,
  specifier: string,
  root?: string,
): Promise<string | undefined> => {
  const { packageName, subpath } = parsePackageSpecifier(specifier)
  const packageDirectories = getAncestorDirectories(parent, root).map(
    (directory) => join(directory, 'node_modules', packageName),
  )
  const matches = await Promise.all(
    packageDirectories.map((directory) => isDirectory(directory, root)),
  )
  const index = matches.indexOf(true)
  if (index === -1) {
    return undefined
  }
  const packageDirectory = packageDirectories[index]
  if (subpath !== '.') {
    const packageJson = await readPackageJson(packageDirectory, root)
    const exportMap =
      typeof packageJson?.exports === 'object' ? packageJson.exports : undefined
    const exported = selectExport(exportMap?.[subpath])
    if (exported) {
      const resolvedExport = await resolveAsFileOrDirectory(
        join(packageDirectory, exported),
        root,
      )
      if (resolvedExport) {
        return resolvedExport
      }
    }
    return resolveAsFileOrDirectory(
      join(packageDirectory, subpath.slice(2)),
      root,
    )
  }
  return resolveAsFileOrDirectory(packageDirectory, root)
}

const resolveBrowserReplacement = async (
  parent: string,
  specifier: string,
  root?: string,
): Promise<string | undefined> => {
  const directories = getAncestorDirectories(parent, root)
  const packageManifests = await Promise.all(
    directories.map((directory) => readPackageJson(directory, root)),
  )
  const index = packageManifests.findIndex(Boolean)
  if (index === -1) {
    return undefined
  }
  const browser = packageManifests[index]?.browser
  if (!browser || typeof browser === 'string') {
    return undefined
  }
  const replacement = browser[specifier]
  return typeof replacement === 'string'
    ? resolveAsFileOrDirectory(join(directories[index], replacement), root)
    : undefined
}

const resolveModule = async (
  parent: string,
  specifier: string,
  root?: string,
): Promise<string | undefined> => {
  const effectiveRoot =
    root && isWithinDirectory(root, normalize(parent)) ? root : undefined
  const browserReplacement = await resolveBrowserReplacement(
    parent,
    specifier,
    effectiveRoot,
  )
  if (browserReplacement) {
    return browserReplacement
  }
  const builtin = specifier.startsWith('node:') ? specifier.slice(5) : specifier
  if (builtins.has(builtin)) {
    return `node:${builtin}`
  }
  if (specifier.startsWith('.') || specifier.startsWith('/')) {
    const candidate = specifier.startsWith('/')
      ? specifier
      : join(dirname(parent), specifier)
    const candidateRoot =
      effectiveRoot && isWithinDirectory(effectiveRoot, normalize(candidate))
        ? effectiveRoot
        : undefined
    return resolveAsFileOrDirectory(candidate, candidateRoot)
  }
  return resolvePackage(parent, specifier, effectiveRoot)
}

type Dependency = {
  readonly optional: boolean
  readonly specifier: string
}

type DynamicRequirePattern = {
  readonly prefix: string
  readonly suffix: string
}

type DependencyAnalysis = {
  readonly dependencies: readonly Dependency[]
  readonly dynamicRequirePatterns: readonly DynamicRequirePattern[]
  readonly fileSpecifiers: readonly string[]
  readonly usesGlobSync: boolean
  readonly usesLazyLoadingRuleMap: boolean
  readonly usesReaddirSync: boolean
}

type PortableModuleAnalysis = DependencyAnalysis &
  (
    | { readonly source?: never; readonly substituteImportMeta: false }
    | { readonly source: string; readonly substituteImportMeta: true }
  )

const isDependency = (value: unknown): value is Dependency => {
  if (!value || typeof value !== 'object') {
    return false
  }
  const candidate = value as Partial<Dependency>
  return (
    typeof candidate.optional === 'boolean' &&
    typeof candidate.specifier === 'string'
  )
}

const isDynamicRequirePattern = (
  value: unknown,
): value is DynamicRequirePattern => {
  if (!value || typeof value !== 'object') {
    return false
  }
  const candidate = value as Partial<DynamicRequirePattern>
  return (
    typeof candidate.prefix === 'string' && typeof candidate.suffix === 'string'
  )
}

const isDependencyAnalysis = (value: unknown): value is DependencyAnalysis => {
  if (!value || typeof value !== 'object') {
    return false
  }
  const candidate = value as Partial<DependencyAnalysis>
  return (
    Array.isArray(candidate.dependencies) &&
    candidate.dependencies.every(isDependency) &&
    Array.isArray(candidate.dynamicRequirePatterns) &&
    candidate.dynamicRequirePatterns.every(isDynamicRequirePattern) &&
    Array.isArray(candidate.fileSpecifiers) &&
    candidate.fileSpecifiers.every(
      (specifier) => typeof specifier === 'string',
    ) &&
    typeof candidate.usesGlobSync === 'boolean' &&
    typeof candidate.usesLazyLoadingRuleMap === 'boolean' &&
    typeof candidate.usesReaddirSync === 'boolean'
  )
}

const isPortableModuleAnalysis = (
  value: unknown,
): value is PortableModuleAnalysis => {
  if (!isDependencyAnalysis(value)) {
    return false
  }
  const candidate = value as Partial<PortableModuleAnalysis>
  return (
    typeof candidate.substituteImportMeta === 'boolean' &&
    (candidate.substituteImportMeta
      ? typeof candidate.source === 'string'
      : candidate.source === undefined)
  )
}

const functionExpressionTypes = [
  'ArrowFunctionExpression',
  'FunctionExpression',
]

const nonInvokedFunctionTypes = [
  ...functionExpressionTypes,
  'ClassMethod',
  'ClassPrivateMethod',
  'FunctionDeclaration',
  'ObjectMethod',
]

const isFunctionExpression = (node: Node | null | undefined) => {
  return (
    node?.type === 'ArrowFunctionExpression' ||
    node?.type === 'FunctionExpression'
  )
}

const getInvokedFunction = (value: Node) => {
  if (value.type !== 'CallExpression') {
    return undefined
  }
  const { callee } = value
  if (isFunctionExpression(callee)) {
    return callee
  }
  if (
    callee?.type === 'MemberExpression' &&
    isFunctionExpression(callee.object)
  ) {
    return callee.object
  }
  return undefined
}

const getRequireSpecifier = (node: Node | null | undefined) => {
  if (
    node?.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'require' &&
    node.arguments?.length === 1 &&
    node.arguments[0]?.type === 'StringLiteral'
  ) {
    return node.arguments[0].value
  }
  return undefined
}

const unwrapMemberAccess = (node: Node | null | undefined) =>
  node?.type === 'MemberExpression' ? node.object : node

// Lazy loaders such as typescript-eslint's
// `lazyRules({ 'rule-name': () => require('./rule-name') })`,
// enhanced-resolve's `memoize(() => require('./ResolverFactory'))` and
// `get Plugin() { return require('./Plugin') }` are not invoked during module
// evaluation. Plugins can call them synchronously later, so the module they
// return must be preloaded.
const getLazyRequireSpecifier = (value: Node): string | undefined => {
  if (
    value.type !== 'ArrowFunctionExpression' &&
    value.type !== 'FunctionExpression' &&
    value.type !== 'ObjectMethod' &&
    value.type !== 'ClassMethod'
  ) {
    return undefined
  }
  if (value.params.length > 0) {
    return undefined
  }
  const { body } = value
  if (body.type !== 'BlockStatement') {
    return getRequireSpecifier(unwrapMemberAccess(body))
  }
  const [statement] = body.body
  if (body.body.length !== 1 || statement?.type !== 'ReturnStatement') {
    return undefined
  }
  return getRequireSpecifier(unwrapMemberAccess(statement.argument))
}

// A block-bodied callback without parameters that is passed to a call, such as
// enhanced-resolve's `memoize(() => { const fs = require('graceful-fs') ... })`.
// Its statements run later, so their requires are preloaded as optional
// dependencies, like the single-return form above.
const isLazyBlockCallback = (
  node: Node | null | undefined,
): node is ArrowFunctionExpression | FunctionExpression =>
  (node?.type === 'ArrowFunctionExpression' ||
    node?.type === 'FunctionExpression') &&
  node.params.length === 0 &&
  node.body.type === 'BlockStatement'

const getCommonJsExportedValue = (statement: Statement): Node | undefined => {
  const expression =
    statement.type === 'ExpressionStatement' ? statement.expression : undefined
  if (
    expression?.type !== 'AssignmentExpression' ||
    expression.left?.type !== 'MemberExpression'
  ) {
    return undefined
  }
  const { object } = expression.left
  const isModuleExports =
    object?.type === 'Identifier' &&
    object.name === 'module' &&
    expression.left.property?.type === 'Identifier' &&
    expression.left.property.name === 'exports'
  const isExportsProperty =
    object?.type === 'Identifier' && object.name === 'exports'
  const isModuleExportsProperty =
    object?.type === 'MemberExpression' &&
    object.object?.type === 'Identifier' &&
    object.object.name === 'module' &&
    object.property?.type === 'Identifier' &&
    object.property.name === 'exports'
  return isModuleExports || isExportsProperty || isModuleExportsProperty
    ? expression.right
    : undefined
}

const preserveCommonJsDefaultImport = (): PluginObj => ({
  visitor: {
    FunctionDeclaration(path): void {
      const { node } = path
      if (!/^_interopRequireDefault\d*$/.test(node.id?.name ?? '')) {
        return
      }
      const [parameter] = node.params
      const [statement] = node.body.body
      const conditional =
        statement?.type === 'ReturnStatement' ? statement.argument : undefined
      if (
        parameter?.type !== 'Identifier' ||
        conditional?.type !== 'ConditionalExpression'
      ) {
        return
      }
      const hasDefault = packages.types.binaryExpression(
        'in',
        packages.types.stringLiteral('default'),
        packages.types.identifier(parameter.name),
      )
      conditional.test = packages.types.logicalExpression(
        '&&',
        conditional.test,
        hasDefault,
      )
    },
  },
})

/* eslint-disable sonarjs/cognitive-complexity */
const isCreateRequireCall = (node: Node | null | undefined): boolean => {
  if (node?.type !== 'CallExpression') {
    return false
  }
  const callee =
    node.callee?.type === 'SequenceExpression'
      ? node.callee.expressions.at(-1)
      : node.callee
  return (
    (callee?.type === 'Identifier' && callee.name === 'createRequire') ||
    (callee?.type === 'MemberExpression' &&
      callee.property?.type === 'Identifier' &&
      callee.property.name === 'createRequire')
  )
}

// eslint-plugin-unicorn loads rule implementations on first use with
// `const loadModule = createRequire(import.meta.url)` and
// loadModule(`../${ruleId}.js`). Record the relative prefix and suffix so the
// matching sibling modules can be preloaded for the synchronous runtime.
const getDynamicRequirePatterns = (
  programBody: readonly Statement[],
): readonly DynamicRequirePattern[] => {
  const requireNames = new Set<string>()
  for (const statement of programBody) {
    if (statement.type !== 'VariableDeclaration') {
      continue
    }
    for (const declarator of statement.declarations) {
      if (
        declarator.id.type === 'Identifier' &&
        isCreateRequireCall(declarator.init)
      ) {
        requireNames.add(declarator.id.name)
      }
    }
  }
  if (requireNames.size === 0) {
    return []
  }
  const patterns = new Map<string, DynamicRequirePattern>()
  const pending: unknown[] = [...programBody]
  const seen = new WeakSet<object>()
  while (pending.length > 0) {
    const value = pending.pop()
    if (!value || typeof value !== 'object' || seen.has(value)) {
      continue
    }
    seen.add(value)
    if (Array.isArray(value)) {
      pending.push(...value)
      continue
    }
    const node = value as Node
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'Identifier' &&
      requireNames.has(node.callee.name) &&
      node.arguments.length === 1 &&
      node.arguments[0]?.type === 'TemplateLiteral' &&
      node.arguments[0].expressions.length === 1
    ) {
      const [first, last] = node.arguments[0].quasis
      const prefix = first?.value.cooked ?? ''
      const suffix = last?.value.cooked ?? ''
      if (
        suffix &&
        (prefix.startsWith('./') || prefix.startsWith('../')) &&
        !suffix.includes('/')
      ) {
        patterns.set(`${prefix}\0${suffix}`, { prefix, suffix })
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (
        key !== 'leadingComments' &&
        key !== 'trailingComments' &&
        key !== 'innerComments' &&
        key !== 'loc' &&
        child &&
        typeof child === 'object'
      ) {
        pending.push(child)
      }
    }
  }
  return patterns.values().toArray()
}

const getDependencies = (
  ast: Node,
  includeTypeOnlyImports = false,
): DependencyAnalysis => {
  const functions = new Map<string, FunctionDeclaration>()
  const programBody = ast.type === 'File' ? ast.program.body : []
  for (const statement of programBody) {
    if (statement.type === 'FunctionDeclaration' && statement.id?.name) {
      functions.set(statement.id.name, statement)
    }
  }
  const dependencies = new Map<string, boolean>()
  const fileSpecifiers = new Set<string>()
  const seen = new WeakSet<object>()
  let usesGlobSync = false
  let usesLazyLoadingRuleMap = false
  let usesReaddirSync = false
  const addDependency = (specifier: string, optional: boolean): void => {
    const previous = dependencies.get(specifier)
    dependencies.set(
      specifier,
      previous === undefined ? optional : previous && optional,
    )
  }
  const visit = (value: Node | null | undefined, optional = false): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) {
      return
    }
    seen.add(value)
    const call = value.type === 'CallExpression' ? value : undefined
    const callee = call?.callee
    const callArguments = call?.arguments ?? []
    for (const argument of callArguments) {
      if (isLazyBlockCallback(argument)) {
        visit(argument.body, true)
      }
    }
    const invokedFunction =
      getInvokedFunction(value) ??
      (callee?.type === 'Identifier' ? functions.get(callee.name) : undefined)
    if (invokedFunction) {
      visit(invokedFunction.body, optional)
      const arguments_ = call?.arguments ?? []
      for (const argument of arguments_) {
        visit(argument, optional)
      }
      return
    }
    if (
      value.type === 'NewExpression' &&
      value.callee?.type === 'Identifier' &&
      value.callee.name === 'LazyLoadingRuleMap'
    ) {
      usesLazyLoadingRuleMap = true
    }
    const lazyRequireSpecifier = getLazyRequireSpecifier(value)
    if (lazyRequireSpecifier !== undefined) {
      addDependency(lazyRequireSpecifier, true)
    }
    if (nonInvokedFunctionTypes.includes(value.type)) {
      return
    }
    if (value.type === 'TryStatement') {
      visit(value.block, true)
      visit(value.handler, optional)
      visit(value.finalizer, optional)
      return
    }
    const isRequire = callee?.type === 'Identifier' && callee.name === 'require'
    const isRequireResolve =
      callee?.type === 'MemberExpression' &&
      callee.object?.type === 'Identifier' &&
      callee.object.name === 'require' &&
      callee.property?.type === 'Identifier' &&
      callee.property.name === 'resolve'
    const directCallee =
      callee?.type === 'SequenceExpression' ? callee.expressions.at(-1) : callee
    if (
      value.type === 'CallExpression' &&
      directCallee?.type === 'MemberExpression' &&
      directCallee.object?.type === 'Identifier' &&
      directCallee.object.name === 'glob' &&
      directCallee.property?.type === 'Identifier' &&
      directCallee.property.name === 'sync'
    ) {
      usesGlobSync = true
    }
    if (
      value.type === 'CallExpression' &&
      ((directCallee?.type === 'Identifier' &&
        directCallee.name === 'readdirSync') ||
        (directCallee?.type === 'MemberExpression' &&
          directCallee.property?.type === 'Identifier' &&
          directCallee.property.name === 'readdirSync'))
    ) {
      usesReaddirSync = true
    }
    if (
      value.type === 'CallExpression' &&
      directCallee?.type === 'MemberExpression' &&
      directCallee.property?.type === 'Identifier' &&
      directCallee.property.name === 'readFileSync'
    ) {
      const argument = value.arguments?.[0]
      if (argument?.type === 'StringLiteral') {
        fileSpecifiers.add(argument.value)
      } else if (
        argument?.type === 'CallExpression' &&
        argument.callee?.type === 'MemberExpression' &&
        argument.callee.property?.type === 'Identifier' &&
        ['join', 'resolve'].includes(argument.callee.property.name)
      ) {
        const parts = argument.arguments
          .filter((part) => part.type === 'StringLiteral')
          .map((part) => part.value)
        const hasModuleDirectory = argument.arguments.some(
          (part) =>
            (part.type === 'Identifier' && part.name === '__dirname') ||
            (part.type === 'MemberExpression' &&
              part.object?.type === 'MetaProperty' &&
              part.object.meta?.name === 'import' &&
              part.object.property?.name === 'meta' &&
              part.property?.type === 'Identifier' &&
              part.property.name === 'dirname'),
        )
        if (hasModuleDirectory && parts.length > 0) {
          fileSpecifiers.add(parts.join('/'))
        }
      }
    }
    if (
      value.type === 'CallExpression' &&
      (isRequire || isRequireResolve) &&
      value.arguments?.length === 1 &&
      value.arguments[0]?.type === 'StringLiteral'
    ) {
      addDependency(value.arguments[0].value, optional)
    }
    const isImport = value.type === 'ImportDeclaration'
    const isExport =
      value.type === 'ExportAllDeclaration' ||
      value.type === 'ExportNamedDeclaration'
    if ((isImport || isExport) && value.source?.type === 'StringLiteral') {
      const isTypeOnlyImport = isImport
        ? value.importKind === 'type' ||
          value.importKind === 'typeof' ||
          (value.specifiers.length > 0 &&
            value.specifiers.every(
              (specifier) =>
                specifier.type === 'ImportSpecifier' &&
                (specifier.importKind === 'type' ||
                  specifier.importKind === 'typeof'),
            ))
        : value.exportKind === 'type'
      if (!isTypeOnlyImport || includeTypeOnlyImports) {
        addDependency(value.source.value, optional)
      }
    }
    const visitorKeys = packages.types.VISITOR_KEYS[value.type] ?? []
    for (const key of visitorKeys) {
      const child = (
        value as Node &
          Readonly<Record<string, Node | Node[] | null | undefined>>
      )[key]
      if (Array.isArray(child)) {
        for (const item of child) {
          visit(item, optional)
        }
      } else {
        visit(child, optional)
      }
    }
  }
  visit(ast)
  for (const statement of programBody) {
    const exportedValue = getCommonJsExportedValue(statement)
    if (!exportedValue) {
      continue
    }
    const exportedFunction =
      exportedValue.type === 'Identifier'
        ? functions.get(exportedValue.name)
        : exportedValue
    if (
      isFunctionExpression(exportedFunction) ||
      exportedFunction?.type === 'FunctionDeclaration'
    ) {
      visit(exportedFunction.body)
    }
  }
  return {
    dependencies: Array.from(dependencies, ([specifier, optional]) => ({
      optional,
      specifier,
    })),
    dynamicRequirePatterns: getDynamicRequirePatterns(programBody),
    fileSpecifiers: [...fileSpecifiers],
    usesGlobSync,
    usesLazyLoadingRuleMap,
    usesReaddirSync,
  }
}
/* eslint-enable sonarjs/cognitive-complexity */

const getCommonJsSpecifiers = (source: string): readonly string[] => {
  const specifiers = new Set<string>()
  const requireCall = /\brequire(?:\.resolve)?\s*\(\s*["']([^"'\\]+)["']/g
  for (const match of source.matchAll(requireCall)) {
    specifiers.add(match[1])
  }
  return [...specifiers]
}

const transformDynamicModuleLoading = ({
  types,
}: {
  readonly types: typeof packages.types
}): PluginObj => ({
  visitor: {
    AwaitExpression: {
      exit(path): void {
        const { argument } = path.node
        if (
          argument?.type === 'ImportExpression' ||
          (argument?.type === 'CallExpression' &&
            argument.callee?.type === 'Import')
        ) {
          const arguments_ =
            argument.type === 'ImportExpression'
              ? [argument.source]
              : argument.arguments
          path.replaceWith(
            types.callExpression(types.identifier('require'), arguments_),
          )
          return
        }
        const isTopLevelPromiseAll =
          path.parentPath?.isExpressionStatement() &&
          argument?.type === 'CallExpression' &&
          argument.callee?.type === 'MemberExpression' &&
          argument.callee.object?.type === 'Identifier' &&
          argument.callee.object.name === 'Promise' &&
          argument.callee.property?.type === 'Identifier' &&
          argument.callee.property.name === 'all'
        if (isTopLevelPromiseAll) {
          path.replaceWith(argument)
        }
      },
    },
  },
})

const getFileExtension = (path: string): string => {
  const fileName = path.slice(path.lastIndexOf('/') + 1)
  const extensionIndex = fileName.lastIndexOf('.')
  return extensionIndex === -1 ? '' : fileName.slice(extensionIndex)
}

const getAnalysisCacheKey = async (
  kind: string,
  path: string,
  source: string,
): Promise<string | undefined> => {
  try {
    const hash = await ComputeTextHash.computeTextHash(source)
    const extension = getFileExtension(path).slice(1) || 'none'
    return `${kind}/${extension}/${hash}`
  } catch {
    return undefined
  }
}

const normalizeTypeScriptImportStarHelper = (
  source: string,
): string | undefined => {
  const bindingIndex = source.indexOf('var __createBinding =')
  const importStarIndex = source.indexOf('var __importStar =', bindingIndex)
  const helperEnd = source.indexOf('})();', importStarIndex)
  if (bindingIndex === -1 || importStarIndex === -1 || helperEnd === -1) {
    return undefined
  }
  const helper = source.slice(bindingIndex, helperEnd + 4)
  const normalized = helper
    .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    .replaceAll(/\s+/g, '')
  // This deliberately recognizes the emitted TypeScript helper, including its
  // own-key fallback and descriptor logic. Other __importStar implementations
  // keep their original behavior.
  if (
    !normalized.startsWith(
      'var__createBinding=(this&&this.__createBinding)||',
    ) ||
    !normalized.includes(
      'var__setModuleDefault=(this&&this.__setModuleDefault)||',
    ) ||
    !normalized.includes('var__importStar=(this&&this.__importStar)||') ||
    !normalized.includes('Object.getOwnPropertyNames||function(o)') ||
    !normalized.includes('Object.getOwnPropertyDescriptor(m,k)') ||
    !normalized.includes(
      'if(k[i]!=="default")__createBinding(result,mod,k[i])',
    ) ||
    !normalized.includes('__setModuleDefault(result,mod)')
  ) {
    return undefined
  }
  return normalized
}

const getTypeScriptImportStarCacheKey = (helper: string): string => {
  return `typescript-import-star-${helper}`
}

const rewriteTypeScriptImportStar = (
  path: string,
  source: string,
): string | undefined => {
  if (!path.includes('/node_modules/@typescript-eslint/')) {
    return undefined
  }
  const helper = normalizeTypeScriptImportStarHelper(source)
  if (!helper) {
    return undefined
  }
  const cacheKey = getTypeScriptImportStarCacheKey(helper)
  const ast = packages.parser.parse(source, {
    sourceType: 'unambiguous',
  })
  const replacements: Array<{ end: number; start: number; value: string }> = []
  const visit = (node: Node | null | undefined): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'Identifier' &&
      node.callee.name === '__importStar' &&
      node.arguments?.length === 1
    ) {
      const requireCall = node.arguments[0]
      const specifier =
        requireCall?.type === 'CallExpression'
          ? requireCall.arguments[0]
          : undefined
      if (
        requireCall?.type === 'CallExpression' &&
        requireCall.callee?.type === 'Identifier' &&
        requireCall.callee.name === 'require' &&
        requireCall.arguments?.length === 1 &&
        specifier?.type === 'StringLiteral' &&
        specifier.value === 'typescript' &&
        typeof node.start === 'number' &&
        typeof node.end === 'number' &&
        typeof requireCall.start === 'number' &&
        typeof requireCall.end === 'number'
      ) {
        replacements.push({
          end: node.end,
          start: node.start,
          value: `__importStarWrapperCache(__importStar, ${JSON.stringify(cacheKey)}, ${source.slice(requireCall.start, requireCall.end)})`,
        })
      }
    }
    const visitorKeys = packages.types.VISITOR_KEYS[node.type] ?? []
    for (const key of visitorKeys) {
      const value = (
        node as Node &
          Readonly<Record<string, Node | Node[] | null | undefined>>
      )[key]
      if (Array.isArray(value)) {
        for (const child of value) {
          visit(child)
        }
      } else {
        visit(value)
      }
    }
  }
  visit(ast.program)
  let transformed = source
  for (let index = replacements.length - 1; index >= 0; index--) {
    const replacement = replacements[index]
    transformed = `${transformed.slice(0, replacement.start)}${replacement.value}${transformed.slice(replacement.end)}`
  }
  return transformed === source ? undefined : transformed
}

const substituteImportMeta = (path: string, source: string): string => {
  return source
    .split('import.meta.dirname')
    .join(JSON.stringify(dirname(path)))
    .split('import.meta.filename')
    .join(JSON.stringify(path))
    .split('import.meta.url')
    .join(JSON.stringify(FileSystem.toUri(path)))
}

const transpileUncached = (
  path: string,
  source: string,
  scanCommonJs: boolean,
): PortableModuleAnalysis => {
  if (path.endsWith('.json')) {
    return {
      dependencies: [],
      dynamicRequirePatterns: [],
      fileSpecifiers: [],
      substituteImportMeta: false,
      usesGlobSync: false,
      usesLazyLoadingRuleMap: false,
      usesReaddirSync: false,
    }
  }
  const hasModuleSyntax = source.split('\n').some((line) => {
    const trimmed = line.trimStart()
    return trimmed.startsWith('export ') || trimmed.startsWith('import ')
  })
  if (scanCommonJs && !hasModuleSyntax && !path.endsWith('.mjs')) {
    const transformedSource = rewriteTypeScriptImportStar(path, source)
    const lazyRuleMapIndex = source.indexOf('new LazyLoadingRuleMap')
    const dependencySource =
      lazyRuleMapIndex === -1 ? source : source.slice(0, lazyRuleMapIndex)
    const analysis = {
      dependencies: getCommonJsSpecifiers(dependencySource).map(
        (specifier) => ({
          optional: true,
          specifier,
        }),
      ),
      dynamicRequirePatterns: [],
      fileSpecifiers: [],
      substituteImportMeta: false,
      usesGlobSync: false,
      usesLazyLoadingRuleMap: lazyRuleMapIndex !== -1,
      usesReaddirSync: /\breaddirSync\s*\(/.test(source),
    }
    return transformedSource
      ? { ...analysis, source: transformedSource, substituteImportMeta: true }
      : { ...analysis, substituteImportMeta: false }
  }
  const isTypeScript = path.endsWith('.ts') || path.endsWith('.tsx')
  const isTsx = path.endsWith('.tsx')
  const typeScriptOptions = { dts: false, isTSX: isTsx }
  const parserPlugins: NonNullable<ParserOptions['plugins']> = isTypeScript
    ? [['typescript', typeScriptOptions]]
    : []
  const ast = packages.parser.parse(source, {
    plugins: parserPlugins,
    sourceType: 'unambiguous',
  })
  const analysis = getDependencies(ast)
  if (ast.program.sourceType !== 'module') {
    const transformedSource = rewriteTypeScriptImportStar(path, source)
    return transformedSource
      ? {
          ...analysis,
          source: transformedSource,
          substituteImportMeta: true,
        }
      : { ...analysis, substituteImportMeta: false }
  }
  const extension = getFileExtension(path)
  // Standalone returns a synchronous result; its current typings declare void.
  const result = transformFromAst(ast, source, {
    babelrc: false,
    cloneInputAst: false,
    comments: false,
    configFile: false,
    filename: `module${extension || '.js'}`,
    plugins: [
      ...(isTypeScript
        ? ([
            ['transform-typescript', { allExtensions: true, isTSX: isTsx }],
          ] as const)
        : []),
      transformDynamicModuleLoading,
      'transform-export-namespace-from',
      'transform-modules-commonjs',
      preserveCommonJsDefaultImport,
    ],
    sourceMaps: false,
    sourceType: 'unambiguous',
  }) as unknown as ReturnType<typeof transform>
  if (!result.code) {
    throw new Error(`Failed to transform ESLint module: ${path}`)
  }
  return {
    ...analysis,
    source: result.code,
    substituteImportMeta: true,
  }
}

const transpile = async (
  path: string,
  source: string,
  scanCommonJs: boolean,
): Promise<DependencyAnalysis & { source: string }> => {
  const kind = scanCommonJs ? 'commonjs' : 'module'
  const cacheKey = await getAnalysisCacheKey(kind, path, source)
  const portable = cacheKey
    ? await ModuleAnalysisCache.getOrCompute(
        cacheKey,
        isPortableModuleAnalysis,
        () => transpileUncached(path, source, scanCommonJs),
      )
    : transpileUncached(path, source, scanCommonJs)
  const { substituteImportMeta: shouldSubstituteImportMeta, ...analysis } =
    portable
  return {
    ...analysis,
    source: shouldSubstituteImportMeta
      ? substituteImportMeta(path, portable.source)
      : source,
  }
}

const analyzeDocumentDependencies = async (
  path: string,
  source: string,
): Promise<DependencyAnalysis> => {
  const cacheKey = await getAnalysisCacheKey('document', path, source)
  const compute = (): DependencyAnalysis => {
    const isTypeScript = ['.cts', '.mts', '.ts', '.tsx'].some((extension) =>
      path.endsWith(extension),
    )
    const parserPlugins: NonNullable<ParserOptions['plugins']> = [
      ...(isTypeScript ? ['typescript' as const] : []),
      ...(!isTypeScript || path.endsWith('.tsx') ? ['jsx' as const] : []),
    ]
    const ast = packages.parser.parse(source, {
      plugins: parserPlugins,
      sourceType: 'unambiguous',
    })
    return getDependencies(ast, true)
  }
  if (!cacheKey) {
    return compute()
  }
  return ModuleAnalysisCache.getOrCompute(
    cacheKey,
    isDependencyAnalysis,
    compute,
  )
}

const restoreModuleGraph = async (
  cacheKey: string,
  expectedEntry?: string,
): Promise<ModuleGraph | undefined> => {
  const restored = await ModuleGraphCache.restore(cacheKey)
  if (
    !restored ||
    (expectedEntry && normalize(restored.entry) !== expectedEntry)
  ) {
    return undefined
  }
  try {
    const graph = {
      deferredFiles: restored.deferredFiles,
      entry: restored.entry,
      files: restored.files,
      id: `${cacheKey}:${graphIdState.next++}`,
      lazyModules: restored.lazyModules,
      modules: restored.modules,
      resolutions: restored.resolutions,
    }
    cache.set(cacheKey, {
      entrySource: restored.entrySource,
      graph,
    })
    return graph
  } catch {
    return undefined
  }
}

/* eslint-disable sonarjs/cognitive-complexity */
const loadModule = async (
  modulePath: string,
  scanCommonJs = false,
  virtualFilePath?: string,
  cacheKeyOverride?: string,
  shouldRestore = true,
  resolutionRoot?: string,
  bypassCache = false,
  dependenciesOnly = false,
): Promise<ModuleGraph> => {
  const entry = normalize(modulePath)
  const cacheKey =
    cacheKeyOverride ??
    `${scanCommonJs ? 'commonjs' : 'module'}:${FileSystem.toUri(entry)}:${virtualFilePath ? FileSystem.toUri(normalize(virtualFilePath)) : ''}`
  const cached = bypassCache ? undefined : cache.get(cacheKey)
  if (cached) {
    const entrySource = await FileSystem.readFile(cached.graph.entry)
    if (cached.entrySource === entrySource) {
      return cached.graph
    }
  }
  const dependencyGraph =
    virtualFilePath && !scanCommonJs
      ? await loadModule(
          modulePath,
          false,
          undefined,
          `config-dependencies:${FileSystem.toUri(entry)}`,
          true,
          resolutionRoot,
          bypassCache,
          true,
        )
      : undefined
  if (shouldRestore && !bypassCache) {
    const restored = await restoreModuleGraph(cacheKey, entry)
    if (restored) {
      const graph = dependencyGraph
        ? {
            ...restored,
            deferredFiles: {
              ...dependencyGraph.deferredFiles,
              ...restored.deferredFiles,
            },
            files: { ...dependencyGraph.files, ...restored.files },
            lazyModules: {
              ...dependencyGraph.lazyModules,
              ...restored.lazyModules,
            },
            modules: { ...dependencyGraph.modules, ...restored.modules },
            resolutions: {
              ...dependencyGraph.resolutions,
              ...restored.resolutions,
            },
          }
        : restored
      const entrySource = await FileSystem.readFile(entry)
      cache.set(cacheKey, { entrySource, graph })
      return graph
    }
  }
  const entrySource = await FileSystem.readFile(entry)
  clearResolutionCaches()
  const deferredFiles: Record<string, 'base64' | 'utf8'> = {
    ...dependencyGraph?.deferredFiles,
  }
  const files: Record<string, VirtualFile> = { ...dependencyGraph?.files }
  const lazyModules: Record<string, string> = {
    ...dependencyGraph?.lazyModules,
  }
  const modules: Record<string, string> = { ...dependencyGraph?.modules }
  let moduleCount = Object.keys(modules).length
  const moduleSources: Record<string, string> = {}
  const resolutions: Record<string, string> = {
    ...dependencyGraph?.resolutions,
  }
  const preloadedDependencies: Array<{
    path: string
    specifier: string
  }> = []
  const pendingVisits = new Map<string, Promise<void>>()
  const matchedCompatibility = new Map<string, MatchedCompatibility>()
  let totalBytes = [
    ...Object.values(files),
    ...Object.values(lazyModules),
    ...Object.values(modules),
  ].reduce(
    (total, source) =>
      total + (typeof source === 'string' ? source : source.content).length,
    0,
  )
  const getResolutionRoot = (path: string): string | undefined =>
    resolutionRoot && isWithinDirectory(resolutionRoot, normalize(path))
      ? resolutionRoot
      : undefined

  const visitModule = async (
    path: string,
    knownSource?: string,
  ): Promise<void> => {
    if (Object.hasOwn(modules, path)) {
      return
    }
    if (moduleCount >= maxModuleCount) {
      throw new Error(
        `ESLint config exceeds the ${maxModuleCount} module limit`,
      )
    }
    // Reserve before asynchronous reads so concurrent visits share the limit.
    moduleCount++
    const preloadedSource = files[path]
    if (preloadedSource && typeof preloadedSource !== 'string') {
      throw new Error(`Cannot evaluate binary module: ${path}`)
    }
    const source =
      knownSource ??
      lazyModules[path] ??
      preloadedSource ??
      (await FileSystem.readFile(path))
    totalBytes += source.length
    if (totalBytes > maxTotalBytes) {
      throw new Error('ESLint config exceeds the 64 MB module limit')
    }
    const analysis = await transpile(path, source, scanCommonJs)
    const {
      dynamicRequirePatterns,
      fileSpecifiers,
      source: transformed,
      usesGlobSync,
      usesLazyLoadingRuleMap,
      usesReaddirSync,
    } = analysis
    delete lazyModules[path]
    const compatibility = await matchCompatibility(
      path,
      getResolutionRoot(path),
    )
    if (compatibility) {
      matchedCompatibility.set(compatibility.packageDirectory, compatibility)
    }
    const dependencies = [
      ...analysis.dependencies,
      ...(
        compatibility?.rule.additionalDependencies[
          compatibility.relativePath
        ] ?? []
      ).map((specifier) => ({ optional: false, specifier })),
    ]
    delete files[path]
    moduleSources[path] = source
    modules[path] = transformed
    for (const specifier of fileSpecifiers) {
      const filePath = specifier.startsWith('/')
        ? normalize(specifier)
        : join(dirname(path), specifier)
      if (
        Object.hasOwn(files, filePath) ||
        !(await isFile(filePath, getResolutionRoot(filePath)))
      ) {
        continue
      }
      const content = await FileSystem.readFile(filePath)
      totalBytes += content.length
      if (totalBytes > maxTotalBytes) {
        throw new Error('ESLint config exceeds the 64 MB file limit')
      }
      files[filePath] = content
    }
    await Promise.all(
      dependencies.map(async ({ optional, specifier }) => {
        const adapter = compatibility?.rule.moduleSubstitutions[specifier]
        if (adapter) {
          resolutions[`${path}\0${specifier}`] = `compat:${adapter}`
          return
        }
        const resolved = await resolveModule(
          path,
          specifier,
          getResolutionRoot(path),
        )
        if (!resolved) {
          if (optional) {
            return
          }
          throw new Error(`Cannot resolve module '${specifier}' from ${path}`)
        }
        resolutions[`${path}\0${specifier}`] = resolved
        if (!resolved.startsWith('node:')) {
          await visit(resolved)
        }
      }),
    )
    for (const pattern of dynamicRequirePatterns) {
      await visitDynamicRequireFiles(path, pattern)
    }
    if (!usesGlobSync && !usesLazyLoadingRuleMap && !usesReaddirSync) {
      return
    }
    const directory = dirname(path)
    if (scanCommonJs) {
      await preloadVirtualFiles(directory, new Set(), lazyModules)
    } else if (usesGlobSync) {
      await visitDirectoryFiles(directory)
    } else {
      await visitDirectory(directory)
    }
  }

  const visit = (path: string, knownSource?: string): Promise<void> => {
    if (Object.hasOwn(modules, path)) {
      return Promise.resolve()
    }
    const pending = pendingVisits.get(path)
    if (pending) {
      return pending
    }
    const promise = visitModule(path, knownSource)
    pendingVisits.set(path, promise)
    return promise
  }

  const visitDirectory = async (directory: string): Promise<void> => {
    const entries = await FileSystem.readDirWithFileTypes(directory)
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory) {
        await visitDirectory(path)
      } else if (
        entry.isFile &&
        !path.endsWith('.d.ts') &&
        extensions.some((extension) => extension && path.endsWith(extension))
      ) {
        await visit(path)
      }
    }
  }

  const visitDynamicRequireFiles = async (
    path: string,
    { prefix, suffix }: DynamicRequirePattern,
  ): Promise<void> => {
    const separatorIndex = prefix.lastIndexOf('/')
    const directory = join(dirname(path), prefix.slice(0, separatorIndex))
    const namePrefix = prefix.slice(separatorIndex + 1)
    const entries = await FileSystem.readDirWithFileTypes(directory)
    for (const entry of entries) {
      const filePath = join(directory, entry.name)
      if (
        filePath !== path &&
        entry.isFile &&
        entry.name.startsWith(namePrefix) &&
        entry.name.endsWith(suffix) &&
        entry.name.length > namePrefix.length + suffix.length &&
        !entry.name.endsWith('.d.ts') &&
        extensions.some(
          (extension) => extension && entry.name.endsWith(extension),
        )
      ) {
        await visit(filePath)
      }
    }
  }

  const visitDirectoryFiles = async (directory: string): Promise<void> => {
    const entries = await FileSystem.readDirWithFileTypes(directory)
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (
        entry.isFile &&
        !path.endsWith('.d.ts') &&
        extensions.some((extension) => extension && path.endsWith(extension))
      ) {
        await visit(path)
      }
    }
  }

  const preloadVirtualFiles = async (
    directory: string,
    ignoredDirectories: ReadonlySet<string>,
    target: Record<string, VirtualFile> = files,
  ): Promise<void> => {
    const entries = await FileSystem.readDirWithFileTypes(directory)
    await Promise.all(
      entries.map(async (entry) => {
        const path = join(directory, entry.name)
        if (entry.isDirectory) {
          if (!ignoredDirectories.has(entry.name)) {
            await preloadVirtualFiles(path, ignoredDirectories, target)
          }
          return
        }
        if (
          !entry.isFile ||
          virtualFileExtensions.every(
            (extension) => !path.endsWith(extension),
          ) ||
          Object.hasOwn(modules, path) ||
          Object.hasOwn(target, path)
        ) {
          return
        }
        if (
          Object.keys(modules).length +
            Object.keys(lazyModules).length +
            Object.keys(files).length >=
          maxModuleCount
        ) {
          throw new Error(
            `ESLint config exceeds the ${maxModuleCount} file limit`,
          )
        }
        const source = await FileSystem.readFile(path)
        totalBytes += source.length
        if (totalBytes > maxTotalBytes) {
          throw new Error('ESLint config exceeds the 64 MB file limit')
        }
        target[path] =
          target === lazyModules
            ? (rewriteTypeScriptImportStar(path, source) ?? source)
            : source
        if (target === lazyModules && scanCommonJs && !path.endsWith('.json')) {
          for (const specifier of getCommonJsSpecifiers(source)) {
            if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
              preloadedDependencies.push({ path, specifier })
            }
          }
        }
      }),
    )
  }

  const preloadCspellFile = async (path: string): Promise<void> => {
    if (Object.hasOwn(lazyModules, path) || Object.hasOwn(files, path)) {
      return
    }
    const isJavaScriptModule = ['.cjs', '.js', '.mjs'].some((extension) =>
      path.endsWith(extension),
    )
    if (isJavaScriptModule && Object.hasOwn(modules, path)) {
      return
    }
    if (
      Object.keys(modules).length +
        Object.keys(lazyModules).length +
        Object.keys(files).length >=
      maxModuleCount
    ) {
      throw new Error(`ESLint config exceeds the ${maxModuleCount} file limit`)
    }
    if (isJavaScriptModule) {
      await visit(path)
      return
    }
    if (
      cspellBinaryFileExtensions.some((extension) => path.endsWith(extension))
    ) {
      const content = await FileSystem.readFileAsBase64(path)
      const byteLength = Math.floor((content.length * 3) / 4)
      totalBytes += byteLength
      files[path] = { content, encoding: 'base64' }
    } else {
      const content = await FileSystem.readFile(path)
      totalBytes += content.length
      files[path] = content
    }
    if (totalBytes > maxTotalBytes) {
      throw new Error('ESLint config exceeds the 64 MB file limit')
    }
  }

  const preloadCspellDirectory = async (
    directory: string,
    ignoredDirectories: ReadonlySet<string>,
    deferContents: boolean,
  ): Promise<void> => {
    const entries = await FileSystem.readDirWithFileTypes(directory)
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isDirectory) {
        if (!ignoredDirectories.has(entry.name)) {
          await preloadCspellDirectory(path, ignoredDirectories, deferContents)
        }
      } else if (
        entry.isFile &&
        (deferContents ||
          entry.name === 'package.json' ||
          [...cspellVirtualFileExtensions, '.gz'].some((extension) =>
            entry.name.endsWith(extension),
          ))
      ) {
        // Keep package/config entry points synchronously readable. CSpell reads
        // imported data and selected dictionaries through fs.promises.
        const isMetadata =
          entry.name === 'package.json' ||
          entry.name.startsWith('cspell') ||
          ['.js', '.cjs', '.mjs'].some((extension) => path.endsWith(extension))
        if (
          deferContents &&
          !isMetadata &&
          !Object.hasOwn(files, path) &&
          !Object.hasOwn(modules, path)
        ) {
          if (Object.keys(deferredFiles).length >= maxModuleCount) {
            throw new Error(
              `CSpell assets exceed the ${maxModuleCount} file limit`,
            )
          }
          deferredFiles[path] = cspellBinaryFileExtensions.some((extension) =>
            path.endsWith(extension),
          )
            ? 'base64'
            : 'utf8'
        } else {
          await preloadCspellFile(path)
        }
      }
    }
  }

  const preloadCspellAssets = async (
    compatibility: MatchedCompatibility,
    workspaceDirectory: string,
  ): Promise<void> => {
    const nodeModulesMarker = '/node_modules/'
    const nodeModulesIndex =
      compatibility.packageDirectory.lastIndexOf(nodeModulesMarker)
    const nodeModulesDirectory = compatibility.packageDirectory.slice(
      0,
      nodeModulesIndex + nodeModulesMarker.length - 1,
    )
    const assetDirectory = join(
      nodeModulesDirectory,
      compatibility.rule.assetPackage,
    )
    const manifest = await readPackageJson(assetDirectory, resolutionRoot)
    const packageNames = Object.keys(manifest?.dependencies ?? {}).filter(
      (name) => {
        const prefix = compatibility.rule.assetPackageDependencyPattern.replace(
          /\*$/,
          '',
        )
        return name.startsWith(prefix)
      },
    )
    await preloadCspellDirectory(assetDirectory, new Set(), true)
    const defaultConfigPath = join(assetDirectory, 'cspell-default.config.js')
    for (const packageName of packageNames) {
      const packageDirectory = join(nodeModulesDirectory, packageName)
      if (!(await isDirectory(packageDirectory, resolutionRoot))) {
        continue
      }
      await preloadCspellDirectory(packageDirectory, new Set(), true)
      const configSpecifier = `${packageName}/cspell-ext.json`
      const configPath = join(packageDirectory, 'cspell-ext.json')
      if (!(await isFile(configPath, resolutionRoot))) {
        continue
      }

      resolutions[`${defaultConfigPath}\0${packageName}`] = configPath
      resolutions[`${defaultConfigPath}\0${packageName}/cspell`] = configPath
      resolutions[`${defaultConfigPath}\0${configSpecifier}`] = configPath
    }
    await preloadCspellDirectory(
      workspaceDirectory,
      ignoredWorkspaceDirectories,
      false,
    )
  }

  const preloadFile = async (path: string): Promise<void> => {
    if (
      Object.hasOwn(modules, path) ||
      Object.hasOwn(files, path) ||
      !(await isFile(path, getResolutionRoot(path)))
    ) {
      return
    }
    const source = await FileSystem.readFile(path)
    totalBytes += source.length
    if (totalBytes > maxTotalBytes) {
      throw new Error('ESLint config exceeds the 64 MB file limit')
    }
    files[path] = source
  }

  const preloadDocumentDependencies = async (path: string): Promise<void> => {
    const source = files[path]
    const isJavaScriptLike = [
      '.cjs',
      '.cts',
      '.js',
      '.jsx',
      '.mjs',
      '.mts',
      '.ts',
      '.tsx',
    ].some((extension) => path.endsWith(extension))
    if (typeof source !== 'string' || !isJavaScriptLike) {
      return
    }
    const { dependencies } = await analyzeDocumentDependencies(path, source)
    for (const { specifier } of dependencies) {
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
        continue
      }
      const resolved = await resolveModule(
        path,
        specifier,
        getResolutionRoot(path),
      )
      if (resolved && !resolved.startsWith('node:')) {
        await preloadFile(resolved)
      }
    }
  }

  const resolveTypeScriptConfigPath = async (
    directory: string,
    specifier: string,
  ): Promise<string | undefined> => {
    if (!specifier.startsWith('.') && !specifier.startsWith('/')) {
      return undefined
    }
    const candidate = specifier.startsWith('/')
      ? normalize(specifier)
      : join(directory, specifier)
    const candidateRoot = getResolutionRoot(candidate)
    if (await isFile(candidate, candidateRoot)) {
      return candidate
    }
    if (await isDirectory(candidate, candidateRoot)) {
      const index = join(candidate, 'tsconfig.json')
      return (await isFile(index, candidateRoot)) ? index : undefined
    }
    const jsonCandidate = `${candidate}.json`
    return (await isFile(jsonCandidate, getResolutionRoot(jsonCandidate)))
      ? jsonCandidate
      : undefined
  }

  const preloadedTypeScriptConfigs = new Set<string>()
  const preloadTypeScriptConfig = async (
    configPath: string,
    projectDirectory: string,
  ): Promise<void> => {
    if (preloadedTypeScriptConfigs.has(configPath)) {
      return
    }
    preloadedTypeScriptConfigs.add(configPath)
    await preloadFile(configPath)
    const source = files[configPath]
    if (typeof source !== 'string') {
      return
    }
    const configDirectory = dirname(configPath)
    const { extendsPaths, filePaths, referencePaths } =
      getTypeScriptConfigPaths(source)
    for (const specifier of extendsPaths) {
      const extendedConfig = await resolveTypeScriptConfigPath(
        configDirectory,
        specifier,
      )
      if (extendedConfig) {
        await preloadTypeScriptConfig(extendedConfig, projectDirectory)
      }
    }
    for (const specifier of referencePaths) {
      const referencedConfig = await resolveTypeScriptConfigPath(
        configDirectory,
        specifier,
      )
      if (referencedConfig) {
        await preloadTypeScriptConfig(
          referencedConfig,
          dirname(referencedConfig),
        )
      }
    }
    for (const specifier of filePaths) {
      const path = join(configDirectory, specifier)
      const wildcardIndex = path.search(/[?*[\]{}]/)
      if (wildcardIndex === -1) {
        if (await isDirectory(path, getResolutionRoot(path))) {
          if (!isWithinDirectory(projectDirectory, path)) {
            await preloadVirtualFiles(path, ignoredWorkspaceDirectories)
          }
        } else {
          await preloadFile(path)
        }
        continue
      }
      const prefix = path.slice(0, wildcardIndex)
      const directory = prefix.endsWith('/')
        ? prefix.slice(0, -1)
        : dirname(prefix)
      if (
        directory &&
        !isWithinDirectory(projectDirectory, directory) &&
        (await isDirectory(directory, getResolutionRoot(directory)))
      ) {
        await preloadVirtualFiles(directory, ignoredWorkspaceDirectories)
      }
    }
  }

  await visit(entry, entrySource)
  const workspaceDirectory = dirname(entry)
  for (const compatibility of matchedCompatibility.values()) {
    await preloadCspellAssets(compatibility, workspaceDirectory)
  }
  const virtualFileDirectory = virtualFilePath
    ? await findTypeScriptProjectDirectory(workspaceDirectory, virtualFilePath)
    : workspaceDirectory
  if (virtualFilePath) {
    const normalizedVirtualFilePath = normalize(virtualFilePath)
    await preloadFile(normalizedVirtualFilePath)
    await preloadDocumentDependencies(normalizedVirtualFilePath)
  } else if (!dependenciesOnly) {
    await preloadVirtualFiles(
      virtualFileDirectory,
      ignoredWorkspaceDirectories,
      scanCommonJs ? lazyModules : files,
    )
  }
  const typeScriptConfigPath = join(virtualFileDirectory, 'tsconfig.json')
  if (
    !dependenciesOnly &&
    (await isFile(typeScriptConfigPath, resolutionRoot))
  ) {
    await preloadTypeScriptConfig(typeScriptConfigPath, virtualFileDirectory)
  }
  for (const { path, specifier } of preloadedDependencies) {
    const resolved = await resolveModule(path, specifier, resolutionRoot)
    if (!resolved) {
      continue
    }
    resolutions[`${path}\0${specifier}`] = resolved
    if (!resolved.startsWith('node:')) {
      await visit(resolved)
    }
  }
  const typeScriptLibDirectories = new Set(
    Object.keys(modules)
      .filter((path) => path.includes('/node_modules/typescript/lib/'))
      .map(dirname),
  )
  for (const directory of typeScriptLibDirectories) {
    await preloadFile(join(directory, 'typesMap.json'))
  }
  const packageDirectories = new Set<string>()
  for (const path of [...Object.keys(modules), ...Object.keys(lazyModules)]) {
    const marker = '/node_modules/'
    const markerIndex = path.lastIndexOf(marker)
    if (markerIndex === -1) {
      continue
    }
    const packagePath = path.slice(markerIndex + marker.length)
    const parts = packagePath.split('/')
    const packagePartCount = packagePath.startsWith('@') ? 2 : 1
    packageDirectories.add(
      `${path.slice(0, markerIndex + marker.length)}${parts
        .slice(0, packagePartCount)
        .join('/')}`,
    )
  }
  for (const directory of packageDirectories) {
    const manifestPath = join(directory, 'package.json')
    if (
      Object.hasOwn(modules, manifestPath) ||
      Object.hasOwn(files, manifestPath) ||
      !(await isFile(manifestPath, getResolutionRoot(manifestPath)))
    ) {
      continue
    }
    const source = await FileSystem.readFile(manifestPath)
    totalBytes += source.length
    if (totalBytes > maxTotalBytes) {
      throw new Error('ESLint config exceeds the 64 MB file limit')
    }
    files[manifestPath] = source
  }
  const graph = {
    deferredFiles,
    entry,
    files,
    id: `${cacheKey}:${graphIdState.next++}`,
    lazyModules,
    modules,
    resolutions,
  }
  if (!bypassCache) {
    cache.set(cacheKey, { entrySource, graph })
    const withoutSharedEntries = <T>(
      values: Readonly<Record<string, T>>,
      shared: Readonly<Record<string, T>> = {},
    ): Record<string, T> =>
      Object.fromEntries(
        Object.entries(values).filter(
          ([path]) => path === entry || !Object.hasOwn(shared, path),
        ),
      )
    await ModuleGraphCache.save(cacheKey, {
      deferredFiles,
      entry,
      files: withoutSharedEntries(files, dependencyGraph?.files),
      lazyModules: withoutSharedEntries(
        lazyModules,
        dependencyGraph?.lazyModules,
      ),
      modules: withoutSharedEntries(modules, dependencyGraph?.modules),
      moduleSources: { ...moduleSources, [entry]: entrySource },
      resolutions: withoutSharedEntries(
        resolutions,
        dependencyGraph?.resolutions,
      ),
    })
  }
  return graph
}
/* eslint-enable sonarjs/cognitive-complexity */

export function loadEslintConfig(
  modulePath: string,
  filePath: string | undefined,
  captureStats: true,
): Promise<ModuleResolutionTrace>
export function loadEslintConfig(
  modulePath: string,
  filePath?: string,
  captureStats?: false,
): Promise<ModuleGraph>
export function loadEslintConfig(
  modulePath: string,
  filePath?: string,
  captureStats = false,
  bypassCache = false,
): Promise<ModuleGraph | ModuleResolutionTrace> {
  const load = (): Promise<ModuleGraph> =>
    loadModule(
      modulePath,
      false,
      filePath,
      undefined,
      true,
      dirname(modulePath),
      captureStats || bypassCache,
    )
  return captureStats ? captureResolution(load) : load()
}

const loadEslintModuleGraph = async (
  filePath: string,
  projectPath?: string,
  bypassCache = false,
): Promise<ModuleGraph> => {
  const resolutionRoot = projectPath
    ? dirname(normalize(projectPath))
    : undefined
  const cacheKey = `commonjs-project:${FileSystem.toUri(normalize(projectPath ?? filePath))}`
  const cached = bypassCache ? undefined : cache.get(cacheKey)
  if (cached) {
    const entrySource = await FileSystem.readFile(cached.graph.entry)
    if (cached.entrySource === entrySource) {
      return cached.graph
    }
  }
  if (!bypassCache) {
    const restored = await restoreModuleGraph(cacheKey)
    if (restored) {
      return restored
    }
  }
  const entry = await resolveModule(filePath, 'eslint', resolutionRoot)
  if (!entry) {
    throw new Error(
      `Cannot find ESLint in project node_modules for ${filePath}`,
    )
  }
  return loadModule(
    entry,
    true,
    undefined,
    cacheKey,
    false,
    resolutionRoot,
    bypassCache,
  )
}

export function loadEslintModule(
  filePath: string,
  projectPath: string | undefined,
  captureStats: true,
): Promise<ModuleResolutionTrace>
export function loadEslintModule(
  filePath: string,
  projectPath?: string,
  captureStats?: false,
): Promise<ModuleGraph>
export function loadEslintModule(
  filePath: string,
  projectPath?: string,
  captureStats = false,
  bypassCache = false,
): Promise<ModuleGraph | ModuleResolutionTrace> {
  const load = (): Promise<ModuleGraph> =>
    loadEslintModuleGraph(filePath, projectPath, captureStats || bypassCache)
  return captureStats ? captureResolution(load) : load()
}
