// #region client
// another program: the key comes from its environment, never from its code
export async function borrow(baseUrl: string, bookId: number) {
  const response = await fetch(`${baseUrl}/loans`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${process.env.LIBRARY_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ bookId }),
  })
  if (!response.ok) throw new Error(`borrow failed: ${response.status} ${await response.text()}`)
  return response.json()
}
// #endregion client
