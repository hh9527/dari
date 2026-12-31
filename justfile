# dari 的开发与本地集成命令。

# 显示可用命令。
default:
    @just --list

# 把编辑器查询同步进本机 Helix（HELIX_DIR 可覆盖配置目录，QUERIES_DIR 可覆盖查询目录）。
install-into-helix:
    #!/usr/bin/env bash
    set -euo pipefail
    HELIX_DIR="${HELIX_DIR:-$HOME/.config/helix}"
    RUNTIME="$HELIX_DIR/runtime"
    FROM="${QUERIES_DIR:-../lab-ontology/tree-sitter-dari/queries}"
    TO="$RUNTIME/queries/dari"
    [ -d "$RUNTIME" ] || { printf '找不到 Helix runtime：%s\n' "$RUNTIME" >&2; exit 1; }
    [ -d "$FROM" ] || { printf '找不到查询目录：%s（可通过 QUERIES_DIR 指定 tree-sitter-dari/queries）\n' "$FROM" >&2; exit 1; }
    mkdir -p "$TO"
    changed=0
    for name in highlights indents textobjects; do
      file="$FROM/$name.scm"
      [ -f "$file" ] || continue
      cmp -s "$file" "$TO/$name.scm" 2>/dev/null && continue
      [ -f "$TO/$name.scm" ] && cp "$TO/$name.scm" "$TO/$name.scm.bak"
      cp "$file" "$TO/$name.scm"
      changed=1
      printf '更新 dari/%s.scm\n' "$name"
    done
    [ "$changed" -eq 0 ] && printf 'dari 查询已是最新\n'
    [ -f "$RUNTIME/grammars/dari.so" ] || printf '提示：缺少 %s/grammars/dari.so，可运行 hx --grammar build\n' "$RUNTIME"
    grep -q 'name = "dari"' "$HELIX_DIR/languages.toml" 2>/dev/null || printf '提示：%s/languages.toml 缺少 dari 的语言配置\n' "$HELIX_DIR"
    printf '完成：查询已同步到 %s，重启 hx 后生效\n' "$TO"

# 用同一 IC 模型验证查询前端、证明回执和实际 SQL。
[positional-arguments]
test-query model:
    #!/usr/bin/env bash
    set -euo pipefail
    node tests/query-syntax-boundary-test.ts
    node tests/query-compiler-boundary-test.ts
    node tests/semantic-results-test.ts
    node tests/surface-query.ts "$1"
    node tests/query-only.ts "$1"
    node tests/surface-host.ts "$1"
    node tests/surface-relations.ts "$1"
    node tests/surface-key-matches.ts "$1"
    node tests/surface-kpi.ts "$1"
    node tests/semantic-optional-groups.ts "$1"
    node tests/semantic-scan-roles.ts "$1"
    node tests/semantic-unions.ts "$1"
    node tests/latest.ts "$1"
    node tests/units-or.ts "$1"
    node tests/projected-partition-avg.ts "$1"
    node tests/semantic-pivot.ts "$1"
    node tests/semantic-ranking.ts "$1"
    node tests/semantic-pair.ts "$1"
