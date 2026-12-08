/**
 * Missivus — send email through the Microsoft Graph API.
 *
 * @link    https://github.com/Missivus/missivus-ghost
 * @license https://www.gnu.org/licenses/gpl-3.0.html GPL v3 or later
 */
import type {FetchLike} from './contracts.ts';

/** Per request, body included. The PHP siblings use the same value. */
export const REQUEST_TIMEOUT_MS = 30_000;

export interface HttpReply {
    status: number;
    body: string;
}

/**
 * The one way out to the network. Redirects are never followed: a 307 would repeat the body, and
 * the token request's body is the client secret. The signal also covers reading the answer.
 */
export async function request(
    fetchFn: FetchLike,
    url: string,
    init: {method: string; headers: Record<string, string>; body?: string | Uint8Array},
    timeoutMs: number
): Promise<HttpReply> {
    const response = await fetchFn(url, {...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)});
    return {status: response.status, body: await response.text()};
}

/** fetch reports every network failure as "fetch failed"; the reason is the code on its cause. */
export function errorText(err: unknown): string {
    if (!(err instanceof Error)) {
        return String(err);
    }
    const code = (err.cause as {code?: unknown} | undefined)?.code;
    return typeof code === 'string' ? `${err.message} (${code})` : err.message;
}
