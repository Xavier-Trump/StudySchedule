export class PlannerError extends Error {
  code: string;
  details: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "PlannerError";
    this.code = code;
    this.details = details;
  }
}

export function fail(
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): never {
  throw new PlannerError(code, message, details);
}

export function warning(
  code: string,
  message: string,
  details?: Record<string, unknown>,
) {
  return details ? { code, message, details } : { code, message };
}
