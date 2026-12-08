/**
 * Missivus — send email through the Microsoft Graph API.
 *
 * @link    https://github.com/Missivus/missivus-ghost
 * @license https://www.gnu.org/licenses/gpl-3.0.html GPL v3 or later
 */
import {Redactor} from './redactor.ts';

/**
 * The one failure type. Carries the HTTP status and the (possibly truncated) response body so a
 * host can classify a failure, and keeps the pre-body message apart so a redaction pass can
 * rebuild the whole thing from clean parts.
 *
 * That makes the message one for administrators and logs only. Redacted is not the same as public:
 * it still names the tenant, the application and the mailbox. Before a failure can reach anybody
 * else, log it and throw toPublic() in its place.
 */
export class GraphError extends Error {
    override readonly name = 'GraphError';
    readonly httpStatus: number;
    readonly responseBody: string;
    private readonly baseMessage: string;
    private publicReference = '';

    constructor(message: string, httpStatus = 0, responseBody = '') {
        super(responseBody !== '' ? `${message} — response: ${responseBody}` : message);
        this.baseMessage = message;
        this.httpStatus = httpStatus;
        this.responseBody = responseBody;
    }

    /** Ties a public failure to its log line. Empty on any other failure. */
    get reference(): string {
        return this.publicReference;
    }

    /**
     * The same failure as anybody at all may see it: that it happened, and a reference to quote.
     *
     * Nothing of the original is carried over, not even as `cause`, because hosts print error
     * chains. The caller is expected to log the original together with the reference.
     *
     * @param logName What the host calls its log, e.g. "Missivus log".
     */
    toPublic(logName = 'application log'): GraphError {
        const reference = Array.from(
            crypto.getRandomValues(new Uint8Array(4)),
            byte => byte.toString(16).padStart(2, '0')
        ).join('');
        const error = new GraphError(
            `The email could not be sent. An administrator can find the details in the ${logName} (reference: ${reference}).`
        );
        error.publicReference = reference;
        return error;
    }

    /**
     * Belt and braces: rebuild this error from redacted parts. Returns `this` untouched when
     * there was nothing to hide, so the ordinary path keeps its original stack trace.
     *
     * The replacement deliberately does not chain the original as `cause`: a handler that prints
     * the whole chain would otherwise print the very text this pass exists to remove.
     */
    redactedWith(redactor: Redactor): GraphError {
        const message = redactor.redact(this.baseMessage);
        const body = redactor.redact(this.responseBody);
        if (message === this.baseMessage && body === this.responseBody) {
            return this;
        }
        return new GraphError(message, this.httpStatus, body);
    }
}
