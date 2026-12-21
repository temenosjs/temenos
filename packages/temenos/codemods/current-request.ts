import { hintsFor, isTest, some } from './_hints'

/**
 * 1.7.0: `currentRequest()` answers `{ id, ip }` of the request being handled (ADR-134). Points out
 * code that reads the client address or the request id from headers by hand.
 */
const HEADER =
  /\bheaders?\s*(?:\.get\(\s*|\[\s*)['"`](?:x-forwarded-for|x-real-ip|cf-connecting-ip|true-client-ip|x-request-id)['"`]/gi
const REQUEST_IP = /\.requestIP\s*\(/g

export default {
  id: 'current-request',
  since: '1.7.0',
  summary: "currentRequest() from 'temenos' gives the request's id and client ip",
  hints(file: string, source: string) {
    if (isTest(file) || source.includes('currentRequest(')) return undefined
    return some([
      ...hintsFor(
        source,
        HEADER,
        "reads a client-address or request-id header by hand: currentRequest() from 'temenos' gives { id, ip }, and the ip follows security.trustProxy",
      ),
      ...hintsFor(
        source,
        REQUEST_IP,
        "asks the server for the client address: currentRequest()?.ip from 'temenos' gives it, behind a proxy too (security.trustProxy)",
      ),
    ])
  },
}
