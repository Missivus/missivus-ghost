/**
 * Missivus for Ghost — send Ghost transactional email through the Microsoft Graph API.
 *
 * `missivus-ghost --test-email <address>`: the one place Microsoft's answer is shown instead of
 * logged. Whoever can run it can already read the configuration it uses.
 *
 * @link    https://github.com/Missivus/missivus-ghost
 * @license https://www.gnu.org/licenses/gpl-3.0.html GPL v3 or later
 */
import type {Logger} from '@missivus/graph-transport';
import type {ShimConfig} from './config.ts';
import {configurationProblem} from './config.ts';
import type {DeliverDependencies} from './deliver.ts';
import {buildMailer, buildRedactor} from './deliver.ts';
import {errorMessage} from './smtp-server.ts';

export interface TestEmailResult {
    success: boolean;
    message: string;
}

/**
 * The fallback is deliberately ignored: a test that quietly succeeded over SMTP would tell the
 * operator nothing about whether their Entra app registration works.
 */
export async function sendTestEmail(
    config: ShimConfig,
    to: string,
    logger: Logger,
    deps: DeliverDependencies = {}
): Promise<TestEmailResult> {
    if (!/^[^\s@<>,;:"]+@[^\s@<>,;:"]+$/.test(to)) {
        return {success: false, message: 'That is not a valid email address.'};
    }
    const problem = configurationProblem(config);
    if (problem !== '') {
        return {success: false, message: problem};
    }
    const mime = [
        `From: ${config.sender}`,
        `To: ${to}`,
        'Subject: Missivus test email from Ghost',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'This is a test email sent by Missivus for Ghost through the Microsoft Graph API.',
        'If you are reading it, Ghost can send email.',
        ''
    ].join('\r\n');
    try {
        await buildMailer(config, logger, deps).sendMime(Buffer.from(mime));
    } catch (err) {
        return {success: false, message: buildRedactor(config).redact(errorMessage(err))};
    }
    return {success: true, message: `Test email sent to ${to}. Microsoft accepted it — check the inbox to confirm delivery.`};
}
