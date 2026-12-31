// Workspace-scoped ontology: domain summary, fixed knowledge cards and DARI analysis.
// Vocabulary assistance and standalone help manuals complement model facts.

export { createProjector } from '@local/dari-model';
export type { JsonValue, ProjectRule, Projector } from '@local/dari-model';
export { buildOption, CHART_WIDTH, plotHeight } from '@local/dari-model';
export { renderEchartsSvg } from '@local/dari-model';
export { renderMarkdown } from '@local/dari-model';

import { parentPort, workerData } from 'node:worker_threads';
import { createServiceHandler, runService, DeliveryRegistry } from '@local/dari/service';
import { createIntegration, createExecution, installWebHydration, ModelAbiTimeout } from '@local/dari-model';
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
    const disposeDomainHelp = agentCtx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
      const assembled = await next();
      if (!agent) return assembled;
      try {
        const entry = knowledge.ensureWorkspace({ agent });
        const prefix = `help::${entry.settings.domain}::`;
        const defaults = entry.domainDefaults;
        const catalog = `会话初期点读：dari_kg_info(${JSON.stringify({ ids: [prefix + 'DATASETS'] })})。领域类型目录：${prefix}TYPES。`;
        const text = defaults
          ? `${catalog}\n\n## 当前领域默认口径（${prefix}DOMAIN_DEFAULTS）\n\n用户明确指定的口径优先。每项任务都应遵循下文中适用的约定，包括统计范围、时间边界和结果呈现。\n\n${defaults}`
          : catalog;
        return { ...assembled, sections: [...assembled.sections,
          { name: 'dari-domain-help', order: 100, text, interpolate: false }] };
      } catch (error) {
        log(`[dari] cannot resolve domain help: ${error}`);
        return assembled;
      }
    });
    agentCtx.effect(() => disposeDomainHelp);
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
  // Each compiler worker owns one fixed model and dialect.
  const cache = new Map<string, ReturnType<NonNullable<typeof integration>['compileWithSummary']>>();
  function prepare(source: string) {
    const compiled = cache.get(source) ?? integration!.compileWithSummary(source);
    cache.delete(source);
    if (cache.size >= 8) cache.delete(cache.keys().next().value!);
    cache.set(source, compiled);
    return compiled;
  }
  port.on('message', async ({id, request}) => {
    try {
      integration ??= await createIntegration({
        model: workerData.model,
        postgresEnv: workerData.postgresEnv,
        dialect: workerData.dialect,
        checkOnly: true,
      });
      handle ??= createServiceHandler({...integration, checkSummary: source => cache.get(source)?.summary ?? integration!.checkSummary(source)});
      if (request.method !== 'check' && request.method !== 'inspect' && request.method !== 'prepare') throw Error('Invalid model worker method');
      if (request.method === 'prepare') {
        const artifact = prepare(request.source).artifact;
        port.postMessage({id, result: artifact});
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
  const deliveries = new DeliveryRegistry();
  port.once('close', () => deliveries.dispose());
  port.on('message', async ({request}) => {
    try {
      if (request.method === 'viewport') {
        port.postMessage({result: await deliveries.update(request)});
        return;
      }
      if (request.method === 'release') {
        deliveries.release(request.deliveryId);
        port.postMessage({result: {released:true}});
        return;
      }
      if (request.method !== 'resolve') throw Error('Invalid execution worker method');
      // Only this private worker port accepts compiler artifacts. The service
      // receives an already validated program and execution parameters.
      const {artifact, source, sourceDigest, model, database, ...run} = request;
      if (!artifact || typeof artifact !== 'object') throw Error('Missing compiled program');
      if (sourceDigest !== undefined && sourceDigest !== artifact.sourceDigest) throw Error('DARI source digest mismatch');
      if (source !== undefined && (typeof source !== 'string' || Buffer.byteLength(source) > 262144)) throw Error('Invalid debug source');
      if (run.contextContractId !== 'dari-context/v2') throw Error('Context contract changed; check the plan again');
      const integration = createExecution({
        model, database,
        postgresEnv: workerData.postgresEnv,
        dialect: workerData.dialect,
        uql: await loadUqlExecutor(workerData.uqlExecutor, {model}),
      }, artifact, source);
      const close = () => void integration.close().catch(error => console.error('DARI execution close failed', error));
      let retained: string | undefined;
      try {
        const result = await createServiceHandler(integration, integration.program, deliveries, close)(run);
        if (result && typeof result === 'object' && 'answerWidgets' in result && Array.isArray(result.answerWidgets) &&
            result.answerWidgets.some(w => w.interactive === 'viewport') && 'deliveryId' in result && typeof result.deliveryId === 'string') retained = result.deliveryId;
        port.postMessage({result});
      } catch (error) {
        if (retained) deliveries.release(retained);
        throw error;
      } finally {
        if (!retained) close();
      }
    } catch (error) {
      port.postMessage({error: error instanceof Error ? error.message : String(error)});
    }
  });
}
