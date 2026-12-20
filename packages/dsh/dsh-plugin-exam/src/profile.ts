export type Boundary = {tools: string[]; pathSuffix?: string; resultPrefix?: string};
export type Rule = {
  metric: 'calls' | 'failures' | 'durationRatio';
  tool?: string;
  bands: {gte?: number; gt?: number; points: number}[];
};
export type Scoring = {incorrect: number; bonus: number; cap: number; rules: Rule[]};
export type Profile = {
  version: 1;
  agentPreset?: string;
  reportDir?: string;
  questionTimeoutSeconds?: number;
  stages: {name: string; start?: Boundary}[];
  failurePrefixes?: Record<string, string>;
  scoring?: Scoring;
};

const named = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const numeric = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function parseProfile(json: string): Profile {
  const value = JSON.parse(json) as Profile;
  if (value?.version !== 1 || (value.agentPreset !== undefined && !named(value.agentPreset)) ||
    !Array.isArray(value.stages) || !value.stages.length ||
    value.stages.some((stage, index) => {
      if (!stage || !named(stage.name)) return true;
      const start = stage.start;
      if (index === 0) return start !== undefined;
      return !start || !Array.isArray(start.tools) || !start.tools.length || !start.tools.every(named) ||
        (start.pathSuffix !== undefined && !named(start.pathSuffix)) ||
        (start.resultPrefix !== undefined && !named(start.resultPrefix));
    }) || new Set(value.stages.map(stage => stage.name)).size !== value.stages.length) {
    throw Error('配置须包含 version: 1 和名称唯一的 stages，首阶段从作答开始，其余阶段须指定 start');
  }
  if (value.reportDir !== undefined && (!named(value.reportDir) || value.reportDir.includes('\0'))) {
    throw Error('reportDir 须为有效的报告目录路径');
  }
  if (value.questionTimeoutSeconds !== undefined && (!numeric(value.questionTimeoutSeconds) || value.questionTimeoutSeconds <= 0)) {
    throw Error('questionTimeoutSeconds 须为大于 0 的有限数字');
  }
  const prefixes = value.failurePrefixes;
  if (prefixes !== undefined && (!prefixes || typeof prefixes !== 'object' || Array.isArray(prefixes) ||
    !Object.entries(prefixes).every(([tool, prefix]) => named(tool) && named(prefix)))) {
    throw Error('failurePrefixes 须为工具名称到失败文本前缀的映射');
  }
  const scoring = value.scoring;
  if (scoring !== undefined && (!scoring || !numeric(scoring.incorrect) ||
    !numeric(scoring.bonus) || !numeric(scoring.cap) || !Array.isArray(scoring.rules) ||
    scoring.rules.some(rule => !rule || !['calls', 'failures', 'durationRatio'].includes(rule.metric) ||
      (rule.metric !== 'durationRatio' && !named(rule.tool)) ||
      !Array.isArray(rule.bands) || !rule.bands.length || rule.bands.some(band => !band ||
        !numeric(band.points) || !(numeric(band.gt) && band.gte === undefined ||
          numeric(band.gte) && band.gt === undefined))))) {
    throw Error('scoring 须定义各指标的分档、最终错误分、多项异常加分和上限');
  }
  return value;
}

export const defaultProfile: Profile = {version: 1, stages: [{name: '作答'}]};
