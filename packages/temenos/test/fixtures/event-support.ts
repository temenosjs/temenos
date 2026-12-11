import { requireContext } from '../../src/context'

/** The request id of the running context, for listener tests. */
export const requestIdOf = (): string => requireContext('test').requestId
