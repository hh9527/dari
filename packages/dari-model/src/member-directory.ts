export type DirectoryMember = {
  kind: 'dimension' | 'measure';
  symbol: string;
  type: string;
  label?: string;
  observation?: boolean;
  badges?: readonly string[];
  variants?: readonly string[];
  variantLabels?: Readonly<Record<string, string>>;
  convertTargets?: readonly string[];
};

export function memberRole(member: Pick<DirectoryMember, 'kind' | 'observation'>) {
  return member.kind === 'measure' || member.observation ? 'measure' : 'attribute';
}

export function enumHint(member: Pick<DirectoryMember, 'variants' | 'variantLabels'>): string | undefined {
  if (!member.variants?.length || member.variants.length > 8) return;
  return '取值 ' + member.variants.map(v => {
    const name = v.split('::').at(-1)!;
    const label = member.variantLabels?.[name];
    return label && label !== name ? `${name}(${label})` : name;
  }).join(' / ');
}

function inlineMemberHints(member: DirectoryMember): string[] {
  const hints: string[] = [];
  const values = enumHint(member);
  if (values) hints.push(values);
  if (member.convertTargets?.length) {
    hints.push('可换算 ' + member.convertTargets.join(' / '));
  }
  return hints;
}

export function memberDirectory(dataset: string, members: readonly DirectoryMember[], level: number, matched = false, notes: readonly string[] = []): string[] {
  if (!members.length) return [];
  const heading = '#'.repeat(level);
  const lines = [heading + ' `' + dataset + '::*`' + (matched ? ' · 命中成员' : ''), '',
    '将 `*` 替换为成员名即可传给 info，例如 `' + dataset + '::' + members[0].symbol + '`。'];
  if (notes.length) lines.push('', ...notes);
  for (const kind of ['attribute', 'measure'] as const) {
    const entries = members.filter(member => memberRole(member) === kind).sort((a, b) => a.symbol.localeCompare(b.symbol));
    if (!entries.length) continue;
    lines.push('', heading + '# ' + kind + 's', '', ...entries.map(member => {
      const hints = inlineMemberHints(member);
      return '- `' + member.symbol + ': ' + member.type + '`'
        + (member.observation ? ' · 单次观测' : '')
        + (member.badges?.length ? ' · ' + member.badges.join('、') : '')
        + (hints.length ? ' · ' + hints.join(' · ') : '')
        + (member.label && member.label !== member.symbol ? ' · ' + member.label.replace(/[\r\n`]/g, ' ') : '');
    }));
  }
  if (members.some(m => m.observation)) lines.push('', '单次观测按采样记录取值。同一对象同一天可有多次观测，按日等权时先按对象和自然日求日均。');
  return lines;
}
