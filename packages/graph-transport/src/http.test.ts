import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {once} from 'node:events';
import {test} from 'node:test';
import type {FetchLike} from './contracts.ts';
import {GraphError} from './errors.ts';
import {SEND_DEADLINE_MS} from './http.ts';
import {createGraphTransport, Message} from './index.ts';

const options = {tenantId: 'tenant-id', clientId: 'client-id', clientSecret: 'hunter2-correct-horse-battery', sender: 'noreply@example.com'};
const UPLOAD_URL = 'https://upload.example.test/session';

type Init = Parameters<FetchLike>[1];

/** Answers a whole draft + upload-session send, recording what each request was given. */
function scriptedGraph(seen: {url: string; init: Init}[]): FetchLike {
    return (url, init) => {
        seen.push({url, init});
        const [status, json]: [number, object] = url.includes('/oauth2/') ? [200, {access_token: 'T', expires_in: 3600}]
            : url.endsWith('/createUploadSession') ? [201, {uploadUrl: UPLOAD_URL}]
                : url === UPLOAD_URL ? [201, {}]
                    : url.endsWith('/messages') ? [201, {id: 'draft'}] : [202, {}];
        return Promise.resolve({status, text: () => Promise.resolve(JSON.stringify(json))});
    };
}

const bigMessage = (): Message => new Message({
    to: [{address: 'user@example.com'}],
    subject: 'big',
    attachments: [{name: 'big.bin', content: new Uint8Array(3145728)}]
});

test('token, Graph and upload requests never follow a redirect and always carry a deadline', async () => {
    const seen: {url: string; init: Init}[] = [];
    await createGraphTransport({...options, fetch: scriptedGraph(seen)}).send(bigMessage());
    assert.equal(seen.length, 5);
    for (const {url, init} of seen) {
        assert.equal(init.redirect, 'manual', url);
        assert.ok(init.signal instanceof AbortSignal, url);
    }
    assert.equal(SEND_DEADLINE_MS, 40_000);
});

test('a redirect from the token endpoint is a failure, not a second request', async () => {
    let calls = 0;
    const mailer = createGraphTransport({
        ...options,
        fetch: () => {
            calls += 1;
            return Promise.resolve({status: 307, text: () => Promise.resolve('')});
        }
    });
    await assert.rejects(mailer.sendMime(Buffer.from('To: a@example.com\r\n\r\nx')), GraphError);
    assert.equal(calls, 1);
});

/** A real server and the real fetch: the point is that the connection is gone afterwards. */
async function againstSilentServer(
    answer: (response: http.ServerResponse) => void,
    silent: (url: string) => boolean
): Promise<void> {
    let open = 0;
    let requests = 0;
    let closed = Promise.resolve<unknown>(undefined);
    const server = http.createServer((request, response) => {
        requests += 1;
        request.resume();
        answer(response);
    });
    server.on('connection', (socket) => {
        open += 1;
        closed = once(socket, 'close').then(() => {
            open -= 1;
        });
        socket.on('error', () => undefined);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const target = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
    const scripted = scriptedGraph([]);
    const mailer = createGraphTransport({
        ...options,
        timeoutMs: 200,
        fetch: (url, init) => silent(url) ? fetch(target, init) : scripted(url, init)
    });
    const started = Date.now();
    try {
        await assert.rejects(mailer.send(bigMessage()), (err: unknown) => {
            assert.ok(err instanceof GraphError);
            assert.match(err.message, /timeout/i);
            return true;
        });
        const elapsed = Date.now() - started;
        assert.ok(elapsed >= 150 && elapsed < 3000, `rejected after ${String(elapsed)} ms`);
        await closed;
        assert.equal(open, 0, 'no request may still be running');
        assert.equal(requests, 1, 'a timeout is not retried');
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

const never = (): void => undefined;

for (const [name, silent] of [
    ['token endpoint', (url: string) => url.includes('/oauth2/')],
    ['Graph', (url: string) => url.endsWith('/messages')],
    ['upload endpoint', (url: string) => url === UPLOAD_URL]
] as const) {
    test(`a ${name} that never answers is aborted at the deadline`, {timeout: 10_000}, () => againstSilentServer(never, silent));
}

test('an answer that starts and never ends is aborted too', {timeout: 10_000}, () => againstSilentServer(
    (response) => {
        response.writeHead(200);
        response.write('{');
    },
    url => url.includes('/oauth2/')
));

const MIME = Buffer.from('To: a@example.com\r\n\r\nx');

/**
 * One email against a real server whose every answer takes `delay` ms. With DEADLINE_TEST_SCALE=100
 * these run in real time: 30-second answers against the real 40-second deadline.
 */
async function slowSend(delay: number, graphStatus: number): Promise<{seen: string[]; elapsed: number; error: unknown}> {
    const scale = Number(process.env['DEADLINE_TEST_SCALE'] ?? 1);
    const seen: string[] = [];
    const closed: Promise<unknown>[] = [];
    const server = http.createServer((request, response) => {
        const isToken = request.url === '/token';
        seen.push(isToken ? 'token' : 'graph');
        closed.push(once(response, 'close'));
        request.resume();
        setTimeout(() => {
            response.writeHead(isToken ? 200 : graphStatus);
            response.end(isToken ? '{"access_token":"T","expires_in":3600}' : '');
        }, delay * scale).unref();
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const mailer = createGraphTransport({
        ...options,
        ...(scale === 100 ? {} : {timeoutMs: 400 * scale}),
        fetch: (url, init) => fetch(base + (url.includes('/oauth2/') ? '/token' : '/graph'), init)
    });
    const started = performance.now();
    const error: unknown = await mailer.sendMime(MIME).then(() => undefined, (err: unknown) => err);
    const elapsed = (performance.now() - started) / scale;
    // Every request the server saw is over, long before its answer was due.
    await Promise.all(closed);
    const afterwards = (performance.now() - started) / scale;
    server.closeAllConnections();
    server.close();
    assert.ok(afterwards - elapsed < 100, `a request kept running for ${String(afterwards - elapsed)} ms`);
    return {seen, elapsed, error};
}

function assertDeadline(result: {elapsed: number; error: unknown}): void {
    assert.ok(result.error instanceof GraphError);
    assert.match(result.error.message, /timeout/i);
    assert.ok(result.elapsed >= 380 && result.elapsed < 550, `failed after ${String(result.elapsed)} ms`);
}

test('a slow token endpoint and a slow Graph share one deadline: 30 s + 30 s fails at 40 s', {timeout: 90_000}, async () => {
    const result = await slowSend(300, 202);
    assertDeadline(result);
    assert.deepEqual(result.seen, ['token', 'graph']);
});

test('the retry after a 401 gets only the time that is left', {timeout: 90_000}, async () => {
    const result = await slowSend(150, 401);
    assertDeadline(result);
    assert.deepEqual(result.seen, ['token', 'graph', 'token']);
});

test('when no time is left the next request is never sent', async () => {
    const urls: string[] = [];
    const mailer = createGraphTransport({
        ...options,
        timeoutMs: 20,
        // Ignores the signal, so the token arrives after the deadline.
        fetch: async (url) => {
            urls.push(url);
            await new Promise(resolve => setTimeout(resolve, 60));
            return {status: 200, text: () => Promise.resolve('{"access_token":"T","expires_in":3600}')};
        }
    });
    await assert.rejects(mailer.sendMime(MIME), (err: unknown) => err instanceof GraphError && /timeout/i.test(err.message));
    assert.equal(urls.length, 1);
    assert.match(urls[0] ?? '', /oauth2/);
});
