import { hintsFor, isTest, some } from './_hints'

/**
 * 1.9.0: a status the handler chose always wins (5f957af): a POST that sets 200 answers 200 instead
 * of 201, and a DELETE that sets 200 is no longer turned into 204. Points out handlers that choose
 * 200, so the tests and clients that expect 201 or 204 can be checked.
 */
const SET_200 = /\bset\.status\s*=\s*200\b|\bstatus\(\s*200\s*[,)]/g

export default {
  id: 'status-wins',
  since: '1.9.0',
  summary: 'a status the handler sets now wins over 201 for POST and 204 for DELETE',
  hints(file: string, source: string) {
    if (isTest(file) || !/\.(?:post|delete)\s*\(|\b(?:post|delete|del)\s*:/i.test(source))
      return undefined
    return some(
      hintsFor(
        source,
        SET_200,
        'chooses status 200: since 1.9 a POST answers 200 here instead of 201 (a DELETE 200 instead of 204); check the tests and clients that expect 201 or 204, or drop the line if 201 was right',
      ),
    )
  },
}
