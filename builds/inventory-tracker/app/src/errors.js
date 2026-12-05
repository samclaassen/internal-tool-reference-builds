// Errors carry an HTTP status and, for form validation, per-field messages.
export class AppError extends Error {
  constructor(message, { status = 400, fields = null } = {}) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}

export class ValidationError extends AppError {
  constructor(fields, message = 'Please fix the problems below.') {
    super(message, { status: 422, fields });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Only admins can do that.') { super(message, { status: 403 }); }
}

export class NotFoundError extends AppError {
  constructor(message = 'Not found.') { super(message, { status: 404 }); }
}

export function isAdmin(viewer) { return !!viewer && viewer.role === 'admin'; }

export function requireAdmin(viewer, what = 'do that') {
  if (!isAdmin(viewer)) throw new ForbiddenError(`Only admins can ${what}.`);
}
