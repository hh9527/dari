# Dari 文法与生成模块

`src/syntax.telora` 定义词法、语法、错误恢复和节点名称。`src/lib.telora` 调用 Telora 标准库的 `emit_telora_bindings`，输出包含 TLX2、TPX1 和强类型 CST 访问器的 Telora 模块。

伞仓的 `just build-composition` 在隔离目录中生成 `dari/src/syntax.telora`，再与 Ontology 和模型组合编译。需要查看接口时，在伞仓执行 `just generate-dari-syntax dist/syntax.telora`。生成模块只用于构建，不提交到仓库。

修改文法时，同步检查 `binding.telora` 中的声明与表达式访问器以及 `query_ast.telora` 的查询入口。错误恢复可能产生缺少子节点的声明，访问器返回的 `Option` 必须显式处理。源文件位置在编译器内部使用 UTF-8 字节偏移，编辑器使用编译器返回的 UTF-16 范围。
