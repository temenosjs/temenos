# @temenosjs/azure-blob

Stores Temenos files in an [Azure Blob Storage](https://azure.microsoft.com/products/storage/blobs) container through
its REST API (no SDK). It implements the `Storage` contract.

## Install

```bash
tmn add azure-blob
```

```ts
import { azureBlob } from '@temenosjs/azure-blob'

export const app = createApp().use(azureBlob({ container: 'library-files' })).use(loanModule)
```

Set `AZURE_STORAGE_ACCOUNT` and `AZURE_STORAGE_KEY`. The container must exist. `signedUrl` and `presignUpload`
make SAS links (an upload sends `x-ms-blob-type: BlockBlob`). Option `endpoint` for an emulator. See the [storage guide](https://temenosjs.github.io/temenos/guides/storage).
