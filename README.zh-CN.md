# omp-cot-translate

一个 [omp](https://github.com/can1357/oh-my-pi) 扩展：把模型的思维链（COT —— omp 的「thinking」块）翻译成指定语言，并在**每个可见的 thinking 块下方**显示译文，形成「原文 + 译文」的双语展示。

翻译是**纯展示层**的：原始 COT 文本、持久化的会话历史、`/copy`、会话恢复（resume）以及模型上下文都不会被改动；渲染器只是在 thinking 块下面追加若干行。

翻译由一个独立的、兼容 OpenAI chat-completions 协议的 LLM 端点完成（`POST <base>/chat/completions`）。**你的 COT 文本会被发送到该第三方端点** —— 请只配置你信任的服务（自建的 Ollama / LM Studio / vLLM，或你自己的网关），并妥善保管 API key。

> [English README](./README.md)

## 安装

两种方式：

- **作为插件安装（持久生效）：**
  ```sh
  omp plugin link .            # 在本仓库根目录执行（开发 / 本地安装）
  # 或
  omp plugin install <git-地址或-npm-包名>
  ```
- **临时开发快捷方式：**
  ```sh
  omp --extension ./src/index.ts
  ```

## 配置

通过环境变量配置。omp 会**自动加载 `.env` 文件**（按顺序，仅填补尚未设置的键）：`<项目>/.env`、`~/.omp/agent/.env`、`~/.omp/.env`、`~/.env`。因此你可以把配置放在 `~/.omp/agent/.env` 作为全局设置，或放在项目的 `.env` 里作为单项目设置。

| 变量 | 含义 | 默认值 |
| --- | --- | --- |
| `OMP_COT_TRANSLATE_BASE_URL` | OpenAI 兼容 API 根地址（如 `https://api.openai.com/v1`）。若本身已以 `/chat/completions` 结尾则原样使用。 | `""`（必填） |
| `OMP_COT_TRANSLATE_API_KEY` | Bearer key。留空 ⇒ 不发送 `Authorization` 头（适用于免密钥的本地端点）。 | `""` |
| `OMP_COT_TRANSLATE_MODEL` | 请求体中发送的模型 id。 | `""`（必填） |
| `OMP_COT_TRANSLATE_TARGET_LANG` | 目标语言，任意自由文本。 | `简体中文 (zh-CN)` |
| `OMP_COT_TRANSLATE_ENABLED` | `1`/`true`/`yes`/`on` ⇒ 开启，其余 ⇒ 关闭；未设置 ⇒ 开启。 | 开启 |
| `OMP_COT_TRANSLATE_TIMEOUT_MS` | 每次调用的超时（毫秒）。 | `20000` |
| `OMP_COT_TRANSLATE_SYSTEM_PROMPT` | 可选的完整系统提示词覆盖；`{{TARGET_LANG}}` 会在调用时被替换。 | 内置翻译提示词 |

`OMP_COT_TRANSLATE_BASE_URL` 与 `OMP_COT_TRANSLATE_MODEL` 二者都必填；缺任意一个时插件处于**惰性状态**（启动时给出一条警告、不绘制任何内容、不发起任何网络请求）。`OMP_COT_TRANSLATE_ENABLED` 与这两项相互独立，因此即便会话启动时是关闭的，也能用 `/cot-translate on` 现场开启。

内置系统提示词包含「如果文本已经是 {{TARGET_LANG}}，则原样返回、不作改动」的约束，避免把已经是目标语言的 COT 弄乱。

### 全语言可选

目标语言是**自由文本字符串**——「全语言可选」。任何语言名称或语言代码都能用，因为它会被直接嵌入翻译用的系统提示词，无需枚举。例如：`简体中文 (zh-CN)`、`日本語`、`English`、`Français`、`Deutsch`、`한국어`、`Español`、`ru-RU`、`繁體中文` 等。可通过 `OMP_COT_TRANSLATE_TARGET_LANG` 设置，或用 `/cot-translate lang <自由文本>` 实时修改（会把当前可见的 COT 重新翻译成新语言）。

## `/cot-translate` 命令

| 子命令 | 作用 |
| --- | --- |
| `/cot-translate` | 查看状态：开/关、语言、端点、模型、缓存条数。 |
| `/cot-translate on` | 开启（并翻译此前已见到的 COT）。 |
| `/cot-translate off` | 关闭（清空译文缓存；不再出现新的译文行）。 |
| `/cot-translate lang <文本>` | 把目标语言设为任意自由文本，并重新翻译可见的 COT。 |
| `/cot-translate test <文本>` | 翻译一次 `<文本>` 并显示结果（可用于连通性自检）。 |

## 说明

- **COT 本身已是目标语言时，不触发翻译**：既不发起 LLM 调用，也不显示译文行（原文即译文）。判定是零依赖的启发式，依据目标语言的书写系统（中日韩 / 西里尔 / 阿拉伯 / 泰 / 希腊 / 希伯来等拥有独特字符集的语言）。**使用拉丁字母的语言（英 / 法 / 德 / 西…）与无法识别的目标语言一律不跳过** —— 在不引入语言识别依赖的前提下无法可靠区分，宁可多翻译一次，也不静默漏翻。`/cot-translate test` 是显式连通性自检，仍会照常发起一次调用。
- 使用 `--hide-thinking` / `hideThinkingBlock: true` 时，thinking 块不会被绘制，渲染器也就不会被调用，**不会显示译文**。这是预期行为，不是错误。
- 每个已定稿的 thinking 块只发起一次翻译调用（按归一化文本去重）。调用为非流式、有超时上限，并在会话关闭时中止；失败会以 inline 错误行显示并记录日志，不会让会话崩溃。
- 修改语言或开/关翻译会清空缓存，使可见的 COT 被正确地重新翻译。
- 一切均为展示层：不会写入会话历史或模型上下文；会话恢复后看到的仍是原始英文 COT。
- 译文行使用与 thinking 块相同的 `thinkingText` 暗色（dim）绘制，视觉上属于 COT 的补充内容，而不是普通回答正文。
