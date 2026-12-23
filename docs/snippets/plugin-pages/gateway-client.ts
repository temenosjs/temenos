// #region client
import { treaty } from '@elysiajs/eden'
import type { App as CatalogApp } from '@library/catalog'
import type { App as LoansApp } from '@library/loans'
import type { SystemApp } from 'temenos/services'

// '/catalog' and '/loans' are the gateway's prefixes
type Library = SystemApp<{ catalog: CatalogApp; loans: LoansApp }>

export const api = treaty<Library>('https://api.library.example')

export const findBook = async (id: string) => {
  const { data: book, error } = await api.catalog.books({ id }).get()
  return error ? null : book
}
// #endregion client
