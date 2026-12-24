// NestJS on Express, its default, or on Fastify with ADAPTER=fastify.
import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import fastifyHelmet from '@fastify/helmet'
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis'
import {
  Body,
  type CallHandler,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Injectable,
  Module,
  type NestInterceptor,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  SetMetadata,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common'
import { APP_GUARD, APP_INTERCEPTOR, NestFactory, Reflector } from '@nestjs/core'
import { JwtModule, JwtService } from '@nestjs/jwt'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { SkipThrottle, ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler'
import helmet from 'helmet'
import { LoggerModule } from 'nestjs-pino'
import { finalize } from 'rxjs'
import { bookPage, borrow, findBook } from '../database.js'
import { LoanBody, PageQuery } from '../nest-dto.js'
import { port } from '../schemas.js'
import {
  cachedBook,
  destination,
  jwtKey,
  logOptions,
  measure,
  metricsText,
  RATE_LIMIT,
  redis,
} from './shared.js'

const requestId = (req: { headers: IncomingHttpHeaders }) =>
  (req.headers['x-request-id'] as string | undefined) ?? randomUUID()
const Public = () => SetMetadata('public', true)
type MemberRequest = { headers: { authorization?: string }; method: string; member?: string }

@Injectable()
class LoginGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}
  async canActivate(context: ExecutionContext) {
    if (this.reflector.get('public', context.getHandler())) return true
    const request = context.switchToHttp().getRequest<MemberRequest>()
    try {
      const token = request.headers.authorization?.replace(/^Bearer /, '') ?? ''
      request.member = (await this.jwt.verifyAsync(token)).sub
      return true
    } catch {
      throw new UnauthorizedException()
    }
  }
}

@Injectable()
class MetricsInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const started = performance.now()
    const http = context.switchToHttp()
    const route = `${context.getClass().name}.${context.getHandler().name}`
    return next
      .handle()
      .pipe(
        finalize(() =>
          measure(http.getRequest().method, route, http.getResponse().statusCode, started),
        ),
      )
  }
}

@Injectable()
class LibraryService {
  async book(id: number) {
    const book = await findBook(id)
    if (!book) throw new NotFoundException()
    return book
  }
  async cached(id: number) {
    const book = await cachedBook(id)
    if (!book) throw new NotFoundException()
    return book
  }
  page(page: number) {
    return bookPage(page)
  }
  borrow(member: string, loan: LoanBody) {
    return borrow(member, loan)
  }
}

@SkipThrottle()
@Controller()
class OpenController {
  @Public()
  @Get('hello')
  hello() {
    return { message: 'hello' }
  }
  @Public()
  @Get('metrics')
  metrics() {
    return metricsText()
  }
}

@Controller()
class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Get('me')
  me(@Req() request: MemberRequest) {
    return { id: request.member }
  }
  @Get('books/:id')
  book(@Param('id', ParseIntPipe) id: number) {
    return this.library.book(id)
  }
  @Get('books/:id/cached')
  cached(@Param('id', ParseIntPipe) id: number) {
    return this.library.cached(id)
  }
  @Get('books')
  books(@Query() query: PageQuery) {
    return this.library.page(query.page)
  }
  @Post('loans')
  loan(@Req() request: MemberRequest, @Body() body: LoanBody) {
    return this.library.borrow(request.member as string, body)
  }
}

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        ...logOptions,
        stream: destination,
        genReqId: (req, res) => {
          const id = requestId(req)
          res.setHeader('x-request-id', id)
          return id
        },
      },
    }),
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: RATE_LIMIT.windowMs, limit: RATE_LIMIT.max }],
      storage: new ThrottlerStorageRedisService(redis as never),
    }),
    JwtModule.register({ secret: jwtKey, verifyOptions: { algorithms: ['HS256'] } }),
  ],
  controllers: [OpenController, LibraryController],
  providers: [
    LibraryService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: LoginGuard },
    { provide: APP_INTERCEPTOR, useClass: MetricsInterceptor },
  ],
})
class AppModule {}

const options = { logger: ['error', 'warn'] as ('error' | 'warn')[] }
async function onFastify() {
  const adapter = new FastifyAdapter({ genReqId: requestId })
  adapter.getInstance().addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id)
  })
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, options)
  await app.register(fastifyHelmet as never)
  return app
}
async function onExpress() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, options)
  app.set('etag', false)
  app.use(helmet())
  return app
}
const app = process.env.ADAPTER === 'fastify' ? await onFastify() : await onExpress()
app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }))
await app.listen(port)
