import { logger } from 'temenos'
import { app } from './app'
import { env } from './config/env'

app.listen(env.PORT, () => logger.info('listening', { port: env.PORT }))
