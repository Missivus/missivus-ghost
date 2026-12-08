import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nodeSupport} from './node-version.ts';

const RELEASE = new Date('2026-12-08T12:00:00Z');

for (const [action, versions] of Object.entries({
    refuse: ['16.20.2', '18.20.8', '20.20.2', '21.7.3', '23.11.0', '25.9.0', '27.0.0', '27.0.0-alpha.0.2.0', 'nonsense'],
    warn: ['22.0.0', '22.23.4', '24.22.2', '26.13.0', '28.0.0', '30.1.0'],
    ok: ['22.23.5', '22.24.0', '24.22.3', '24.23.0', '26.13.1', '26.14.0']
})) {
    for (const version of versions) {
        test(`Node ${version}: ${action}`, () => {
            const support = nodeSupport(version, RELEASE);
            assert.equal(support.action, action);
            assert.equal(support.message === '', action === 'ok');
            assert.ok(!support.message.includes('\n'));
        });
    }
}

test('a line reaching its end of life later is a warning, never a refusal', () => {
    for (const [version, lastDay, dayAfter] of [
        ['22.30.0', '2027-04-30', '2027-05-01'],
        ['24.30.0', '2028-04-30', '2028-05-01'],
        ['26.30.0', '2029-04-30', '2029-05-01']
    ] as const) {
        assert.equal(nodeSupport(version, new Date(`${lastDay}T23:00:00Z`)).action, 'ok');
        assert.equal(nodeSupport(version, new Date(`${dayAfter}T00:00:00Z`)).action, 'warn');
    }
});
