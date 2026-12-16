# dsh-tree-session

为 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) `0.2.1-rc.2` 提供树状会话的插件。

每个会话属于一棵树，而不是平铺列表：每个已完成轮次下方都有分叉栏，分支默认隐藏在侧栏外，整棵树可以在可平移/缩放的“会话地图”标签页中查看。分支只保存自己的增量后缀，不会在磁盘上重复前缀历史。

> **状态：** 已针对 DSH `0.2.1-rc.2` 在 Windows 上开发并验证。三个 UI 替换包是基于对应官方 UI 版本 fork 的副本，DSH 升级时需要同步更新。

## 截图

轮尾分叉栏（对话视图）：

![轮尾分叉栏](https://github.com/SSNSS-GH/dsh-tree-session/raw/main/docs/screenshots/turn-branch-bar.png)

会话地图（树视图、空分支、删除分支）：

![会话地图](https://github.com/SSNSS-GH/dsh-tree-session/raw/main/docs/screenshots/session-map.png)

## 功能

- **树状会话模型**：根会话可在任意已完成轮次分叉，分支还可以继续分叉。
- **每轮分叉栏**：每个已完成轮次下方显示分叉栏；官方重复的分支按钮被禁用。
- **分支不进侧栏**：分支不会挤占侧栏列表，但可以通过分叉栏和会话地图进入。
- **会话地图**：独立“会话地图”标签页，支持拖动平移、滚轮缩放、点击卡片进入/切换会话、空分支删除、待回答问题高亮。
- **增量持久化**：根/普通会话继续存放在官方 `sessions` 目录；分支会话只把自身后缀写入 `tree-sessions`，通过 parent 链还原前缀。
- **提问能力**：`branch_question` 与官方 `ask_user_question` 的 schema/output 一致，可在分支和子代理中使用；待回答时标签页出现黄色 `!` / `!N` 徽标，地图卡片高亮。
- **子代理树**：continuable 子代理以虚线卡片/连线显示；删除分支会级联删除树文件和对应子代理日志。
- **不改官方文件**：插件是 DSH bundle，通过 bundle patch 禁用官方 persistence/UI row，再挂载自带的替换包，官方文件保持原样。

## 包结构

`dsh-tree-session` 是发布到 npm 的单个包，内部打包了 4 个运行时包：

| 内部包 | 作用 |
| --- | --- |
| `dsh-tree-session-persistence` | 官方 JSONL persistence 的 fork + 前缀增量树存储 |
| `dsh-tree-session-ui-conversation` | 官方 UI conversation 的 fork（地图视图、隐藏输入框、分支视图） |
| `dsh-tree-session-ui-chat` | 官方 UI chat 的 fork（轮尾分叉栏接入） |
| `dsh-tree-session-ui-workspace` | 官方 UI workspace 的 fork（隐藏分支、直达打开路由） |

根目录的 `cordis.patch.yml` 是 bundle patch：禁用官方 4 个 row（`session-persistence-jsonl`、`ui-conversation`、`ui-chat`、`ui-workspace`），插入 5 个替换 row。

## 环境要求

- DSH **`0.2.1-rc.2`**（精确版本，通过 `engines.dsh` 约束）
- Node.js `^22.19.0 || >=24.0.0`（与 DSH 要求一致）
- 一个 DSH profile（如 `web` 或 `desktop`）

## 安装

### 从 npm 安装（推荐）

```bash
dsh plugin --profile web add dsh-tree-session
```

安装后重启 DSH，让 host 侧 persistence 和 UI row 重新挂载。

DSH Desktop 的保留 profile 建议直接在应用内“插件”页面安装；若使用命令行，请先完全退出 DSH，再对 desktop profile 执行（如 `dsh plugin --profile desktop add dsh-tree-session`）。

### 从本地 tarball 安装

```bash
dsh plugin --profile web add ./dsh-tree-session-0.4.0.tgz
```

`dsh plugin add` 会自动把依赖写入 profile 的 `package.json`，并将该 bundle 追加到 `dsh.profile.bundles`。

### 从 GitHub Release 安装

推送 `v*` tag 时，GitHub Actions 会自动构建 tarball 并创建/更新 Release。也可以直接用 Release 附件 URL 安装：

```bash
dsh plugin --profile web add https://github.com/SSNSS-GH/dsh-tree-session/releases/download/v0.4.0/dsh-tree-session-0.4.0.tgz
```

### 验证

```bash
dsh --profile web --dump-config
```

组合配置中应出现替换 row（`tree-session-persistence`、`dsh-tree-session`、`ui-conversation-tree`、`ui-chat-tree`、`ui-workspace-tree`），并且 4 个官方 row 为 `disabled: true`。

## 使用

- **轮次分叉**：在任意已完成轮次下使用分叉栏，点“+ 新分支”。
- **打开树视图**：切换到会话头部的“会话地图”标签页。
- **平移/缩放**：左键拖动（画布或卡片主体均可），滚轮缩放；不拖动直接点击卡片可打开对应会话。
- **提问**：分支或子代理调用 `branch_question` 时，地图卡片高亮，标签页显示黄色 `!` / `!N`；在地图底部的问题面板作答。
- **删除空分支**：空分支卡片上的红色“删除”按钮。删除是破坏性操作，会级联清理后代和子代理日志。

## 数据与存储

- 根/普通会话：`$DSH_HOME/sessions`（官方 JSONL 格式，不改动）。
- 分支后缀与树元数据：`$DSH_HOME/tree-sessions`。
- **卸载插件** 后 bundle patch 消失，官方 persistence 恢复；根会话仍可读，但 `tree-sessions` 中的分支对官方后端不可见。卸载前如需保留分支，请先备份/导出 `$DSH_HOME`。
- 会话日志可能包含敏感内容；本插件不添加遥测，也不向外发送数据。

## 兼容性

- 目标版本：**DSH `0.2.1-rc.2`**。
- DSH 内部插件 API 迭代很快，三个 UI 包是对应官方 UI 代码的 fork；新 DSH 版本需要重新 fork/适配并发布新版本。
- 包声明 `engines.dsh = "0.2.1-rc.2"`。在其他 DSH 版本上，DSH 的兼容性预检可能禁用不兼容 row；不要在未测试的情况下强制安装到其他 DSH 版本。

## 开发与打包

仓库本身就是可发布的 npm 包。打包不需要先 `npm install`：`prepack` 钩子会把 `vendor/` 下的内部包复制到 `node_modules`，再由 npm 作为 bundledDependencies 打进 tarball。

```bash
node scripts/check-syntax.mjs   # 语法与 patch 基础检查
node scripts/prepare-bundle.mjs # 把 vendor 包放入 node_modules
node scripts/verify-pack.mjs    # 校验 npm pack 文件清单
node scripts/pack.mjs           # 生成 dist/dsh-tree-session-0.4.0.tgz
```

自动发布：推送 `v*` tag 会触发 `.github/workflows/release.yml`，构建 `dist/dsh-tree-session-<version>.tgz`，并创建/更新带 tarball 附件的 GitHub Release。

登录 npm 后发布：

```bash
npm publish --access public
```

不要直接在仓库根目录执行 `npm install`，除非你明确要链接未单独发布的 `dsh-tree-session-*` vendor 包；它们设计为随主包一起打包，而不是从 registry 单独拉取。

## 许可与致谢

MIT，见 [LICENSE](https://github.com/SSNSS-GH/dsh-tree-session/blob/main/LICENSE) 和 [NOTICE.md](https://github.com/SSNSS-GH/dsh-tree-session/blob/main/NOTICE.md)。

- 树状会话核心派生自 [`sluminositys/dsh-nested-followups`](https://github.com/sluminositys/dsh-nested-followups)（MIT）。
- 打包的 UI 包是基于 DeepSeek Harness 官方 UI 包的本地 fork（MIT，Copyright DeepSeek）。
