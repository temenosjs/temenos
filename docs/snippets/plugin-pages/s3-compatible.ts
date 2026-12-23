import { s3 } from '@temenosjs/s3'

const bucket = 'library-files'
const accountId = '0123456789abcdef'

export const plugins = [
  // #region services
  // Cloudflare R2
  s3({ bucket, region: 'auto', endpoint: `https://${accountId}.r2.cloudflarestorage.com` }),
  // DigitalOcean Spaces
  s3({ bucket, region: 'blr1', endpoint: 'https://blr1.digitaloceanspaces.com' }),
  // MinIO on your machine
  s3({ bucket, region: 'us-east-1', endpoint: 'http://localhost:9000' }),
  // #endregion services
]
