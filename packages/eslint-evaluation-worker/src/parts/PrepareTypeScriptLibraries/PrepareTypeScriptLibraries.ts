import type ts from 'typescript'

export type ParserOptions = {
  readonly programs?: readonly unknown[]
  readonly project?: boolean | string | readonly string[]
  readonly projectService?:
    | boolean
    | {
        readonly defaultProject?: string
        readonly allowDefaultProject?: readonly string[]
      }
  readonly tsconfigRootDir?: string
}

type DirectoryEntry = {
  readonly isDirectory: boolean
  readonly isFile: boolean
  readonly name: string
}

export interface FileResult extends Request {
  readonly content?: string
  readonly entries?: readonly DirectoryEntry[]
  readonly isDirectory?: boolean
  readonly isFile?: boolean
}

type FileSystemEntries = {
  readonly directories: readonly string[]
  readonly files: readonly string[]
}

export type TypeScriptCompiler = typeof ts & {
  readonly matchFiles: (
    path: string,
    extensions: readonly string[] | undefined,
    excludes: readonly string[] | undefined,
    includes: readonly string[] | undefined,
    useCaseSensitiveFileNames: boolean,
    currentDirectory: string,
    depth: number | undefined,
    entries: (path: string) => FileSystemEntries,
    realpath: (path: string) => string,
  ) => string[]
}

type Project = Pick<ts.ParsedCommandLine, 'fileNames' | 'options'>
type HydrationHost = ts.ParseConfigFileHost & {
  readonly entries: (path: string) => FileSystemEntries
}
import * as Path from '../Path/Path.ts'
import * as Rpc from '../Rpc/Rpc.ts'

type Request = {
  readonly path: string
  readonly kind: 'read' | 'stat' | 'directory'
}

type FileSystem = {
  readonly readFile: (path: string) => string | undefined
  readonly fileExists: (path: string) => boolean
  readonly directoryExists: (path: string) => boolean
  readonly entries: (path: string) => { files: string[]; directories: string[] }
  readonly addFile: (path: string, source: string) => void
  readonly addDirectory: (path: string, entries: readonly DirectoryEntry[]) => void
}

export type ReadFiles = (requests: readonly Request[]) => Promise<readonly FileResult[]>

export const readFiles: ReadFiles = (requests) => Rpc.invoke('ModuleResolution.readTypeScriptFiles', requests)

const getConfiguredProjects = (project: ParserOptions['project']): readonly string[] => {
  if (typeof project === 'string') return [project]
  return Array.isArray(project) ? project : []
}

const addConfiguredProjectPaths = (
  paths: Set<string>,
  parserOptions: ParserOptions,
  root: string,
  host: HydrationHost,
  absolute: (path: string) => string,
): void => {
  const configured = getConfiguredProjects(parserOptions.project)
  const excluded = ['**/node_modules/**', ...configured.filter((value) => value.startsWith('!')).map((value) => value.slice(1))]
  const included = configured.filter((value) => !value.startsWith('!'))
  for (const value of included) {
    const matches = /[?*]/.test(value) ? host.readDirectory(root, ['.json'], excluded, [value]) : [absolute(value)]
    for (const path of matches) paths.add(path)
  }
}

const getProjectPaths = (ts: TypeScriptCompiler, parserOptions: ParserOptions, filePath: string, root: string, host: HydrationHost): Set<string> => {
  const paths = new Set<string>()
  const absolute = (path: string): string => {
    const normalized = path.replaceAll('\\', '/')
    return normalized.startsWith('/') || /^[a-z]:\//i.test(normalized) ? Path.normalize(normalized) : Path.join(root, normalized)
  }
  if (parserOptions.projectService || parserOptions.project === true) {
    const project = ts.findConfigFile(Path.dirname(filePath), (path) => host.fileExists(path))
    if (project) paths.add(project)
    else if (parserOptions.projectService)
      paths.add(
        absolute((typeof parserOptions.projectService === 'object' ? parserOptions.projectService.defaultProject : undefined) ?? 'tsconfig.json'),
      )
  }
  if (parserOptions.projectService) {
    const service = parserOptions.projectService
    if (typeof service === 'object' && (service.defaultProject || service.allowDefaultProject?.length)) {
      paths.add(absolute(service.defaultProject ?? 'tsconfig.json'))
    }
    return paths
  }
  addConfiguredProjectPaths(paths, parserOptions, root, host, absolute)
  return paths
}

