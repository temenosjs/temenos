import { expect, it } from 'bun:test'
import * as api from '../../src/index'

// DESIGN §3 is the public API. Adding an export means an ADR; this snapshot makes it deliberate.
it('exports exactly the public API (runtime values)', () => {
  expect(Object.keys(api).sort()).toEqual([
    'BadGatewayException',
    'BadRequestException',
    'ConflictException',
    'ForbiddenException',
    'GatewayTimeoutException',
    'GoneException',
    'HttpException',
    'HttpStatus',
    'HttpVersionNotSupportedException',
    'ImATeapotException',
    'InternalServerErrorException',
    'MethodNotAllowedException',
    'MisdirectedException',
    'NotAcceptableException',
    'NotFoundException',
    'NotImplementedException',
    'PayloadTooLargeException',
    'PreconditionFailedException',
    'RequestTimeoutException',
    'ServiceUnavailableException',
    'UnauthorizedException',
    'UnprocessableEntityException',
    'UnsupportedMediaTypeException',
    'createApp',
    'currentUser',
    'defineEnv',
    'errors',
    'logger',
    'routes',
    't',
  ])
})
