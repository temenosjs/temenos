import { HttpException, type HttpExceptionOptions } from './http-exception'
import { HttpStatus } from './http-status'

// Each class: default message = the status's reason phrase, default code = the class name in UPPER_SNAKE_CASE.

/** HTTP 400. `code` defaults to `BAD_REQUEST`. */
export class BadRequestException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.BAD_REQUEST, { code: 'BAD_REQUEST', ...options })
  }
}

/** HTTP 401. `code` defaults to `UNAUTHORIZED`. */
export class UnauthorizedException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.UNAUTHORIZED, { code: 'UNAUTHORIZED', ...options })
  }
}

/** HTTP 403. `code` defaults to `FORBIDDEN`. */
export class ForbiddenException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.FORBIDDEN, { code: 'FORBIDDEN', ...options })
  }
}

/** HTTP 404. `code` defaults to `NOT_FOUND`. */
export class NotFoundException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.NOT_FOUND, { code: 'NOT_FOUND', ...options })
  }
}

/** HTTP 405. `code` defaults to `METHOD_NOT_ALLOWED`. */
export class MethodNotAllowedException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.METHOD_NOT_ALLOWED, { code: 'METHOD_NOT_ALLOWED', ...options })
  }
}

/** HTTP 406. `code` defaults to `NOT_ACCEPTABLE`. */
export class NotAcceptableException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.NOT_ACCEPTABLE, { code: 'NOT_ACCEPTABLE', ...options })
  }
}

/** HTTP 408. `code` defaults to `REQUEST_TIMEOUT`. */
export class RequestTimeoutException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.REQUEST_TIMEOUT, { code: 'REQUEST_TIMEOUT', ...options })
  }
}

/** HTTP 409. `code` defaults to `CONFLICT`. */
export class ConflictException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.CONFLICT, { code: 'CONFLICT', ...options })
  }
}

/** HTTP 410. `code` defaults to `GONE`. */
export class GoneException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.GONE, { code: 'GONE', ...options })
  }
}

/** HTTP 412. `code` defaults to `PRECONDITION_FAILED`. */
export class PreconditionFailedException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.PRECONDITION_FAILED, { code: 'PRECONDITION_FAILED', ...options })
  }
}

/** HTTP 413. `code` defaults to `PAYLOAD_TOO_LARGE`. */
export class PayloadTooLargeException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.PAYLOAD_TOO_LARGE, { code: 'PAYLOAD_TOO_LARGE', ...options })
  }
}

/** HTTP 415. `code` defaults to `UNSUPPORTED_MEDIA_TYPE`. */
export class UnsupportedMediaTypeException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.UNSUPPORTED_MEDIA_TYPE, {
      code: 'UNSUPPORTED_MEDIA_TYPE',
      ...options,
    })
  }
}

/** HTTP 418. `code` defaults to `IM_A_TEAPOT`. */
export class ImATeapotException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.IM_A_TEAPOT, { code: 'IM_A_TEAPOT', ...options })
  }
}

/** HTTP 421. `code` defaults to `MISDIRECTED`. */
export class MisdirectedException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.MISDIRECTED, { code: 'MISDIRECTED', ...options })
  }
}

/** HTTP 422. `code` defaults to `UNPROCESSABLE_ENTITY`. */
export class UnprocessableEntityException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.UNPROCESSABLE_ENTITY, { code: 'UNPROCESSABLE_ENTITY', ...options })
  }
}

/** HTTP 500. `code` defaults to `INTERNAL_SERVER_ERROR`. */
export class InternalServerErrorException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.INTERNAL_SERVER_ERROR, { code: 'INTERNAL_SERVER_ERROR', ...options })
  }
}

/** HTTP 501. `code` defaults to `NOT_IMPLEMENTED`. */
export class NotImplementedException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.NOT_IMPLEMENTED, { code: 'NOT_IMPLEMENTED', ...options })
  }
}

/** HTTP 502. `code` defaults to `BAD_GATEWAY`. */
export class BadGatewayException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.BAD_GATEWAY, { code: 'BAD_GATEWAY', ...options })
  }
}

/** HTTP 503. `code` defaults to `SERVICE_UNAVAILABLE`. */
export class ServiceUnavailableException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.SERVICE_UNAVAILABLE, { code: 'SERVICE_UNAVAILABLE', ...options })
  }
}

/** HTTP 504. `code` defaults to `GATEWAY_TIMEOUT`. */
export class GatewayTimeoutException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.GATEWAY_TIMEOUT, { code: 'GATEWAY_TIMEOUT', ...options })
  }
}

/** HTTP 505. `code` defaults to `HTTP_VERSION_NOT_SUPPORTED`. */
export class HttpVersionNotSupportedException extends HttpException {
  constructor(message?: string, options?: HttpExceptionOptions) {
    super(message, HttpStatus.HTTP_VERSION_NOT_SUPPORTED, {
      code: 'HTTP_VERSION_NOT_SUPPORTED',
      ...options,
    })
  }
}

/** The built-in exception class for each status, used by `errors()`. */
export const EXCEPTION_BY_STATUS: Readonly<
  Record<number, new (message?: string, options?: HttpExceptionOptions) => HttpException>
> = {
  400: BadRequestException,
  401: UnauthorizedException,
  403: ForbiddenException,
  404: NotFoundException,
  405: MethodNotAllowedException,
  406: NotAcceptableException,
  408: RequestTimeoutException,
  409: ConflictException,
  410: GoneException,
  412: PreconditionFailedException,
  413: PayloadTooLargeException,
  415: UnsupportedMediaTypeException,
  418: ImATeapotException,
  421: MisdirectedException,
  422: UnprocessableEntityException,
  500: InternalServerErrorException,
  501: NotImplementedException,
  502: BadGatewayException,
  503: ServiceUnavailableException,
  504: GatewayTimeoutException,
  505: HttpVersionNotSupportedException,
}
