import {
  type AuthUser,
  createApp,
  currentUser,
  defineChannel,
  errors,
  ForbiddenException,
  realtime,
  routes,
  t,
} from 'temenos'

// #region auction
// A live auction of rare books: the server holds the truth and checks every bid; each lot is a room
export const bids = defineChannel(
  'bid',
  t.Object({ lotId: t.String(), memberId: t.String(), amount: t.Number() }),
)

export const AuctionError = errors({ BID_TOO_LOW: [409, 'Someone has already bid more'] })

// in a real app this is a table; a Map keeps the example short
const highest = new Map<string, { memberId: string; amount: number }>()

// who may watch and bid on a lot: here every logged-in member, and nobody else. Write your own rule
// (invited bidders, a paid deposit) in this one place
export async function canJoin(user: AuthUser | null, lotId: string): Promise<boolean> {
  return user !== null && lotId.length > 0
}

export const auctionSocket = routes('/auctions').ws('/lots/:lotId', {
  body: t.Object({ amount: t.Number({ minimum: 1 }) }),
  channels: [bids],
  presence: true,
  async open(ws) {
    if (!(await canJoin(currentUser(), ws.data.params.lotId))) {
      ws.close(1008, 'not allowed in this auction')
      return undefined
    }
    await realtime.join(ws.data.params.lotId)
    // a newcomer gets the current state straight away
    return { lotId: ws.data.params.lotId, highest: highest.get(ws.data.params.lotId) ?? null }
  },
  async message(ws, body) {
    const lotId = ws.data.params.lotId
    if (!(await canJoin(currentUser(), lotId))) throw new ForbiddenException('Not your auction')
    const memberId = String(currentUser()?.id)
    // a thrown error goes back to this socket only, as { error: { code: 'BID_TOO_LOW', ... } }
    if (body.amount <= (highest.get(lotId)?.amount ?? 0)) throw AuctionError.BID_TOO_LOW()
    highest.set(lotId, { memberId, amount: body.amount })
    await realtime.publish(bids, { lotId, memberId, amount: body.amount }, { to: { room: lotId } })
  },
})
// #endregion auction

export const app = createApp().use(auctionSocket)
