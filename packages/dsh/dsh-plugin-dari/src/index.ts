// Workspace-scoped ontology: domain summary, fixed knowledge cards and DARI analysis.
// Vocabulary assistance and standalone help manuals complement model facts.

export { createProjector } from '@local/dari-model';
export type { JsonValue, ProjectRule, Projector } from '@local/dari-model';
export { buildOption, CHART_WIDTH, plotHeight } from '@local/dari-model';
export { renderEchartsSvg } from '@local/dari-model';
export { renderMarkdown } from '@local/dari-model';

import { parentPort, workerData } from 'node:worker_threads';
import { createServiceHandler, runService } from '@local/dari/service';
import { createIntegration, installWebHydration, ModelAbiTimeout } from '@local/dari-model';
import { createKnowledge } from '@local/dari-model';
import { loadUqlExecutor } from '@local/dari-model';
import type { ModelDialect } from '@local/dari-model';
import { createManuals, createSkillContent } from './help-files.ts';
import { createTimeContext } from '@local/dari-model';
import { guidedTools } from './guided-tools.ts';
import { sanitizeLosslessJson } from './lossless-json.ts';
import { createTools } from './tools.ts';
import { createVaRuntime } from './va.ts';
import { installVocabularyHelper } from './va-helper.ts';
import type { LogFn, PluginContext } from '@local/dari-model';
import type { PluginConfig } from '@local/dari-model';

export const inject: string[] = [];

export function apply(ctx: PluginContext, config: PluginConfig = {}): void {
  const log: LogFn = (message) => {
    try {
      const logger = ctx.logger;
      if (logger?.info) logger.info(message);
      else console.error(message);
    } catch {
      console.error(message);
    }
  };

  if (config.webHydration === true) {
    const mount = (webCtx: PluginContext) => {
      installWebHydration({ ctx: webCtx, config, log });
    };
    if (typeof ctx.inject === 'function') {
      ctx.inject(['webServer', 'attachments'], mount);
    } else {
      mount(ctx);
    }
    return;
  }

  const mountAgent = (agentCtx: PluginContext) => {
    const manuals = createManuals();
    const skillContent = config.vocabularyHelper ? undefined : createSkillContent(manuals);
    const knowledge = createKnowledge({ ctx: agentCtx, log, config, skillContent });
    agentCtx.effect(() => knowledge.dispose);
    if (config.vocabularyHelper === true) {
      installVocabularyHelper({ ctx: agentCtx, knowledge, log, config });
      return;
    }

    agentCtx.systemPrompt?.suppressRuntimeContext?.();
    const timeContext = createTimeContext({ ctx: agentCtx, log });
    timeContext.install();

    const va = createVaRuntime({ ctx: agentCtx, log, config });

    const definitions = createTools({ knowledge, va, timeContext, log, config, attachments:()=>agentCtx.get('attachments'), approval:()=>agentCtx.get('approval'), filePolicy:()=>agentCtx.get('sandboxPolicy') });
    agentCtx.effect(() => definitions.dispose);
    for (const definition of guidedTools(definitions, knowledge, manuals, definitions.infoContracts)) {
      const wrapped = {
        ...definition,
        async execute(raw: never, exec: Parameters<typeof definition.execute>[1]) {
          return sanitizeLosslessJson(await definition.execute(raw, exec));
        },
      };
      const dispose = agentCtx.tools?.register(wrapped);
      if (typeof dispose === 'function') agentCtx.effect(() => dispose);
    }
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['tools', 'systemPrompt'], mountAgent);
  } else {
    mountAgent(ctx);
  }
}

// Finite host capabilities consumed by the isolated DARI service.
export {dariHost} from '@local/dari-model';

export {createIntegration,createViewportHandler,createReportHandler,DARI_REPORT_PATH,acceptWebSocketUpgrade,installWebHydration} from '@local/dari-model';

// 同一个 bundle 既是 DSH 插件，也是它拉起的 DARI service；由环境变量区分角色。
if (process.env.DARI_SERVICE === '1') {
  // 先清掉标记：--integration 若指向本文件，导入时不能再次进入 service 模式。
  delete process.env.DARI_SERVICE;
  const argv = process.argv.slice(2);
  const custom = argv.includes('--integration');
  await runService(argv, custom ? undefined : async (flags) => {
    const options = JSON.parse(flags.options ?? '{}') as { model?: string; postgresEnv?: string; dialect?: ModelDialect; uqlExecutor?: string };
    return createIntegration({ model: options.model, database: flags.database, postgresEnv: options.postgresEnv, dialect: options.dialect,
      uql: await loadUqlExecutor(options.uqlExecutor, { model: options.model }) });
  });
}

if (parentPort && workerData?.dariModelWorker === true) {
  const port = parentPort;
  let integration: Awaited<ReturnType<typeof createIntegration>> | undefined;
  let handle: ReturnType<typeof createServiceHandler> | undefined;
  port.on('message', async ({id, request}) => {
    try {
      integration ??= await createIntegration({
        model: workerData.model,
        postgresEnv: workerData.postgresEnv,
        dialect: workerData.dialect,
        checkOnly: true,
      });
      handle ??= createServiceHandler(integration);
      if (request.method !== 'check' && request.method !== 'inspect' && request.method !== 'prepare') throw Error('Invalid model worker method');
      if (request.method === 'prepare') {
        integration.bridge.startProofs();
        try {
          await createServiceHandler(integration)({...request, method: 'check'});
          port.postMessage({id, result: integration.bridge.proofs()});
        } finally {
          integration.bridge.resetProofs();
        }
      } else {
        port.postMessage({id, result: await handle(request)});
      }
    } catch (error) {
      const abiTimeout = integration?.modelAbiTimeout() ?? (error instanceof ModelAbiTimeout ? error.modelAbiOperation : undefined);
      port.postMessage({id, error: abiTimeout ? 'Model ABI request timed out' : error instanceof Error ? error.message : String(error), abiTimeout});
    }
  });
}

if (parentPort && workerData?.dariExecutionWorker === true) {
  const port = parentPort;
  port.on('message', async ({request}) => {
    try {
      const integration = await createIntegration({
        proofs: request.proofs,
        database: request.database,
        postgresEnv: workerData.postgresEnv,
        dialect: workerData.dialect,
        uql: await loadUqlExecutor(workerData.uqlExecutor, { model: request.model }),
      });
      try {
        const result = await createServiceHandler(integration)(request);
        await integration.close();
        port.postMessage({result});
      } catch (error) {
        await integration.close();
        throw error;
      }
    } catch (error) {
      port.postMessage({error: error instanceof Error ? error.message : String(error)});
    }
  });
}
