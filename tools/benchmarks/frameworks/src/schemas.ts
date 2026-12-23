// What the frameworks without validation of their own check requests with.
import { z } from 'zod'

export const Id = z.object({ id: z.coerce.number() })
export const Loans = z.object({ loans: z.coerce.number() })
export const Page = z.object({ page: z.coerce.number().default(1) })
export const Loan = z.object({ title: z.string().min(1), days: z.int().min(1) })
export const port = Number(process.env.PORT ?? 3000)
