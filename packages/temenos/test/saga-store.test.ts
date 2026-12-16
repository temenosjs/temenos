import { memorySagaStore } from '../src/testing'
import { sagaStoreContract } from '../src/testing/contracts'

sagaStoreContract('memory', () => ({ store: memorySagaStore() }))
