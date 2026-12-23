const ADDRESS = `${document.body.dataset.prefix}/api/env`

/** Reads the environment, or changes it: a text sets a variable, null takes it out of `.env.local`. */
export async function environment(values) {
  let response
  try {
    response = await fetch(
      ADDRESS,
      values && {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ values }),
      },
    )
  } catch {
    throw Object.assign(new Error('tmn dev has stopped.'), { stopped: true })
  }
  const answer = await response.json().catch(() => null)
  if (!response.ok)
    throw Object.assign(new Error(answer?.message ?? `Error ${response.status}`), {
      // what is wrong, by variable
      problems: answer?.problems,
    })
  return answer
}
