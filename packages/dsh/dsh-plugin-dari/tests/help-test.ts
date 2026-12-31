import assert from 'node:assert/strict';
import {dariHost} from '@local/dari-model';
import {canonicalManualId, createManuals, createSkillContent} from '../src/help-files.ts';

const manuals = createManuals();
const skill = createSkillContent(manuals);
assert(!manuals.has('help::LOCAL'));
assert.equal(canonicalManualId('faq::UNION_BY_TRAIT'), 'faq::WORK_WITH_DATASET');
const datasetGuide = manuals.get('faq::WORK_WITH_DATASET')!.body;
for (const op of ['from', 'narrow', 'filter_in!', 'connect']) assert(datasetGuide.includes(op + '('), op);
assert(!datasetGuide.includes('from_union!'));
assert(!manuals.has('ops::union_all!'));
const unsupported = /union_all!|\+\s*\?[A-Za-z_]/;
assert.doesNotMatch(skill, unsupported);
for (const [id, manual] of manuals) assert.doesNotMatch(manual.body, unsupported, id);
assert.match(datasetGuide, /demo::Base \+ demo::WithParts/);
for (const op of ['narrow', 'filter_in!']) assert(manuals.has('ops::' + op), op);
assert(!manuals.has('ops::from_union!'));
assert.match(manuals.get('ops::time_windows')?.body ?? '', /TimeUnit::Hour/);
for(const op of ['time_window','time_windows'])assert.match(manuals.get('ops::'+op)!.body,/1\.\.50/);
assert(!skill.includes('query_local!'));
assert.match(skill, /group_by/);
assert.match(skill, /用 `&&` 表示且、`\|\|` 表示或、`!` 表示取反/);
assert.match(skill, /`or` 和 `unwrap_or` 用于 `Option\(T\)` 兜底/);
assert.match(skill, /\$\.category/);
assert.match(skill, /一个业务问题一份分析稿/);
assert.match(skill, /## 算子清单/);
const figures = manuals.get('help::FIGURES')!;
assert(skill.includes(`## ${figures.title}\n\n${figures.body}`));
assert.match(manuals.get('ops::pivot')?.body ?? '', /\|> pivot\(/);
for (const name of ['semi_join', 'anti_join', 'inner_join', 'left_join']) {
  assert(!manuals.has('ops::' + name));
  assert(!skill.includes(name));
}
assert.equal(canonicalManualId('help::NULL_BOUNDS'), 'syntax::query!');
assert.equal(canonicalManualId('syntax::query_remote!'), 'syntax::query!');
assert(!manuals.has('syntax::query_remote!'));
assert(manuals.has('syntax::query!'));
assert.equal(canonicalManualId('help/remote-relations'), 'ops::connect');
assert(!manuals.has('ops::fit_to_viewport'));
assert(!manuals.has('ops::viewport'));
assert(!manuals.has('ops::truncate'));
assert(!manuals.has('ops::truncate_per'));
assert.match(manuals.get('ops::fit_to_view')!.body, /faq::INTERMEDIATE_QUERY/);
assert.match(manuals.get('ops::time_bucket')!.body, /HourOfDay/);
assert.match(skill, /系统提示中列出的领域预读条目/);
assert.doesNotMatch(skill, /dari\.json|help::<domain>/);
assert.doesNotMatch(skill, /\bic::/);
const stripCatalogs = (text: string) => text.replaceAll('help::<domain>::DATASETS', '').replaceAll('help::<domain>::DOMAIN_DEFAULTS', '').replaceAll('help::<domain>::TYPES', '').replaceAll('help::UNITS', '');
assert.doesNotMatch(stripCatalogs(skill), /help::|query_local!|每个顶层/);
assert(!manuals.has('ops::join'));
assert.deepEqual([...manuals.keys()].filter(id=>/^figures::[A-Z]/.test(id)).sort(),
  [...dariHost.components].map(name=>'figures::'+name).sort());
const listed = [...skill.matchAll(/`(syntax|ops|figures)::\{([^}]+)\}`/g)]
  .flatMap(([, namespace, names]) => names.split(', ').map(name => namespace + '::' + name));
listed.push(...[...skill.matchAll(/^\| `(figures::\w+)` \| [^|\n]+ \| [^|\n]+ \|$/gm)].map(match => match[1]));
listed.push(...[...skill.matchAll(/^- .* `(faq::[A-Z_]+)`$/gm)].map(match => match[1]));
assert.deepEqual(listed.sort(), [...manuals.keys()].filter(id => !id.startsWith('help::')).sort());
for (const {id, title, body} of manuals.values()) {
  assert(title && body);
  for (const [target] of stripCatalogs(body).matchAll(/(?:help|syntax|faq|ops|figures)::[A-Za-z_][A-Za-z_0-9]*!?/g)) {
    assert(manuals.has(target), `${id} links to ${target}`);
  }
  assert(body.split('\n').length + 2 <= 100, id);
  if (id.startsWith('faq::')) assert(skill.includes(title), id);
  if (!id.startsWith('help::')) assert(!skill.includes(body), id);
  assert(!body.includes('query_local!'), id);
}
console.log('Guide indexes all references and questions once, and all entry links resolve');
