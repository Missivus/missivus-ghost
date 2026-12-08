// Runs inside the Ghost image (see compose.yaml). "drive" triggers the emails and saves what came
// back; "assert" judges the saved responses and logs.
import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {setTimeout as sleep} from 'node:timers/promises';

const {GATE_TENANT_ID: TENANT, GATE_CLIENT_ID: CLIENT, GATE_SECRET: SECRET, GATE_SENDER: SENDER} = process.env;
const OWNER = {email: 'owner@example.com', password: 'Missivus-Gate-throwaway-1'};
const RESPONSES = '/out/responses.json';

const refusals = () => {
    try {
        return readFileSync('/logs/shim.log', 'utf8').split('\n').filter(line => line.includes('AADSTS')).length;
    } catch {
        return 0;
    }
};

async function until(what, check, seconds = 120) {
    for (let i = 0; i < seconds * 2; i++) {
        if (await check()) {
            return;
        }
        await sleep(500);
    }
    throw new Error(`timed out: ${what}`);
}

async function drive() {
    const responses = [];

    function site(base) {
        let cookie = '';
        return async (name, method, path, body) => {
            const response = await fetch(base + path, {
                method,
                redirect: 'manual',
                headers: {Origin: base, Cookie: cookie, 'app-pragma': 'no-cache', ...(body ? {'Content-Type': 'application/json'} : {})},
                body: body && JSON.stringify(body)
            });
            cookie = response.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') || cookie;
            const text = await response.text();
            responses.push({name, status: response.status, headers: JSON.stringify([...response.headers]), body: text});
            return {status: response.status, text, json: () => JSON.parse(text)};
        };
    }

    /** Do something that sends an email, and wait until Microsoft has refused it. */
    async function flow(name, action) {
        const before = refusals();
        const result = await action(name);
        try {
            await until(name, () => refusals() > before, 60);
        } catch {
            throw new Error(`"${name}" never reached Microsoft through the shim (HTTP ${result.status}: ${result.text.slice(0, 300)})`);
        }
        // Let the rest of this email's log lines arrive, so they are not counted for the next one.
        await sleep(1000);
        console.log(`  sent: ${name} (HTTP ${result.status})`);
    }

    const ghost = site('http://ghost:2368');
    const visitor = site('http://ghost:2368');
    const codes = site('http://ghost-codes:2368');
    for (const base of ['http://ghost:2368', 'http://ghost-codes:2368']) {
        await until(`${base} to start`, () => fetch(`${base}/ghost/api/admin/site/`).then(r => r.ok, () => false), 180);
    }
    await until('the shim to start', () => {
        try {
            return readFileSync('/logs/shim.log', 'utf8').includes('listening on');
        } catch {
            return false;
        }
    }, 30);

    const admin = '/ghost/api/admin';
    const setup = {setup: [{name: 'Gate Owner', ...OWNER, blogTitle: 'Missivus Gate'}]};
    const session = {username: OWNER.email, password: OWNER.password};
    const must = (result, what) => {
        if (result.status >= 300) {
            throw new Error(`${what}: HTTP ${result.status} ${result.text.slice(0, 300)}`);
        }
        return result;
    };

    await flow('setup welcome', name => ghost(name, 'POST', `${admin}/authentication/setup/`, setup));
    await flow('setup welcome (second site)', name => codes(name, 'POST', `${admin}/authentication/setup/`, setup));
    // Ghost asks for no code at a user's first sign-in, nor in a browser that has already passed.
    must(await codes('first sign-in', 'POST', `${admin}/session/`, session), 'first sign-in');
    const browser = site('http://ghost-codes:2368');
    await flow('staff sign-in code', name => browser(name, 'POST', `${admin}/session/`, session));
    must(await ghost('sign in', 'POST', `${admin}/session/`, session), 'sign in');

    const magicLink = async (name, email, emailType) => {
        const token = await visitor('integrity token', 'GET', '/members/api/integrity-token/');
        return visitor(name, 'POST', '/members/api/send-magic-link/', {email, emailType, integrityToken: token.text});
    };
    await flow('member sign-up link', name => magicLink(name, 'new@example.com', 'signup'));
    must(await ghost('add member', 'POST', `${admin}/members/`, {members: [{email: 'member@example.com'}]}), 'add member');
    await flow('member sign-in link', name => magicLink(name, 'member@example.com', 'signin'));

    const roles = must(await ghost('roles', 'GET', `${admin}/roles/`), 'roles').json().roles;
    const invite = {email: 'invitee@example.com', role_id: roles.find(r => r.name === 'Contributor').id};
    await flow('staff invite', name => ghost(name, 'POST', `${admin}/invites/`, {invites: [invite]}));
    await flow('password reset', name => ghost(name, 'POST', `${admin}/authentication/password_reset/`, {password_reset: [{email: OWNER.email}]}));

    const lexical = JSON.stringify({root: {type: 'root', version: 1, direction: null, format: '', indent: 0, children: [
        {type: 'paragraph', version: 1, direction: null, format: '', indent: 0, children: [
            {type: 'text', version: 1, detail: 0, format: 0, mode: 'normal', style: '', text: 'Welcome'}
        ]}
    ]}});
    let welcome = must(await ghost('welcome emails', 'GET', `${admin}/automated_emails/`), 'welcome emails').json().automated_emails[0];
    welcome ??= must(await ghost('add welcome email', 'POST', `${admin}/automated_emails/`, {automated_emails: [
        {name: 'Free member welcome flow', slug: 'member-welcome-email-free', status: 'inactive', subject: 'Welcome', lexical}
    ]}), 'add welcome email').json().automated_emails[0];
    await flow('welcome email test', name => ghost(name, 'POST', `${admin}/automated_emails/${welcome.id}/test/`, {email: OWNER.email, subject: 'Welcome', lexical}));

    // Finish the sign-up with the link that was never delivered: Ghost then notifies the owner.
    const Database = createRequire('/var/lib/ghost/current/package.json')('better-sqlite3');
    const db = new Database('/ghost/data/gate.db');
    const {token} = db.prepare('SELECT token FROM tokens WHERE data LIKE ? ORDER BY created_at DESC').get('%new@example.com%');
    db.close();
    await flow('new member notification', name => visitor(name, 'GET', `/members/?token=${token}&action=signup`));

    for (const [name, path] of [
        ['home page', '/'], ['admin page', '/ghost/'], ['admin config', `${admin}/config/`],
        ['admin settings', `${admin}/settings/`], ['admin notifications', `${admin}/notifications/`], ['invites', `${admin}/invites/`]
    ]) {
        must(await ghost(name, 'GET', path), name);
    }
    writeFileSync(RESPONSES, JSON.stringify(responses, null, 2));
}

