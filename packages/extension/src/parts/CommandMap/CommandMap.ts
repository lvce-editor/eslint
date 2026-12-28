import { CommandNotFoundError } from '../CommandNotFoundError/CommandNotFoundError.ts'
import * as EslintOutputChannel from '../EslintOutputChannel/EslintOutputChannel.ts'
import * as FileSystem from '../FileSystem/FileSystem.ts'

export const getFn = (method: string): ((...args: readonly never[]) => unknown) => {
  switch (method) {
    case 'FileSystem.readDirWithFileTypes':
      return FileSystem.readDirWithFileTypes
    case 'FileSystem.readFile':
      return FileSystem.readFile
    case 'FileSystem.readFileAsBase64':
      return FileSystem.readFileAsBase64
    case 'FileSystem.stat':
      return FileSystem.stat
    case 'OutputChannel.log':
      return EslintOutputChannel.log
    default:
      throw new CommandNotFoundError(method)
  }
}
