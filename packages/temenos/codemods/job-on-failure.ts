import { type Hint, hintsFor, isTest, some } from './_hints'

/**
 * 1.8.0: `job(name, handler, { onFailure })` runs once when a job's last try fails (ADR-137); from
 * 1.10.0 also when the queue fails it without running it, such as a BullMQ job whose worker died
 * twice (ADR-142). Points out jobs that catch their own errors to record a failure, and crons that
 * look for stuck jobs.
 */
// a job whose handler is written in place and catches errors in it (never past the next job, cron
// or export, so the hint stays on the job it is about)
const JOB_THAT_CATCHES =
  /\bjob\(\s*['"`][^'"`]+['"`]\s*,\s*(?:async\s*)?(?:function\b[^{]*|(?:\([^)]*\)|\w+)\s*=>\s*)\{(?:(?!\b(?:job|cron)\(|\bexport\b)[\s\S]){0,2000}?(?:\bcatch\s*[({]|\.catch\()/g
// the cron's name or the code shortly after it mentions stuck jobs
// (never past the next cron( or job(, so the hint stays on the cron it is about)
const STUCK_CRON = /\bcron\((?:(?!\b(?:cron|job)\()[\s\S]){0,1500}?(?:stuck|stall|orphan)/gi

export default {
  id: 'job-on-failure',
  since: '1.8.0',
  summary: 'job(name, handler, { onFailure }) runs once when a job fails for good',
  hints(file: string, source: string) {
    if (isTest(file) || !/\b(?:job|cron)\(/.test(source)) return undefined
    const out: Hint[] = []
    if (!source.includes('onFailure'))
      out.push(
        ...hintsFor(
          source,
          JOB_THAT_CATCHES,
          'this job catches errors in its handler: if that is to record a failure, onFailure (third argument of job()) runs once after the last try fails, and also when the queue gives up on a job whose worker died',
        ),
      )
    out.push(
      ...hintsFor(
        source,
        STUCK_CRON,
        "this cron looks for stuck jobs: a job's onFailure now also runs when the queue fails it without running it (a worker that died twice), so the cron may only be a backstop",
      ),
    )
    return some(out)
  },
}
