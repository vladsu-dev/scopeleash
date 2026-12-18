# ScopeLeash

**面向编程代理的范围收据。** 在第一次编辑前约定影响范围，然后用真实 Git diff
核对它是否仍在这份约定之内。

提示词和技能可以要求代理留在范围内。ScopeLeash 记录“范围内”究竟指什么，并把
工作树变成确定性的 PASS 或 FAIL。它检查的是 Git，而不是代理自己的说法，所以
适用于任何代理或编辑器。

## 工作流程

用户在仓库根目录的终端中开立许可证：

```sh
scopeleash start "Fix discount rounding" \
  --allow src/discount.js --allow 'test/**' --max-added 30
```

当前工作树成为基线。之前已有的未提交改动不属于这份许可证的 diff。之后代理
照常工作。

编辑完成后，代理或用户检查真实改动：

```sh
scopeleash check
```

下面是代理还改动了未授权文件时的收据示例：

```text
ScopeLeash  sl-20261218230438-537113  FAIL
Intent: Fix discount rounding

  ✗ added           +1 -0  src/currency.js
  ✓ modified        +1 -0  src/discount.js

SCOPE LEAKS (1)
  ✗ src/currency.js — no --allow rule covers this path

Verdict: FAIL — 1 scope leak.
```

如果额外改动确实必要，由用户扩展约定并记录原因：

```sh
scopeleash widen --allow src/currency.js \
  --reason "Receipts need the shared USD formatter"
```

只能增加：`widen` 不能删除禁止规则，也不能降低预算。下一次 `check` 可以通过，
而 `scopeleash close` 会把最终收据和修订历史存入 `.scopeleash/ledger.jsonl`。

## 插件提供什么

这个仅宿主端的 DeepSeek Harness bundle 注册一个名为 `scopeleash` 的工具，
包含两个操作：

| 操作 | 作用 |
| --- | --- |
| `status` | 显示当前许可证：意图、允许和禁止路径、预算、基线与修订记录。 |
| `check` | 运行与 CLI 相同的 Git 验证并返回收据。 |

该工具帮助代理理解自己的约定并检查自己的工作。它有意不提供创建、扩展、
放弃或关闭许可证的操作。当改动需要新的约定时，代理应报告发现，并请用户在
仓库中运行 `scopeleash widen` 或 `scopeleash close`。

给代理的典型指令：

> 编辑前调用 `scopeleash` 的 `status`；声明完成前调用 `check`。如果结果为
> FAIL，修正当前约定内的内容或报告发现；绝不要尝试绕过许可证。

## 安装

该 bundle 发布在 npm 包 `scopeleash` 中；源代码和发布版本位于
[vladsu-dev/scopeleash](https://github.com/vladsu-dev/scopeleash)。在
DeepSeek Harness 中，可通过 **Plugins → Add plugin** 选择本地仓库目录安装
（或通过 `plugin_manager` 的 `install_bundle` 安装）。包在 `package.json`
中声明了宿主 bundle 补丁，包含图标以及 `locale/` 中的英语、俄语和中文说明。

CLI 需要 Node.js 22+ 和 Git 2.40+，没有第三方运行时依赖。从 npm 安装：

```sh
npm install --global scopeleash
```

若使用本地仓库副本，请运行 `npm install --global .`。

## 权限、数据与限制

- 在宿主进程中本地运行，使用仓库本地的 Git 可执行文件。没有网络调用、账号、
  API 密钥或遥测。
- `status` 读取许可证。`check` 与 CLI 类似，可能在 `.scopeleash/` 下创建临时
  index 文件、刷新 `.scopeleash/.gitignore`，并向仓库的 Git 对象数据库写入
  快照和空树的松散对象。它从不修改当前许可证，也不改变你真实的 Git index 或
  HEAD。
- `.scopeleash/` 自动忽略，并且不纳入 diff。
- 适用于与代理会话关联的仓库，即使会话位于嵌套子目录中。

ScopeLeash 是协作式审计约束，不是沙箱，也不是防篡改的授权系统。它不判断代码
质量、不运行测试、也不阻止写入。依赖检查只覆盖被改动的 `package.json` 和
`requirements*.txt` 中的直接具名依赖。完整限制见
[安全模型](../docs/SECURITY-MODEL.md) 和 [README](../README.md)。

子模块工作树（以及被快照记为 gitlink 的未跟踪嵌套 Git 仓库）不会被递归快照：
干净的指针会作为普通改动路径检查，但内部未提交的改动会得到 `NO VERDICT`，
而不是静默的 PASS。Git 属性和 index 标志无法隐藏已落盘的文本改动或行数；
按字节判定的二进制文件计入文件总数，但不计行数。

## 许可证

MIT © ScopeLeash contributors.