const parseProjects = (
  ts: TypeScriptCompiler,
  paths: Set<string>,
  host: HydrationHost,
  projectService: ParserOptions['projectService'],
  filePath: string,
): Project[] => {
  const visited = new Set<string>()
  const projects: Project[] = []
  const visit = (path: string): void => {
    if (visited.has(path)) return
    visited.add(path)
    const parsed = ts.getParsedCommandLineOfConfigFile(path, {}, host)
    if (!parsed) return
    projects.push(parsed)
    if (!projectService) return
    const references = parsed.projectReferences ?? []
    for (const reference of references) visit(ts.resolveProjectReferencePath(reference))
  }
  for (const path of paths) visit(path)
  if (projectService && projects.length === 0)
    projects.push({
      fileNames: [filePath],
      options: { target: ts.ScriptTarget.ESNext },
    })
  return projects
}

const probeProgram = (
  ts: TypeScriptCompiler,
  project: Project,
  host: HydrationHost,
  compilerPath: string,
  text: string,
  filePath: string,
  reachable: Set<string>,
): void => {
  const compilerOptions = project.options
  const compilerHost = ts.createCompilerHost(compilerOptions)
  Object.assign(compilerHost, host, {
    getDefaultLibFileName: () => Path.join(Path.dirname(compilerPath), ts.getDefaultLibFileName(compilerOptions)),
    getDefaultLibLocation: () => Path.dirname(compilerPath),
    getDirectories: (path: string) => host.entries(path).directories,
    getSourceFile: (path: string, languageVersion: Parameters<ts.CompilerHost['getSourceFile']>[1]) => {
      const source = path === filePath ? text : host.readFile(path)
      return source === undefined ? undefined : ts.createSourceFile(path, source, languageVersion)
    },
    realpath: (path: string) => path,
    useCaseSensitiveFileNames: () => true,
  })
  const program = ts.createProgram([...new Set([filePath, ...project.fileNames])], compilerOptions, compilerHost)
  addReachableFiles(ts, program, filePath, reachable)
}

type Resolution = {
  readonly resolvedFileName?: string
  readonly resolvedModule?: { readonly resolvedFileName?: string }
  readonly resolvedTypeReferenceDirective?: { readonly resolvedFileName?: string }
}

type ResolutionCallback = (resolution: Resolution | undefined) => void

type ResolutionProgram = ts.Program & {
  readonly forEachResolvedModule?: (callback: ResolutionCallback, file: ts.SourceFile) => void
  readonly forEachResolvedTypeReferenceDirective?: (callback: ResolutionCallback, file: ts.SourceFile) => void
}

type LegacyResolutions = { readonly forEach: (callback: ResolutionCallback) => void }

// TypeScript before 5.3 stores resolutions on source files.
const getLegacyResolutions = (
  sourceFile: ts.SourceFile,
  key: 'resolvedModules' | 'resolvedTypeReferenceDirectiveNames',
): LegacyResolutions | undefined => (sourceFile as ts.SourceFile & Partial<Record<typeof key, LegacyResolutions>>)[key]

const getResolvedFileName = (resolution: Resolution | undefined): string | undefined =>
  resolution?.resolvedModule?.resolvedFileName ?? resolution?.resolvedTypeReferenceDirective?.resolvedFileName ?? resolution?.resolvedFileName

// Collects the files whose declarations can affect the document's types: the
// document plus everything it transitively imports or references. Package
// declarations outside this set (for example other project files' imports or
// ambient `types` packages) stay probe-only.
const addReachableFiles = (ts: TypeScriptCompiler, program: ResolutionProgram, filePath: string, reachable: Set<string>): void => {
  const pending = [filePath]
  const visited = new Set<string>()
  const add = (path: string | undefined): void => {
    if (path && !visited.has(path)) pending.push(path)
  }
  const addResolution: ResolutionCallback = (resolution) => add(getResolvedFileName(resolution))
  while (pending.length > 0) {
    const path = pending.pop()!
    if (visited.has(path)) continue
    visited.add(path)
    reachable.add(path)
    const sourceFile = program.getSourceFile(path)
    if (!sourceFile) continue
    for (const reference of sourceFile.referencedFiles) add(ts.resolveTripleslashReference(reference.fileName, sourceFile.fileName))
    if (program.forEachResolvedModule) program.forEachResolvedModule(addResolution, sourceFile)
    else getLegacyResolutions(sourceFile, 'resolvedModules')?.forEach(addResolution)
    if (program.forEachResolvedTypeReferenceDirective) program.forEachResolvedTypeReferenceDirective(addResolution, sourceFile)
    else getLegacyResolutions(sourceFile, 'resolvedTypeReferenceDirectiveNames')?.forEach(addResolution)
  }
}

