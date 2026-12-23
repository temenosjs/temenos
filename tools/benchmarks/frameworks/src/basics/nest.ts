// NestJS on Express, its default, or on Fastify with ADAPTER=fastify.
import 'reflect-metadata'
import {
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseIntPipe,
  Post,
  Query,
  ValidationPipe,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { bookPage, findBook } from '../database.js'
import { LoanBody, LoansQuery, PageQuery } from '../nest-dto.js'
import { port } from '../schemas.js'

@Injectable()
class LibraryService {
  async book(id: number) {
    const book = await findBook(id)
    if (!book) throw new NotFoundException()
    return book
  }
  page(page: number) {
    return bookPage(page)
  }
}

@Controller()
class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Get('hello')
  hello() {
    return { message: 'hello' }
  }
  @Get('members/:id')
  member(@Param('id', ParseIntPipe) id: number, @Query() query: LoansQuery) {
    return { id, loans: query.loans }
  }
  @Post('loans')
  loan(@Body() body: LoanBody) {
    return { id: 1, title: body.title, days: body.days }
  }
  @Get('books/:id')
  book(@Param('id', ParseIntPipe) id: number) {
    return this.library.book(id)
  }
  @Get('books')
  books(@Query() query: PageQuery) {
    return this.library.page(query.page)
  }
}

@Module({ controllers: [LibraryController], providers: [LibraryService] })
class AppModule {}

const options = { logger: ['error', 'warn'] as ('error' | 'warn')[] }
async function onExpress() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, options)
  app.set('etag', false)
  return app
}
const app =
  process.env.ADAPTER === 'fastify'
    ? await NestFactory.create(AppModule, new FastifyAdapter(), options)
    : await onExpress()
app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }))
await app.listen(port)
