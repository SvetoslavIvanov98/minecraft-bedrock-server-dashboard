/**
 * Base RCON Error class.
 */
export class RconError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RconError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when establishing a network connection fails or socket encounters network-level errors.
 */
export class RconConnectionError extends RconError {
  constructor(message: string, public readonly cause?: Error) {
    super(message);
    this.name = 'RconConnectionError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when RCON authentication is rejected by the server (invalid password).
 */
export class RconAuthenticationError extends RconError {
  constructor(message: string = 'RCON authentication failed: invalid password') {
    super(message);
    this.name = 'RconAuthenticationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when an RCON command or connection attempt times out.
 */
export class RconTimeoutError extends RconError {
  constructor(message: string = 'RCON request timed out waiting for server response') {
    super(message);
    this.name = 'RconTimeoutError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when an RCON connection is unexpectedly closed or dropped.
 */
export class RconDisconnectedError extends RconError {
  constructor(message: string = 'RCON connection was closed unexpectedly') {
    super(message);
    this.name = 'RconDisconnectedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Thrown when received packet data is corrupted, improperly framed, or invalid.
 */
export class RconMalformedPacketError extends RconError {
  constructor(message: string) {
    super(message);
    this.name = 'RconMalformedPacketError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}
