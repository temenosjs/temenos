# @temenosjs/gcs

Stores Temenos files in a [Google Cloud Storage](https://cloud.google.com/storage) bucket through its JSON API
(no SDK). It implements the `Storage` contract.

## Install

```bash
tmn add gcs
```

```ts
import { gcs } from '@temenosjs/gcs'

export const app = createApp().use(gcs({ bucket: 'library-files' })).use(loanModule)
```

`GCS_CREDENTIALS` is the contents of a service account key file. Without it, on Google Cloud, the workload's own
account is used (reading and writing only: signed links need the key). Options: `bucket`, `publicRead`,
`endpoint` (an emulator). See the [storage guide](https://temenosjs.github.io/temenos/guides/storage).
