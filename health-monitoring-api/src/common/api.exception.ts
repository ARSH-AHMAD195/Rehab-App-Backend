import { HttpException, HttpStatus } from '@nestjs/common';
import { DetailCode, ERROR_CODES, ErrorCode } from './constants';

/** One entry of `details[]` in the v1.1 error body. */
export interface ErrorDetail {
  field: string;
  code: DetailCode | string;
  issue: string;
}

/**
 * Every error this module returns carries a stable `code` from the v1.1 Errors
 * table. Throw this (or a subclass) rather than Nest's built-in exceptions so
 * the code is never lost.
 */
export class ApiException extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: ErrorCode,
    message: string,
    readonly details?: ErrorDetail[],
  ) {
    super({ code, message, details }, status);
  }
}

export class ValidationFailedException extends ApiException {
  constructor(details: ErrorDetail[], message = 'Validation failed') {
    super(HttpStatus.BAD_REQUEST, ERROR_CODES.VALIDATION_FAILED, message, details);
  }
}

export class FoodAlreadyExistsException extends ApiException {
  constructor(name: string) {
    super(HttpStatus.CONFLICT, ERROR_CODES.FOOD_ALREADY_EXISTS, `The food list already has "${name}"`);
  }
}

export class UnauthenticatedException extends ApiException {
  constructor(message = 'Token missing, invalid or expired') {
    super(HttpStatus.UNAUTHORIZED, ERROR_CODES.UNAUTHENTICATED, message);
  }
}

export class ForbiddenRoleException extends ApiException {
  constructor(message = "Caller's role can't use this route") {
    super(HttpStatus.FORBIDDEN, ERROR_CODES.FORBIDDEN_ROLE, message);
  }
}

/** 403, not 401: the session is fine, the user just has to verify their email first. */
export class EmailNotVerifiedException extends ApiException {
  constructor() {
    super(HttpStatus.FORBIDDEN, ERROR_CODES.EMAIL_NOT_VERIFIED, 'Verify your email address before using this route');
  }
}

/**
 * Also returned when a record belongs to a patient the caller can't access, so
 * a doctor can't tell whether that patient exists (v1.1, Doctor endpoints).
 */
export class NotFoundException extends ApiException {
  constructor(message = 'Record not found') {
    super(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, message);
  }
}

export class DayChangedException extends ApiException {
  constructor(sentDate: string, today: string) {
    super(
      HttpStatus.CONFLICT,
      ERROR_CODES.DAY_CHANGED,
      `The date sent (${sentDate}) is no longer the patient's today (${today}). Reload today's log.`,
    );
  }
}

/**
 * A concurrent write won the race, so nothing was saved and the same request
 * can be sent again. Used for a lost optimistic-version check and for a
 * unique-index clash that survived the transaction retries.
 */
export class ConcurrentUpdateException extends ApiException {
  constructor(message = 'The record changed while saving. Retry the request.') {
    super(HttpStatus.CONFLICT, ERROR_CODES.CONCURRENT_UPDATE, message);
  }
}

/** An earlier request with this Idempotency-Key hasn't finished; retry shortly to get its answer. */
export class IdempotencyKeyInUseException extends ApiException {
  constructor() {
    super(
      HttpStatus.CONFLICT,
      ERROR_CODES.IDEMPOTENCY_KEY_IN_USE,
      'A request with this Idempotency-Key is still being processed. Retry in a moment.',
    );
  }
}

/** The Idempotency-Key was already used for a different request body - a client bug. */
export class IdempotencyKeyReusedException extends ApiException {
  constructor() {
    super(
      HttpStatus.UNPROCESSABLE_ENTITY,
      ERROR_CODES.IDEMPOTENCY_KEY_REUSED,
      'This Idempotency-Key was already used with a different request body. Use a new key for a new save.',
    );
  }
}

export class AlertAlreadyAcknowledgedException extends ApiException {
  constructor() {
    super(
      HttpStatus.CONFLICT,
      ERROR_CODES.ALERT_ALREADY_ACKNOWLEDGED,
      'Alert already acknowledged',
    );
  }
}
