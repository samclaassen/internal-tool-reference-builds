export class HttpError extends Error {
  /** @param {number} status @param {string|string[]} messages */
  constructor(status, messages) {
    const list = Array.isArray(messages) ? messages : [messages];
    super(list.join(' '));
    this.status = status;
    this.messages = list;
  }
}

export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const forbidden = (msg) => new HttpError(403, msg);
export const invalid = (msgs) => new HttpError(422, msgs);
