import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {once} from 'node:events';
import {test} from 'node:test';
import type {FetchLike} from './contracts.ts';
import {GraphError} from './errors.ts';
import {REQUEST_TIMEOUT_MS} from './http.ts';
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

test('token, Graph and upload requests never follow a redirect and always carry a timeout', async () => {
    const seen: {url: string; init: Init}[] = [];
    await createGraphTransport({...options, fetch: scriptedGraph(seen)}).send(bigMessage());
    assert.equal(seen.length, 5);
    for (const {url, init} of seen) {
        assert.equal(init.redirect, 'manual', url);
        assert.ok(init.signal instanceof AbortSignal, url);
    }
    assert.equal(REQUEST_TIMEOUT_MS, 30_000);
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
    test(`a ${name} that never answers is aborted at the timeout`, {timeout: 10_000}, () => againstSilentServer(never, silent));
}

test('an answer that starts and never ends is aborted too', {timeout: 10_000}, () => againstSilentServer(
    (response) => {
        response.writeHead(200);
        response.write('{');
    },
    url => url.includes('/oauth2/')
));
