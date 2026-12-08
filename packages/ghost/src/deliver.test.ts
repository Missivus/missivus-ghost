import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GraphError} from '@missivus/graph-transport';
import {addMissingBccHeader, buildDeliver} from './deliver.ts';
import type {SmtpEnvelope} from './smtp-server.ts';
import {FakeFetch, RecordingLogger, testConfig} from './test-support/fakes.ts';

const SECRET = 'hunter2-correct-horse-battery';
const MIME = 'From: Ghost <ghost@blog.example.com>\r\nTo: member@example.com\r\nSubject: Magic link\r\n\r\nSign in here\r\n';
const envelope: SmtpEnvelope = {from: 'ghost@blog.example.com', to: ['member@example.com']};

test('a delivery goes to Graph as base64 MIME with the From forced', async () => {
    const fake = new FakeFetch();
    fake.queueToken();
    fake.queueRaw(202, '');
    const logger = new RecordingLogger();
    const deliver = buildDeliver(testConfig(), logger, {fetch: fake.fetch});

    await deliver(envelope, Buffer.from(MIME));

    assert.equal(fake.requests[1]?.url, 'https://graph.example.test/v1.0/users/noreply%40example.com/sendMail?saveToSentItems=false');
    const decoded = Buffer.from(String(fake.requests[1]?.body ?? ''), 'base64').toString('utf8');
    assert.ok(decoded.includes('From: Ghost <noreply@example.com>'));
    assert.ok(decoded.includes('Reply-To: ghost@blog.example.com'));
    assert.ok(logger.warnings.some(w => w.includes('forcing From')));
});

const PUBLIC = /^The email could not be sent\. An administrator can find the details in the Missivus log \(reference: ([0-9a-f]{8})\)\.$/;
/** An Entra rejection that also echoes the submitted secret straight back. */
const ENTRA_ERROR = `{"error":"invalid_client","error_description":"AADSTS7000215: Invalid client secret ${SECRET} for app client-id in tenant tenant-id. Trace ID: trace-0001"}`;

/** The reference of a rejection that says nothing else. */
async function publicReference(sending: Promise<void>): Promise<string> {
    let reference = '';
    await assert.rejects(sending, (err: unknown) => {
        assert.ok(err instanceof GraphError);
        reference = PUBLIC.exec(err.message)?.[1] ?? '';
        assert.notEqual(reference, '', err.message);
        assert.equal(err.reference, reference);
        assert.equal(err.responseBody, '');
        assert.equal(err.cause, undefined);
        return true;
    });
    return reference;
}

test('a Graph failure tells Ghost nothing but a reference, and the log has the detail under it', async () => {
    const fake = new FakeFetch();
    fake.queueRaw(401, ENTRA_ERROR);
    fake.queueRaw(401, ENTRA_ERROR);
    const logger = new RecordingLogger();
    const deliver = buildDeliver(testConfig(), logger, {fetch: fake.fetch});

    const reference = await publicReference(deliver(envelope, Buffer.from(MIME)));
    assert.equal(logger.errors.length, 1);
    const line = logger.errors[0] ?? '';
    assert.ok(line.includes(`(reference ${reference})`));
    assert.ok(line.includes('AADSTS7000215'));
    assert.ok(line.includes('trace-0001'));
    assert.ok(!line.includes(SECRET));

    assert.notEqual(await publicReference(deliver(envelope, Buffer.from(MIME))), reference);
});

test('a send stopped at the deadline is a failure like any other', async () => {
    const logger = new RecordingLogger();
    const deliver = buildDeliver(testConfig(), logger, {
        fetch: () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    });
    const reference = await publicReference(deliver(envelope, Buffer.from(MIME)));
    assert.match(logger.errors[0] ?? '', new RegExp(`\\(reference ${reference}\\): .*aborted due to timeout`));
});

test('an error that is not a GraphError is made public the same way', async () => {
    const logger = new RecordingLogger();
    const deliver = buildDeliver(testConfig(), logger, {fetch: new FakeFetch().fetch});
    const broken = {from: '', to: null} as unknown as SmtpEnvelope;
    const reference = await publicReference(deliver(broken, Buffer.from(MIME)));
    assert.ok(logger.errors[0]?.includes(`(reference ${reference})`));
    assert.match(logger.errors[0] ?? '', /null/);
});

