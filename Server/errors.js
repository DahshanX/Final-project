// An error the user may see, with its HTTP status
export class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
