import type {PlannedQuestion} from './report.ts';
import {readFileSync, realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve} from 'node:path';

export type TaskFile = {name: string; path: string};

function sections(text) {
  const out = {};
  for (const part of text.split(/^## /m).slice(1)) {
    const nl = part.indexOf('\n');
    if (nl < 0) out[part.trim()] = '';
    else out[part.slice(0, nl).trim()] = part.slice(nl + 1).trim();
  }
  return out;
}

export function taskPlan(workspace: string, tasks: TaskFile[]): PlannedQuestion[] {
  if (!isAbsolute(workspace ?? '')) throw Error('无法识别考官工作区');
  const directory = realpathSync(workspace);
  return tasks.flatMap(({name, path}, task_index) => {
    if (!name?.trim() || !path?.trim() || isAbsolute(path) || path.split(/[\\/]/).includes('..')) {
      throw Error('任务需要名称及相对于考官工作区的文件路径');
    }
    const file = realpathSync(resolve(directory, path));
    const offset = relative(directory, file);
    if (isAbsolute(offset) || offset === '..' || offset.startsWith('../')) {
      throw Error('任务路径指向考官工作区以外：' + path);
    }
    const task_id = name;
    const content = readFileSync(file, 'utf8').trim();
    if (name === '_OPENING') {
      if (!content) throw Error('开场白文件为空：' + path);
      return [{task_index, task_id, task_path: offset, question_number: 0, question_count: 1, text: content}];
    }
    const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
    const type = frontmatter?.match(/^type:\s*([^\r\n#]+)(?:#.*)?$/m)?.[1]?.trim().replace(/^["']|["']$/g, '');
    const sec = sections(content);
    const followups = Object.keys(sec).filter(key => /^追问 \d+$/.test(key));
    const question_count = followups.length + 1;
    if (!sec['任务']) throw Error('任务文件缺少任务正文：' + path);
    return Array.from({length: question_count}, (_, question_number) => {
      const intro = sec['进入'] ? '\n\n' + sec['进入'] : '';
      const text = question_number === 0 ? '任务 ' + name + '：' + sec['任务'] + intro : sec['追问 ' + question_number];
      if (!text) throw Error('追问编号须连续且正文非空：' + name);
      return {task_index, task_id, task_path: offset, question_number, question_count,
        question_type: type || undefined, text};
    });
  });
}
