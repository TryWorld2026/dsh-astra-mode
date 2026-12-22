export class AstraError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'AstraError';
    this.code = code;
    this.status = status;
  }
}

export function statusForCode(code: string): number {
  switch (code) {
    case 'VALIDATION':
    case 'BAD_JSON':
      return 400;
    case 'AGENT_NOT_FOUND':
    case 'NOT_FOUND':
      return 404;
    case 'METHOD_NOT_ALLOWED':
      return 405;
    case 'ALREADY_MANAGED':
    case 'GOAL_EXISTS':
    case 'NOT_MANAGED':
    case 'GOAL_NOT_ACTIVE':
    case 'ROUND_LIMIT':
    case 'NO_SHELL':
    case 'NO_WORKSPACE_BASELINE':
      return 409;
    default:
      return 500;
  }
}