const createHydration = (ts: TypeScriptCompiler, fs: FileSystem, root: string) => {
  const completed = new Set<string>()
  const stats = new Map<string, { isFile: boolean; isDirectory: boolean }>()
  const staged = new Map<string, string>()
  let totalBytes = 0
  const requests = new Map<string, Request>()
  const used = new Set<string>()
  const request = (path: string, kind: Request['kind']): void => {
    const key = `${kind}\0${path}`
    if (!completed.has(key)) requests.set(key, { kind, path })
  }
  const entries = (path: string) => {
    request(path, 'directory')
    return fs.entries(path)
  }
  const host = {
    directoryExists: (path: string): boolean => {
      if (fs.directoryExists(path)) return true
      request(path, 'stat')
      return stats.get(path)?.isDirectory ?? false
    },
    entries,
    fileExists: (path: string): boolean => {
      if (staged.has(path) || fs.fileExists(path)) return true
      request(path, 'stat')
      return stats.get(path)?.isFile ?? false
    },
    getCurrentDirectory: () => root,
    onUnRecoverableConfigFileDiagnostic: () => {},
    readDirectory: (
      path: string,
      extensions?: readonly string[],
      excludes?: readonly string[],
      includes?: readonly string[],
      depth?: number,
    ): string[] => ts.matchFiles(path, extensions, excludes, includes, true, root, depth, entries, (value: string) => value),
    readFile: (path: string): string | undefined => {
      const source = staged.get(path) ?? fs.readFile(path)
      if (source !== undefined) {
        used.add(path)
        return source
      }
      request(path, 'read')
      return undefined
    },
    useCaseSensitiveFileNames: true,
  }
  return {
    begin: () => {
      requests.clear()
      used.clear()
    },
    commit: (reachable: ReadonlySet<string>) => {
      for (const path of used) {
        // Ambient/package declarations read by the probe are temporary unless the
        // document reaches them through imports or references. Loading every
        // dependency changes the parser's existing graph and retains its ASTs.
        // Project documents must survive for their reference-lib directives.
        if (
          path.includes('/node_modules/') &&
          !reachable.has(path) &&
          !path.endsWith('.json') &&
          !/\/typescript\/lib\/lib[^/]*\.d\.ts$/.test(path) &&
          !path.includes('/node_modules/@typescript/lib-')
        )
          continue
        const source = staged.get(path)
        if (source !== undefined) fs.addFile(path, source)
      }
    },
    host,
    pending: () => requests.size > 0,
    read: async (load: ReadFiles): Promise<void> => {
      const results = await load(requests.values().toArray())
      for (const result of results) {
        completed.add(`${result.kind}\0${result.path}`)
        stats.set(result.path, {
          isDirectory: result.isDirectory ?? false,
          isFile: result.isFile ?? false,
        })
        if (typeof result.content === 'string') {
          totalBytes += result.content.length
          if (totalBytes > 64 * 1024 * 1024) throw new Error('TypeScript files exceed the 64 MB file limit')
          staged.set(result.path, result.content)
        }
        if (result.entries) fs.addDirectory(result.path, result.entries)
      }
    },
  }
}

// Discover files using the project's own compiler without touching the parser's
// caches. Each pass has a fresh Program. Probe-only package inputs are released.
export const prepareTypeScriptLibraries = async (
  ts: TypeScriptCompiler,
  fs: FileSystem,
  compilerPath: string,
  text: string,
  filePath: string,
  baseDirectory: string,
  parserOptions: ParserOptions,
  load: ReadFiles = readFiles,
): Promise<void> => {
  if (!parserOptions.project && !parserOptions.projectService) return
  if (parserOptions.programs?.length && !parserOptions.projectService) return
  const root = Path.normalize(parserOptions.tsconfigRootDir ?? baseDirectory)
  const documentPath = Path.normalize(filePath)
  const hydration = createHydration(ts, fs, root)
  for (let pass = 0; pass < 128; pass++) {
    hydration.begin()
    const paths = getProjectPaths(ts, parserOptions, documentPath, root, hydration.host)
    const projects = parseProjects(ts, paths, hydration.host, parserOptions.projectService, documentPath)
    const reachable = new Set<string>()
    if (!hydration.pending()) {
      for (const project of projects) probeProgram(ts, project, hydration.host, compilerPath, text, documentPath, reachable)
    }
    if (!hydration.pending()) {
      hydration.commit(reachable)
      return
    }
    await hydration.read(load)
  }
  throw new Error('TypeScript filesystem preparation did not converge')
}