test('with the fallback on the message is relayed and the Graph failure still logged at error level', async () => {
    const fake = new FakeFetch();
    fake.queueRaw(400, '{"error":"invalid_request","error_description":"AADSTS90002"}');
    const logger = new RecordingLogger();
    const relayed: {envelope: SmtpEnvelope; mime: Uint8Array}[] = [];
    const deliver = buildDeliver(
        testConfig({fallback: {host: 'smtp.fallback.test', port: 587, secure: false, user: '', pass: ''}}),
        logger,
        {
            fetch: fake.fetch,
            relay: (config, env, mime) => {
                assert.equal(config.host, 'smtp.fallback.test');
                relayed.push({envelope: env, mime});
                return Promise.resolve();
            }
        }
    );

    await deliver(envelope, Buffer.from(MIME));
    assert.equal(relayed.length, 1);
    assert.equal(Buffer.from(relayed[0]?.mime ?? []).toString('utf8'), MIME, 'the fallback relays the unmodified message');
    assert.ok(logger.errors.some(e => e.includes('sending over Microsoft Graph failed')));
    assert.ok(logger.errors.some(e => e.includes('falling back')));
});

test('a failing fallback is logged under the same reference and never reaches Ghost', async () => {
    const fake = new FakeFetch();
    fake.queueRaw(400, '{"error_description":"AADSTS90002"}');
    const logger = new RecordingLogger();
    const blob = Buffer.from('\u0000u\u0000fallback-password-value').toString('base64');
    const deliver = buildDeliver(
        testConfig({fallback: {host: 'smtp.fallback.test', port: 587, secure: false, user: 'u', pass: 'fallback-password-value'}}),
        logger,
        {fetch: fake.fetch, relay: () => Promise.reject(new Error(`535 refused fallback-password-value ${blob}`))}
    );

    const reference = await publicReference(deliver(envelope, Buffer.from(MIME)));
    const lines = logger.errors.filter(e => e.includes(`(reference ${reference})`));
    assert.ok(lines.some(e => e.includes('AADSTS90002')));
    assert.ok(lines.some(e => e.includes('SMTP fallback also failed') && e.includes('535 refused')));
    assert.ok(!logger.everything().includes('fallback-password-value'));
    assert.ok(!logger.everything().includes(blob));
});

test('an unconfigured shim refuses every message and names the missing parts in the log only', async () => {
    const logger = new RecordingLogger();
    const deliver = buildDeliver(testConfig({tenantId: '', clientSecret: ''}), logger);
    const reference = await publicReference(deliver(envelope, Buffer.from(MIME)));
    assert.equal(logger.errors.length, 1);
    assert.match(logger.errors[0] ?? '', /missing tenant ID, client secret or certificate path/);
    assert.ok(logger.errors[0]?.includes(reference));
});

test('envelope recipients missing from the headers are added as Bcc', () => {
    const out = Buffer.from(addMissingBccHeader(
        Buffer.from(MIME),
        {from: 'x@y.test', to: ['member@example.com', 'hidden@example.com']}
    )).toString('utf8');
    assert.ok(out.includes('Bcc: hidden@example.com'));
    assert.ok(!out.includes('Bcc: member@example.com'));

    const untouched = Buffer.from(addMissingBccHeader(Buffer.from(MIME), envelope)).toString('utf8');
    assert.equal(untouched, MIME);
});

test('a poisoned graph base URL fails loudly without leaking its credentials', async () => {
    const logger = new RecordingLogger();
    assert.throws(
        () => buildDeliver(testConfig({graphBaseUrl: `https://user:${SECRET}@evil.test`}), logger),
        (err: unknown) => {
            assert.ok(err instanceof GraphError);
            assert.ok(!err.message.includes(SECRET));
            assert.ok(err.message.includes('graph_base_url'));
            return true;
        }
    );
    assert.ok(!logger.everything().includes(SECRET));
});
