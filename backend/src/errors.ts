export type BackendErrorCode =
  | "VALIDATION_FAILED"
  | "SCHEMA_TOO_NEW"
  | "DATABASE_CONFIGURATION_FAILED"
  | "INVALID_SOURCE_URL"
  | "AUTH_REQUIRED"
  | "FAVORITE_NOT_FOUND"
  | "UPSTREAM_UNREACHABLE"
  | "UPSTREAM_REJECTED"
  | "UPSTREAM_RATE_LIMITED"
  | "UPSTREAM_INVALID_RESPONSE"
  | "SOURCE_TOO_LARGE"
  | "UNSUPPORTED_SOURCE"
  | "COURSE_NOT_FOUND"
  | "TASK_NOT_FOUND"
  | "UNSUPPORTED_MODE"
  | "PREVIEW_EXPIRED"
  | "PLAN_ALREADY_EXISTS"
  | "VERSION_CONFLICT"
  | "INVALID_TASK_STATE"
  | "INVALID_PLAN_PARAMS"
  | "START_DATE_IN_PAST"
  | "NO_PLANNABLE_EPISODES"
  | "NO_PLANNABLE_SEGMENTS"
  | "NO_WORKDAYS"
  | "PLAN_CANNOT_PROGRESS"
  | "DEADLINE_INFEASIBLE"
  | "DEADLINE_IMPOSSIBLE"
  | "IMPORT_INVALID"
  | "IMPORT_CONFIRMATION_REQUIRED"
  | "PLAN_TOO_LONG"
  | "UNSUPPORTED_PLAN_COMBINATION"
  | "COVERAGE_MISMATCH";

export class BackendError extends Error {
  readonly code: BackendErrorCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: BackendErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "BackendError";
    this.code = code;
    this.details = details;
  }
}

export function fail(
  code: BackendErrorCode,
  message: string,
  details: Record<string, unknown> = {},
): never {
  throw new BackendError(code, message, details);
}

export function isBackendError(error: unknown): error is BackendError {
  return error instanceof BackendError;
}
