export type GoogleMapsUnavailableReason =
  | 'missing_key'
  | 'denied'
  | 'quota'
  | 'timeout'
  | 'http'
  | 'unknown';

/** Google no pudo responder: nunca significa "dirección inexistente". */
export class GoogleMapsUnavailableError extends Error {
  constructor(
    readonly reason: GoogleMapsUnavailableReason,
    message?: string
  ) {
    super(message ?? `Google Maps no disponible (${reason})`);
    this.name = 'GoogleMapsUnavailableError';
  }
}