function assertAll() {
    const responses = JSON.parse(readFileSync(RESPONSES, 'utf8'));
    const shimLog = readFileSync('/out/shim.log', 'utf8');
    const testEmail = readFileSync('/out/test-email.txt', 'utf8');
    const ghostLog = ['/ghost/logs', '/ghost-codes/logs']
        .flatMap(dir => readdirSync(dir).map(file => readFileSync(`${dir}/${file}`, 'utf8')))
        .concat(readFileSync('/out/ghost.log', 'utf8')).join('\n');

    const failures = [];
    const check = (ok, what) => {
        if (!ok) {
            failures.push(what);
        }
    };

    const GUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
    // Microsoft's own IDs, as it sent them. Any GUID at all would be wrong: Ghost numbers its errors.
    const traces = [...new Set([...shimLog.matchAll(new RegExp(`(?:trace|correlation)[ _]id"?:"? ?(${GUID})`, 'gi'))].map(m => m[1]))];
    check(traces.length > 0, 'the Missivus log has no trace or correlation ID, so there was nothing to look for');
    const detail = {
        'tenant ID': [TENANT], 'client ID': [CLIENT], 'sender mailbox': [SENDER],
        'Microsoft trace or correlation ID': traces, 'Microsoft error text': ['AADSTS', 'Trace ID', 'error_description']
    };
    const canary = [SECRET, encodeURIComponent(SECRET), Buffer.from(SECRET).toString('base64').replace(/=+$/, '')];
    const found = (text, needles) => needles.some(n => text.toLowerCase().includes(n.toLowerCase()));
    const leaks = text => Object.entries(detail).filter(([, needles]) => found(text, needles)).map(([name]) => name);

    for (const r of responses) {
        const text = `${r.headers}\n${r.body}`;
        check(leaks(text).length === 0, `response "${r.name}" (HTTP ${r.status}) contains: ${leaks(text).join(', ')}`);
        check(!found(text, canary), `response "${r.name}" contains the secret`);
    }
    for (const [name, text] of Object.entries({'the Missivus log': shimLog, 'Ghost\'s log': ghostLog, 'the test email result': testEmail})) {
        check(!found(text, canary), `${name} contains the secret`);
    }
    check(leaks(ghostLog).length === 0, `Ghost's log contains: ${leaks(ghostLog).join(', ')}`);

    const lineFor = reference => shimLog.split('\n').find(line => line.includes(`(reference ${reference})`)) ?? '';
    for (const name of ['member sign-up link', 'member sign-in link', 'staff invite', 'welcome email test']) {
        const body = responses.find(r => r.name === name).body;
        const reference = /The email could not be sent\. [^"]*\(reference: ([0-9a-f]{8})\)/.exec(body)?.[1];
        check(reference, `response "${name}" has no reference`);
        if (reference) {
            check(lineFor(reference).includes('AADSTS'), `the Missivus log has no AADSTS code under the reference of "${name}"`);
            check(ghostLog.includes(reference), `Ghost's log does not have the reference of "${name}"`);
        }
    }
    check(/\/error\?code=\d{4,}/.test(shimLog), 'the AADSTS code in error_uri is not readable in the Missivus log');

    check(readFileSync('/out/test-email.exit', 'utf8').trim() === '1', '--test-email did not exit with 1');
    check(/^Test email failed\. .*AADSTS\d+: /m.test(testEmail), '--test-email does not show Microsoft\'s error');

    for (const failure of failures) {
        console.log(`  FAIL ${failure}`);
    }
    console.log(failures.length === 0 ? `GATE PASSED: ${responses.length} responses, all logs clean` : `GATE FAILED: ${failures.length} findings`);
    process.exit(failures.length === 0 ? 0 : 1);
}

try {
    await (process.argv[2] === 'drive' ? drive() : assertAll());
} catch (err) {
    console.log(`  ERROR ${err.message}`);
    process.exit(1);
}
