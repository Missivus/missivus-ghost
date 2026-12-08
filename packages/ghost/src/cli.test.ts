import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {parseArgs} from './cli.ts';
import {sendTestEmail} from './test-email.ts';
import {FakeFetch, RecordingLogger, testConfig} from './test-support/fakes.ts';

const SECRET = 'hunter2-correct-horse-battery';

/** Run the command the way npm installs it: through a symlink with another name. */
async function runInstalled(args: string[], until?: string): Promise<{code: number | null; output: string}> {
    const dir = join(mkdtempSync(join(tmpdir(), 'missivus-cli-')), 'a folder with spaces');
    mkdirSync(dir);
    const command = join(dir, 'missivus-ghost');
    symlinkSync(fileURLToPath(new URL('./cli.ts', import.meta.url)), command);
    try {
        return await new Promise((resolve) => {
            const child = spawn(process.execPath, [command, ...args], {env: {PATH: process.env['PATH'] ?? ''}});
            let output = '';
            const collect = (data: Buffer): void => {
                output += data.toString();
                if (until !== undefined && output.includes(until)) {
                    child.kill();
                }
            };
            child.stdout.on('data', collect);
            child.stderr.on('data', collect);
            child.on('close', (code) => {
                resolve({code, output});
            });
        });
    } finally {
        rmSync(join(dir, '..'), {recursive: true});
    }
}

test('the installed command starts', {timeout: 20_000}, async () => {
    const {output} = await runInstalled(['--port', '0'], 'listening on');
    assert.match(output, /listening on 127\.0\.0\.1:\d+/);
});

test('--test-email reports and exits without listening', {timeout: 20_000}, async () => {
    const {code, output} = await runInstalled(['--test-email', 'admin@example.com']);
    assert.equal(code, 1);
    assert.match(output, /Test email failed\. Missivus is not configured: missing tenant ID/);
    assert.ok(!output.includes('listening on'));
});

test('--test-email without an address is refused, not ignored', async () => {
    assert.equal(parseArgs(['--test-email']).testEmail, '');
    const result = await sendTestEmail(testConfig(), '', new RecordingLogger());
    assert.equal(result.success, false);
});

test('a failed test email shows the redacted detail and never uses the fallback', async () => {
    const fake = new FakeFetch();
    fake.queueRaw(401, `{"error_description":"AADSTS7000215: Invalid client secret ${SECRET}. Trace ID: trace-0001"}`);
    const config = testConfig({fallback: {host: 'smtp.fallback.test', port: 587, secure: false, user: '', pass: ''}});
    const relay = (): Promise<void> => assert.fail('the fallback must not be used');
    const result = await sendTestEmail(config, 'admin@example.com', new RecordingLogger(), {fetch: fake.fetch, relay});
    assert.equal(result.success, false);
    assert.match(result.message, /AADSTS7000215.*trace-0001/);
    assert.ok(!result.message.includes(SECRET));
});

test('a successful test email goes to the address given', async () => {
    const fake = new FakeFetch();
    fake.queueToken();
    fake.queueRaw(202, '');
    const result = await sendTestEmail(testConfig(), 'admin@example.com', new RecordingLogger(), {fetch: fake.fetch});
    assert.deepEqual(result, {
        success: true,
        message: 'Test email sent to admin@example.com. Microsoft accepted it — check the inbox to confirm delivery.'
    });
    const mime = Buffer.from(String(fake.requests[1]?.body ?? ''), 'base64').toString('utf8');
    assert.match(mime, /^To: admin@example\.com\r$/m);
});

test('an invalid address is refused before any request', async () => {
    for (const address of ['nobody', 'a@b@c', 'a@example.com\r\nBcc: b@example.com', 'a@example.com, b@example.com']) {
        const fake = new FakeFetch();
        const result = await sendTestEmail(testConfig(), address, new RecordingLogger(), {fetch: fake.fetch});
        assert.deepEqual(result, {success: false, message: 'That is not a valid email address.'});
        assert.equal(fake.requests.length, 0);
    }
});

test('importing the package starts nothing, whatever the first argument is', {timeout: 20_000}, async () => {
    const index = new URL('./index.ts', import.meta.url).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(index)})`, 'not-a-file']);
    let output = '';
    child.stdout.on('data', (data: Buffer) => {
        output += data.toString();
    });
    const code = await new Promise(resolve => child.on('close', resolve));
    assert.equal(code, 0);
    assert.equal(output, '');
});
