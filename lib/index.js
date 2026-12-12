/**
 * answer-variants — host half of the DSH bundle.
 *
 * Registers the browser-facing routes that drive answer variants:
 * adoption, retry, selection, cancellation and read models. All host-specific
 * work is behind the adapter; state lives in a per-profile data directory.
 *
 * Data directory: ANSWER_VARIANTS_DATA_DIR, or <home>/.dsh/answer-variants.
 * The client half (version controls) is added in task 07.
 */
import os from 'node:os';
import path from 'node:path';
import { AnswerVariantsService } from "./application/service.js";
import { RetryCoordinator } from "./application/retry.js";
import { createDshAdapter } from "./host/dsh-adapter.js";
import { createRoutes } from "./host/routes.js";
import { VersionRepository } from "./storage/version-repository.js";
import { AnswerStyleRepository } from "./storage/answer-styles.js";
import { createStyleRoutes } from "./host/style-routes.js";
export const name = 'answer-variants';
/**
 * `connection` owns the /api channel (trust + browser auth); the other services
 * are what the adapter uses to read session logs, create candidates and scope
 * guidance.
 */
export const inject = ['connection', 'agents', 'sessions', 'sessionPersistence', 'agentDefaultModel', 'systemPrompt', 'llm'];
export function dataDirectory() {
    return process.env.ANSWER_VARIANTS_DATA_DIR ?? path.join(os.homedir(), '.dsh', 'answer-variants');
}
export function apply(ctx) {
    const adapter = createDshAdapter(ctx);
    const repository = new VersionRepository({ root: dataDirectory() });
    const coordinator = new RetryCoordinator({ repository, adapter });
    const service = new AnswerVariantsService({ repository, adapter, coordinator });
    for (const route of [...createRoutes(service), ...createStyleRoutes(new AnswerStyleRepository(dataDirectory()))]) {
        ctx.effect(() => ctx.connection.fetch.register({
            path: route.path,
            methods: route.methods,
            requestBody: route.requestBody,
            fetch: route.fetch,
        }), `answer-variants: ${route.path}`);
    }
    // Startup recovery: runs that were live when the host died cannot be observed
    // any more, so they are marked RECOVERY_REQUIRED instead of being replayed.
    void (async () => {
        try {
            const conversations = await repository.initializeIndex();
            for (const conversation of conversations) {
                try {
                    const marked = await coordinator.recover(conversation.id, conversation);
                    if (marked.length > 0)
                        console.log(`answer-variants: marked ${marked.length} run(s) RECOVERY_REQUIRED in ${conversation.id}`);
                }
                catch (error) {
                    console.warn('answer-variants: recovery failed for', conversation.id, String(error));
                }
            }
        }
        catch (error) {
            console.warn('answer-variants: startup recovery failed:', String(error?.message ?? error));
        }
    })();
    ctx.effect(() => () => {
        void adapter.close().catch(() => undefined);
    }, 'answer-variants: adapter cleanup');
    console.log(`answer-variants host active, data dir: ${dataDirectory()}`);
}
