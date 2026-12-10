import { testApp } from 'temenos/testing'
import { app, bookFactory, extras, seedBooks, typedClient } from './app'

// every subpath resolved at run time, not just at type time
console.log('rupees(12.5):', extras.rupees)
console.log('localDay:', typeof extras.day)
console.log('seed name:', seedBooks.name)
console.log('factory builds:', JSON.stringify(bookFactory.build({ title: 'X' })))

const routes = (app as unknown as { routes: { method: string; path: string }[] }).routes
await app.handle(new Request('http://localhost/catalogue/'))
console.log('routes:', routes.map((r) => `${r.method} ${r.path}`).join(' | '))

const t = testApp(app)
const res = await t.request('/smoke_books/1')
console.log('public view route answered:', res.status)
console.log('typed client is callable:', typeof typedClient === 'function')
