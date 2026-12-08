/**
 * Missivus for Ghost — send Ghost transactional email through the Microsoft Graph API.
 *
 * The shim is its own process, so what matters is whether Node.js still supports the line it runs
 * on, not which lines Ghost accepts.
 *
 * @link    https://github.com/Missivus/missivus-ghost
 * @license https://www.gnu.org/licenses/gpl-3.0.html GPL v3 or later
 */

/**
 * LTS lines: the last day of support (github.com/nodejs/Release, schedule.json) and the lowest
 * patch that is not warned about.
 */
const LTS_LINES: Partial<Record<number, {endOfLife: string; floor: readonly [number, number]}>> = {
    22: {endOfLife: '2027-04-30', floor: [23, 5]},
    24: {endOfLife: '2028-04-30', floor: [22, 3]},
    26: {endOfLife: '2029-04-30', floor: [13, 1]}
};
const OLDEST_LINE = 22;
const USE = 'Use a current Node.js 22, 24 or 26.';

export interface NodeSupport {
    action: 'ok' | 'warn' | 'refuse';
    /** One line for the operator; empty when there is nothing to say. */
    message: string;
}

/**
 * Refuses only what was already unsupported when this version was released. Anything that happens
 * later, such as a line reaching its end of life, is a warning: a date must not stop a site's email.
 */
export function nodeSupport(version: string, now = new Date()): NodeSupport {
    const [major = 0, minor = 0, patch = 0] = version.split('.').map(part => parseInt(part, 10));
    if (!(major >= OLDEST_LINE) || major % 2 === 1) {
        return {action: 'refuse', message: `Node.js ${version} is not a supported LTS release. ${USE}`};
    }
    const line = LTS_LINES[major];
    if (line === undefined) {
        return {action: 'warn', message: `Missivus has not been tested on Node.js ${version}. ${USE}`};
    }
    if (now.toISOString().slice(0, 10) > line.endOfLife) {
        return {action: 'warn', message: `Node.js ${String(major)} support ended on ${line.endOfLife}. Move to a newer LTS release.`};
    }
    const [floorMinor, floorPatch] = line.floor;
    if (minor < floorMinor || (minor === floorMinor && patch < floorPatch)) {
        return {
            action: 'warn',
            message: `Node.js ${version} is missing updates. Use ${String(major)}.${String(floorMinor)}.${String(floorPatch)} or later.`
        };
    }
    return {action: 'ok', message: ''};
}
