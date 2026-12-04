import { CommandNotFoundError } from '../CommandNotFoundError/CommandNotFoundError.ts'
import * as FileSystem from '../FileSystem/FileSystem.ts'

const log = (message: string): void => {
  // eslint-disable-next-line no-console
  console.info(message)
}

export const getFn = (
  method: string,
): ((...args: readonly never[]) => unknown) => {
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
      return log
    default:
      throw new CommandNotFoundError(method)
  }
}
