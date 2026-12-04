import * as CommandMap from '../CommandMap/CommandMap.ts'

export const execute = async (
  method: string,
  ...params: readonly unknown[]
) => {
  const fn = CommandMap.getFn(method)
  const result = await fn(...(params as readonly never[]))
  return result
}
