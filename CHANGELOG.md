# Changelog

## v1.29.9-aug.2

- Required server: CLIProxyAPI v8.1.38-aug.3

### Release basis

- Previous fork release: v1.29.9-aug.1 (`313c6a78f9ee6b5de03a493892ec9af6eb01c74d`)
- Upstream base: v1.29.9 (`98adea3111c90721ad458d7c9b547376e2829b9e`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Commit attribution: all changes in this maintenance release are from this fork.

### English

#### Features

1. Use the same requested tier, actual processing mode and result filters in Overview and Request Details. Open a
   failure count to see those requests, then return to the same row with the original filters intact.
2. In a model's speed report, compare Fast and Standard requests over the same period. Each average shows how many
   successful requests contributed throughput, time to first byte or total duration.
3. Review missing prices for the selected period and the last hour without moving the charts. Model and API key
   totals distinguish zero cost, partial pricing, missing prices and unavailable pricing records.
4. Open a request in a separate side panel to inspect attempts and logs. Closing it restores the table position and
   keyboard focus. Backup confirmation shows its scope; result and text filters apply only to CSV and JSON exports.

#### Bug Fixes

1. Refresh All waits for the active page and reports which reads failed. Credential refreshes keep the previous
   timestamp when a read fails. Disabled accounts have a single status label, and inspection results appear first.
2. The model catalog counts models rather than group headings. Searches start on the first page, and collapsing a
   search result leaves the original catalog intact. Completed cost recalculations take less space.
3. Editing a key alias in a draft no longer redirects routing previews to another saved key. Dialogs show key numbers
   and aliases. You can clear a search after removing its last match.
4. Provider tests use the selected model after a rename or deletion. Modality lists preserve commas while typing.
   Native compaction explains its requirements and limits before you enable it.
5. Reviewing an earlier routing attempt keeps the final decision or error visible. Failed log reads offer a retry,
   and automatic refresh prompts for a valid interval.
6. Plugin settings become editable only after loading. Retry failed reads or clear unmatched filters in the plugin
   list and store.
7. System information separates update checks from automatic panel and server installation. Version History shows
   the exact version requirement when an installation is blocked.

#### Compatibility and installation

1. Install CPA v8.1.38-aug.3 or later first. Older servers cannot confirm all usage filters or report pricing coverage
   by group. Reconnect, then install CPAM v1.29.9-aug.2 from Version History or use this release's `management.html`.
2. GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 功能

1. 概览和请求明细共用申请档位、实际处理模式和结果筛选，点击失败次数可查看对应请求，返回时保留原有条件和行位置
2. 在模型速度记录中比较同期申请快速和普通档位的请求，响应吞吐、首字耗时和总耗时的均值旁分别显示参与计算的成功请求数
3. 展开所选时段和近一小时的缺价详情时，图表位置保持不变；模型和 API Key 统计区分零费用、部分计价、未计价和未记录计价信息
4. 在侧栏查看请求尝试和日志，关闭后恢复表格位置和键盘焦点；备份确认列出实际范围，结果和搜索条件仅用于 CSV 和 JSON 表格导出

#### 修复

1. 刷新全部会等待当前页面返回并列出读取失败的内容，凭证刷新失败时保留上次更新时间；禁用账号只显示一枚状态标签，巡检结果优先展示
2. 模型目录按模型数分页，搜索从第一页开始，折叠搜索结果不改变原目录；已完成的费用重算记录默认折叠
3. 在草稿中修改密钥别名后，路由预览不再误选其他已保存密钥；弹窗显示密钥序号和别名，移除最后一个匹配项后仍可清空搜索
4. 模型改名或移除后，渠道测试使用当前选中的模型；输入模态列表时保留逗号，启用原生压缩前可查看使用条件和限制
5. 查看较早的路由尝试时保留末次决策或错误，日志读取失败后可重试，开启自动刷新前会提示选择有效的刷新间隔
6. 插件配置读取成功后才可编辑，读取失败时可重试；插件列表和商店无匹配结果时可清空筛选
7. 中心信息分别显示定期检查、面板自动安装和服务端自动安装状态；版本历史会在安装受阻时列出具体版本要求

#### 兼容性与安装

1. 先安装 CPA v8.1.38-aug.3 或更高版本，旧版服务端无法确认全部用量筛选条件或提供分组计价情况；重新连接后从版本历史安装 CPAM v1.29.9-aug.2，或使用本版 `management.html`
2. GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.9-aug.1

- Required server: CLIProxyAPI v8.1.38-aug.1

### Release basis

- Previous fork release: v1.29.8-aug.3 (`6e1cf918251b44c71f1576587b02d6b9d2cbc786`)
- Upstream comparison:
  [v1.29.8 through v1.29.9](https://github.com/router-for-me/Cli-Proxy-API-Management-Center/compare/v1.29.8...v1.29.9),
  ending at `98adea3111c90721ad458d7c9b547376e2829b9e`
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Commit attribution: all changes are from this fork. The only upstream change was a sponsor preset. This release keeps
  the general provider editor.

### English

#### Features

1. Preview routing for a saved API key, model and protocol. See model mappings, eligible accounts, exclusions, capacity,
   request size limits and budgets without sending a model request or reserving quota.
2. Set a quota reserve percentage to keep the last part of a supported account's allowance available. The default is 0.
3. Quota cards show the last successful reading, latest attempt and next retry separately. Review recent consumption
   and see which accounts a batch refresh skipped and why.
4. Follow sign-in from approval through saving to activation for Claude, Antigravity and Devin. Jump to the account or
   clear the filters that hide it.
5. Open a failed request from a count or time interval. Inspect up to 16 recent attempts, their transport, destination,
   response source, wait time and first useful output.
6. Compare the requested and returned Fast or Ultrafast tier for a model and provider over the past 24 hours.
   The published multiplier appears separately from observed results.
7. Enable or disable multiple models after reviewing the impact. Apply default definitions and prices independently,
   or save a price for a discovered model without replacing its definition.
8. Preview historical cost changes for a model or time range. Confirm the reviewed scope to start recalculation and
   follow its progress. Saving a price leaves past charges unchanged.
9. Choose Chat or Responses for a compatible provider and override it per model. Configure the two Codex WebSocket
   options independently.
10. Enable native GPT auto-compaction for locally routed Claude Code sessions using official Codex OAuth. The setting
    explains client setup, record expiry and how to produce a text summary before changing accounts or models.
11. Check active requests, the longest elapsed time and the provider breakdown while a server upgrade waits.
12. Copy client setup examples that preserve the reverse proxy path and use placeholders for credentials.

#### Bug Fixes

1. Manual cleanup now confirms the exact preview. If the selection or retention policy changes, review a fresh preview.
2. Multipage usage exports keep the same filters and snapshot throughout. An expired snapshot stops the download
   instead of combining rows from different points in time.
3. A successful full configuration reload removes deleted settings. A late response from an older connection can no
   longer restore a deleted value.
4. Quota checks distinguish sign-in failures, denied access and rate limits. A failed refresh keeps the last successful
   reading visible.
5. Cost views distinguish a zero rate, missing price components and a model with no known price.
6. The dashboard separates client API keys, provider credentials, compatible services and available models.
7. Version History blocks an official panel below the running server's minimum before installation. A failed history
   request no longer leaves actions for the previous target on screen.
8. Primary buttons and navigation text remain legible across themes, including hover states.

#### Dependencies

1. Updated Axios to 1.23.0, Chart.js to 4.6.4, i18next to 27.2.17 and Zustand to 5.1.1.
2. Updated Vite to 8.4.6, its React plugin to 6.4.0, Stylelint to 18.3.0 and the GitHub release action to 3.1.1.

#### Compatibility and installation

1. Install CPA v8.1.38-aug.1 or later first. Reconnect, then install CPAM v1.29.9-aug.1 from Version History or use
   this release's `management.html`.
2. Finish both upgrades before cleaning up usage, exporting multiple pages or recalculating historical costs.
3. GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 功能

1. 选择已保存的 API Key、模型和协议即可预览路由，查看模型映射、候选账号、排除原因、容量、请求大小限制和预算，预览不发送推理请求，也不占用额度
2. 可为支持的账号设置额度预留比例，保留最后一部分可用额度，默认值为 0
3. 额度卡片分别显示上次查询成功时间、最近尝试时间和下次重试时间，可查看近期消耗以及批量刷新跳过的账号和原因
4. Claude、Antigravity 和 Devin 登录时分别显示授权、保存和生效状态，完成后可定位账号或清除隐藏该账号的筛选条件
5. 从失败次数或异常时段打开请求明细，可查看最近 16 次尝试的传输方式、目标、响应来源、等待时间和首个有效输出
6. 可按模型和渠道查看最近 24 小时 Fast 或 Ultrafast 的请求档位与上游返回档位，参考倍率和实际结果分开显示
7. 查看影响范围后可批量启停模型，默认模型定义和价格可分别更新，也可单独为运行时发现的模型保存价格，保留原定义
8. 可按模型或时间范围试算历史费用，确认范围后启动重算并查看进度，单独保存价格会保留历史金额
9. 兼容渠道可选择 Chat 或 Responses，单个模型可覆盖渠道设置，Codex 的两个 WebSocket 选项可分别配置
10. 使用官方 Codex OAuth 且由本地调度时，可为 Claude Code 启用 GPT 原生自动压缩，设置页说明客户端配置、记录有效期以及更换账号或模型前生成文字摘要的方法
11. 服务端升级等待期间可查看在途请求数、最长处理时间和渠道分布
12. 客户端配置示例保留反向代理子路径，凭证位置使用占位符，可直接复制后填写

#### 修复

1. 手动清理只处理确认时预览的用量记录，待清理范围或保留策略变化时，页面提示重新预览
2. 用量跨页导出始终使用同一组筛选条件和数据快照，快照失效时停止下载，避免混入不同时刻的记录
3. 重新加载完整配置后移除已删除的设置，旧连接迟到的响应也不会恢复已删除的值
4. 额度查询分别显示登录失败、访问被拒和请求限流，刷新失败时仍可查看上次成功的结果
5. 费用页面区分零价、部分费率缺失和完全未计价的模型
6. 仪表盘分别统计调用方 API Key、上游凭证、兼容服务和可用模型
7. 版本历史会在安装前阻止选择低于当前服务端要求的官方面板，加载失败时清除上一个更新目标的操作入口
8. 各主题下的主按钮和导航文字在常态与悬停时均保持清晰

#### 依赖

1. Axios 更新至 1.23.0，Chart.js 更新至 4.6.4，i18next 更新至 27.2.17，Zustand 更新至 5.1.1
2. Vite 更新至 8.4.6，React 插件更新至 6.4.0，Stylelint 更新至 18.3.0，GitHub 发布动作更新至 3.1.1

#### 兼容性与安装

1. 先安装 CPA v8.1.38-aug.1 或更高版本，重新连接后从版本历史安装 CPAM v1.29.9-aug.1，或使用本版的 `management.html`
2. 两端升级完成后再清理用量、跨页导出或重算历史费用
3. GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.8-aug.3

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.8-aug.2 (`44a9de4f396856d00673d3871f4141951e82ae8f`)
- Upstream base: v1.29.8 (`dab02725b6e834b3a4a7235e40255c24fffc3550`); this patch contains a fork fix
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`

### English

#### Bug Fixes

1. If a page fails to load in Request Details or Account Inspection results, select it again to retry.
   The current rows stay visible until the new page loads. Repeated clicks while waiting send no extra requests.
2. The last line of chart tooltips now follows the theme, so success rates, cache hit rates, totals and sample counts
   remain readable on light and white backgrounds.

#### Compatibility and installation

1. CPA v8.0.23-aug.7 remains the minimum. Install the panel from Version History or use `management.html`.
2. GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 修复

1. 请求明细或账号巡检结果翻页失败后，再次选择同一页即可重试
   新页面加载完成前保留当前记录，等待期间重复点击同一页不会重复请求
2. 图表悬停提示的末行文字颜色跟随主题，浅色和纯白背景下也能看清成功率、缓存命中率、合计值和样本数

#### 兼容性与安装

1. 最低后端版本仍为 CPA v8.0.23-aug.7，可从版本历史安装面板或使用本版的 `management.html`
2. GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.8-aug.2

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.8-aug.1 (`8c6c5cdf6d10ee6062361d7a8856b3b8848d0f13`)
- Upstream base: v1.29.8 (`dab02725b6e834b3a4a7235e40255c24fffc3550`); this patch contains a fork fix
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`

### English

#### Bug Fixes

1. Version History now offers Install when the current panel has a Git build suffix such as `-1-g8ea1f757`.
   The confirmation shows the development version without guessing an upgrade or downgrade direction.

#### Compatibility and installation

1. Choose a release tag and confirm installation after the server version check. Git builds are not install targets.
2. The minimum remains CPA v8.0.23-aug.7. If an older build has no Install button, use this release's `management.html`.
   GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 修复

1. 当前面板版本带有 `-1-g8ea1f757` 这类 Git 构建后缀时，版本历史会显示“安装”按钮
   确认框显示当前开发版本，省略升降级方向

#### 兼容性与安装

1. 请选择发行标签，检查服务端版本后确认安装；Git 开发构建不作为安装目标
2. 最低后端版本仍为 CPA v8.0.23-aug.7，旧面板缺少“安装”按钮时可使用本版的 `management.html`
   GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.8-aug.1

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.5-aug.2 (`935e45dfe3a9fc25409985bab1d4bee05e62b066`)
- Upstream comparison: v1.29.5..v1.29.8 (8 commits through `dab02725b6e834b3a4a7235e40255c24fffc3550`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Commit attribution: adapted upstream changes to Google AI Ultra, Kimi quotas, ModelGo, search, logs and navigation.
- Fork changes: protected OAuth edits, Vertex limits, trend comparisons, model grouping, pagination and dependencies.

### English

#### Features

1. Configure Google AI Ultra with your OAuth client ID, secret and version. Search for SIWG to find these settings.
2. Ultra has its own section apart from Gemini CLI. Open setup from Credentials, sign in, upload a credential file
   or reauthorize a specific account.
3. See each Ultra account's remaining monthly quota (up to two decimal places) and sort accounts by next reset time.
4. On the System page, search by model ID, display name, alias or description and see the number of matches.
5. Copy the model ID behind an alias or copy the server address without query parameters or URL fragments.
6. Choose a ModelGo endpoint for OpenAI, Claude or Codex without changing the other fields in your draft.
7. Set context limits per Vertex model. YAML recognizes the option to stream function arguments per credential.
8. Six charts share multi-select filters. Compare requests with successes and total tokens with cache reads.
   Toggle individual lines in the legend.
9. Hover over an hour or day in the request or token chart to see each group's success rate or cache hit rate.
10. Compare throughput, time to first token and request duration by model, API key or credential, with sample counts.
11. When filters overlap, usage and performance charts group by model first, then API key, then credential.
12. View group means, P50, P95 or P99 alongside the filtered summaries for the selected period and the last hour.

#### Bug Fixes

1. Configuration previews mask client IDs and secrets. Leaving either field blank keeps its saved value.
2. A stale form can no longer overwrite newer Google AI Ultra client settings. Sign-in checks the saved configuration.
3. Batch refresh skips disabled accounts for all providers. Disabled Ultra accounts also skip reauthorization.
   Expired quota data no longer affects recovery order.
4. Kimi international accounts with quota data allow refresh. Others show an unavailable notice and skip batch refresh.
5. Editing a Vertex model alias preserves its context limit, thinking settings and other model metadata.
6. Model Management groups variants by publisher and release, merges equivalent labels and keeps custom groups.
7. Runtime aliases keep the IDs used in requests. The protocol alone no longer determines the model's publisher.
8. The model tree repeats parent groups across pages and shows the channel when speed selection is unavailable.
9. Missing trend samples leave gaps. Isolated points stay visible, and unreported cache reads stay distinct from zero.
10. API keys and credentials with matching labels keep separate curves. Group colors stay consistent as filters change.
11. Within the same date range, changing model, API key or credential filters keeps both rows of charts visible.
    A failed refresh marks the displayed data as previous results.
12. Request Details lets you clear filters while loading and hides unrelated rows if a new query fails.
13. If a page fails to load, Request Details and Account Inspection identify the requested page and the one still shown.
14. Tables, credentials, API keys, models, logs, notifications and Version History restore each page's scroll position.
15. Changing the page size keeps Notifications open. Long release notes wrap and scroll inside Version History.
16. Credential cards fit narrow screens. Extra space below page content makes the last controls easier to reach.
17. Logs reuse search text and filter counts. You can deselect a path even after its last entry leaves the log window.
18. Replacing log history clears old scroll positions. On short screens you can scroll to the toolbar and page controls.
19. Page transitions and notifications trigger fewer redraws of open pages and provider forms.
20. The browser console now reports asynchronous errors when loading translations.
21. Version History separates languages and categories and keeps wrapped lines under the same numbered item.

#### Dependencies

1. Update 17 direct dependencies, including Chart.js 4.6.3, React Router 8.5.5, i18next 27.2.15 and Motion 15.0.3.
2. Builds use Bun 1.5.0, Node.js 26.15.1, Vite 8.4.4 and native TypeScript 7.1.2. Tests keep the TypeScript 6 API.

#### Compatibility and installation

1. The minimum server version remains CPA v8.0.23-aug.7. For the paired release, install CPA v8.1.31-aug.1 first.
2. The panel hides Google AI Ultra setup and Vertex context limits when the server lacks the corresponding feature.
3. If CPA returns only aggregate performance, the panel shows a notice and the filtered summary without group curves.
4. Install CPAM v1.29.8-aug.1 from Version History or download `management.html` from this release.
5. GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 功能

1. 使用自己的 OAuth 客户端 ID、密钥和版本配置 Google AI Ultra，在配置页搜索 SIWG 即可找到这三项设置
2. Google AI Ultra 与 Gemini CLI 分开管理，可从凭证页前往配置，在 Ultra 分组登录、上传凭证文件或为指定账号重新授权
3. 可查看各个 Ultra 账号的月度剩余额度，百分比最多显示两位小数，并可按下次恢复时间排序
4. 系统页可按模型 ID、显示名、别名或描述搜索，并显示匹配数量
5. 可复制别名对应的模型 ID，也可复制已去除查询参数和 URL 片段的服务器地址
6. 可为 OpenAI、Claude 和 Codex 选用 ModelGo 地址预设，保留草稿中的其他字段
7. 可为每个 Vertex 模型设置上下文上限；YAML 编辑器也能识别按凭证设置的函数参数流式传输选项
8. 六张趋势图共用多选筛选条件；请求图对比总请求数与成功数，Token 图对比总量与缓存读取量，点击图例可显示或隐藏曲线
9. 在请求或 Token 趋势图上悬停，可查看各组在对应小时或当天的成功率或缓存命中率
10. 可按模型、API Key 或凭证比较响应吞吐、首字耗时和请求总耗时，并查看各组样本数
11. 多种筛选条件同时生效时，用量和性能图优先按模型分组，其次是 API Key，最后是凭证
12. 查看各组均值、P50、P95 或 P99 时，可对照相同筛选条件下所选时段和最近 1 小时的汇总值

#### 修复

1. 配置差异预览隐藏客户端 ID 和密钥，表单中任一项留空都会保留该项原值
2. 旧表单不会覆盖服务器上已更新的 Google AI Ultra 客户端设置，登录前会检查已保存的配置
3. 批量刷新会跳过所有供应商的停用账号，停用的 Ultra 账号还会跳过重新授权；过期额度不再影响恢复顺序
4. Kimi 国际站账号有额度数据时可刷新；缺少数据时显示暂不可用，批量刷新会跳过该账号
5. 修改 Vertex 模型别名时保留上下文上限、思考设置和其他模型信息
6. 模型管理按厂商和版本归类不同变体，合并写法不同的同一分组，保留自定义分组
7. 运行时别名保留调用时使用的模型 ID，面板不再单凭协议类型判断模型厂商
8. 模型树跨页时会显示所属的上级分组，不支持选择速度时会标明渠道
9. 趋势图在缺少样本的时段断开曲线，单个数据点仍可见，未上报的缓存读取量与零值分开显示
10. 显示名相同的 API Key 和凭证各自保留独立曲线，更改筛选条件后各组颜色保持不变
11. 日期范围不变时，更改模型、API Key 或凭证筛选会保留两排图表；加载失败时会标明当前显示的是上次结果
12. 请求明细在加载期间也能清空筛选条件，新查询失败时会隐藏与当前条件无关的记录
13. 翻页失败时，请求明细和账号巡检会同时标明请求的页码和仍在显示的页码
14. 分页表格、凭证、API Key、模型列表、日志、通知和版本历史会分别记住每页的阅读位置
15. 调整每页条数时通知面板保持打开，较长的发布说明可在版本历史中换行和滚动查看
16. 窄屏下凭证卡片适应页面宽度，页面底部增加留白，方便操作末尾的按钮
17. 日志页复用搜索文本和筛选计数，已选路径离开当前日志范围后仍可取消选择
18. 服务器替换整段日志历史后，面板会清除旧的滚动位置；小屏幕上可滚动查看工具栏和分页按钮
19. 页面跳转和收到通知时，当前页面和供应商表单减少了不必要的重绘
20. 异步加载翻译失败时，浏览器控制台会显示错误
21. 版本历史按语言和类别区分编号列表，换行后的内容与原条目一起显示

#### 依赖

1. 更新 17 项直接依赖，包括 Chart.js 4.6.3、React Router 8.5.5、i18next 27.2.15 和 Motion 15.0.3
2. 构建使用 Bun 1.5.0、Node.js 26.15.1、Vite 8.4.4 和原生 TypeScript 7.1.2，测试继续使用 TypeScript 6 API

#### 兼容性与安装

1. 最低后端版本仍为 CPA v8.0.23-aug.7，配套升级时先安装 CPA v8.1.31-aug.1
2. 后端缺少对应能力时，面板隐藏 Google AI Ultra 设置或 Vertex 上下文上限输入框
3. CPA 仅返回汇总性能数据时，面板会提示不支持分组，显示筛选后的汇总值，隐藏分组曲线
4. 从版本历史安装 CPAM v1.29.8-aug.1，或下载本版的 `management.html`
5. GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.5-aug.2

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.5-aug.1 (`429f57c6548314df261ceff52d45eaa808ea4cf3`)
- Upstream base: v1.29.5; this patch contains fork fixes
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`

### English

#### Bug Fixes

1. Usage charts update axis labels, grid lines, and tooltips when switching between dark, light, white, and automatic
   themes. The displayed data and selected performance statistic stay unchanged.
2. Claude automatic cache duration shows readable default, five-minute, and one-hour options in English, Russian,
   Simplified Chinese, and Traditional Chinese.

#### Compatibility and installation

1. Install this panel from Version History or download `management.html`. The minimum CPA version stays unchanged;
   GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 修复

1. 切换深色、浅色、纯白及自动主题时，用量图表的坐标、网格和悬停提示同步使用当前配色，保留已显示的数据和所选性能统计档位
2. Claude 自动缓存时长的默认、5 分钟和 1 小时选项，在简体中文、繁体中文、英文和俄文中显示正确文案

#### 兼容性与安装

1. 从版本历史安装面板，或下载 `management.html`；最低 CPA 版本保持不变，GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.5-aug.1

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.3-aug.1 (`4dd35b87b88fb29713be7ac1365d3e8b2ef4f618`)
- Upstream comparison:
  [v1.29.3 through v1.29.5](https://github.com/router-for-me/Cli-Proxy-API-Management-Center/compare/v1.29.3...v1.29.5)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Commit attribution: selected upstream configuration, credential, reset-credit, and theme behavior was adapted to the
  fork's v0 management API. Login recovery, credential-bound discovery, view restoration, request performance and
  requested-tier filtering, and the dependency refresh include fork changes.

### English

#### Features

1. When supported by the server, configure model-specific credential-binding exceptions, the three model catalog
   sources, and the duration of automatically created Claude cache markers. System links to catalog source settings.
2. Codex quota reset can select an eligible credit when the server supports credit selection.
   Confirmation uses the selected credit and operation ID; changed eligibility requires confirmation again.
   Read-only checks retain the existing quota display on failure.
3. Usage adds response-throughput, time-to-first-token, and request-duration trends with mean and percentile summaries.
   The server must provide per-request performance data; unsupported responses remain visible.
   Failed refreshes retain the last loaded trends with an error notice; last-hour values show loading or failure until a
   successful read.
4. Request Details filters requested tiers separately from actual processing modes and retains reference-speed evidence
   in expanded details. Lists and exports require the server to confirm the selected filter.

#### Bug Fixes

1. Preserve YAML encoding, BOM, mixed line endings, and archived documents when editing configuration.
   Validate the full stream and retain concurrent-save checks and the latest server diff.
2. Provider edits retain hidden Claude settings and Vertex request-level error rules.
3. Credential cards identify credentials that require sign-in again. Reauthorization verifies the callback and target
   credential, then waits for the server's saved and adopted result before reporting completion.
4. Login recovery uses the server's retry interval for the countdown, allowing another sign-in attempt when the recovery
   wait ends.
5. Provider model discovery uses the selected credential, including providers with no API key.
   Switching credentials keeps their results and selections separate; late responses stay with the request that started
   them.
6. Returning from model discovery restores the editor's search, page, expanded rows, and scroll position.
   Provider dialogs and mobile page transitions restore the active scroll area and focus.
7. Relative time ranges advance on refresh while custom dates retain the selected bounds.
8. Danger, focus, and selected states follow the current theme. Model table headings and actions wrap within their
   columns.

#### Dependencies

1. Refresh frontend dependencies while retaining the native TypeScript CLI and the TypeScript compiler API used by the
   tests.

#### Compatibility and installation

1. Upgrade CPA to use the new server capabilities. Install this panel from Version History or download
   `management.html`; GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

#### 功能

1. 后端支持时，可配置指定模型的凭证绑定例外、三个模型目录来源和自动添加的 Claude 缓存标记有效期；系统页提供目录来源设置入口
2. 后端支持重置券选择时，Codex 配额重置可选择有效券；确认时使用选中券和操作 ID，资格变化后需重新确认；只读查询失败时保留原额度显示
3. 用量新增响应吞吐、首 Token 耗时和请求耗时趋势，可查看均值与分位数；需要后端提供逐请求性能数据，不支持或读取失败时显示对应提示；刷新失败时保留上次趋势并标明错误，近 1h
   数值在读取期间和失败时显示对应状态，读取成功后恢复正常显示
4. 请求明细分别筛选申请档位和实际处理模式，展开详情保留参考速度来源；列表与导出要求后端确认所选筛选

#### 修复

1. 编辑配置时保留 YAML 编码、BOM、混合行尾和归档文档；校验完整文档流，保存时继续检查并发修改并展示最新服务器差异
2. 供应商编辑保留 Claude 隐藏配置和 Vertex 请求级错误规则
3. 凭证卡标明需要重新登录的凭证；重新授权会校验回调与目标凭证，等待后端确认保存和采用后才显示完成
4. 登录恢复倒计时使用后端返回的重试间隔，恢复等待结束后可再次登录
5. 供应商模型发现使用选中的凭证，支持无 API key 的供应商；切换凭证时分别保留结果与选择，迟到响应保留原请求归属
6. 从模型发现返回时恢复编辑器的搜索、页码、展开项和滚动位置；供应商弹窗与移动端页面转场恢复实际滚动区域和焦点
7. 相对时间范围随刷新推进，自定义日期保留所选范围
8. 危险操作、焦点和选中状态使用当前主题颜色；模型表头与操作按钮在列内换行

#### 依赖

1. 更新前端依赖，保留 TypeScript 原生 CLI 与测试使用的 TypeScript compiler API

#### 兼容性与安装

1. 使用后端新增能力时先升级 CPA，再从版本历史安装面板或下载 `management.html`；GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.3-aug.1

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.2-aug.3 (`1cc86477dd7ee5cc9da8f08f8e9dab3e4883b98e`)
- Upstream comparison:
  [v1.29.2 through v1.29.3](https://github.com/router-for-me/Cli-Proxy-API-Management-Center/compare/v1.29.2...v1.29.3),
  ending at `7e7f17f4953224cbd54953e0b6d1899f8a96bc0a`
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Commit attribution: selected upstream configuration and session changes were adapted in this fork.
  The processing-mode filter, tier presentation, dependency refresh, and release preparation are fork changes.

### English

- Choose more than one processing mode in Request Details. Expanded rows distinguish the client request, the tier sent
  by CPA, and the tier returned by the upstream provider. Multimode filtering requires matching server support.
- The YAML editor keeps the draft when the language changes and shows the new diff when the server's configuration
  changed before a save.
- Credential screens refresh with the server response after a save. When a management session expires, the panel
  clears that session's dialogs and notifications.
- Install the panel from Version History or use `management.html`. GitHub Latest stays on v1.26.0-aug.6 for older
  updaters.

### 简体中文

- 请求明细可同时筛选多种实际处理模式；展开后分别显示客户端申请档位、CPA 出站档位和上游返回档位，多选筛选需服务端支持
- 更改面板语言时保留 YAML 草稿；保存前发现服务器配置变化时，显示新的差异供确认
- 凭证页面根据服务端保存结果更新；管理会话失效时，面板清理该会话的弹窗和提示
- 从版本历史安装面板，或使用 `management.html`；GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.2-aug.3

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.2-aug.2 (`7e2f113922af59077bf06e420be5d37f0cf9856e`)
- Upstream release carried by the fork: v1.29.2 (`3866a16878b04c19627ef0db06a33f5cd79878cf`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`

This fix was made in this fork after v1.29.2-aug.2. The upstream base and minimum server version stay the same.

### English

- Request summaries show the requested-tier hint again when the tier sent upstream differs from the returned tier.
  Expanded details still show the client request, outbound tier, and returned tier separately.
- Install from version history or use `management.html`. GitHub Latest stays on v1.26.0-aug.6 for older updaters.

### 简体中文

- 出站档位与上游返回档位不同时，请求明细列表恢复「申请档位」提示；展开详情仍可分别查看客户端申请、出站与返回档位
- 从版本历史安装面板，或使用 `management.html`；GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.2-aug.2

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.29.2-aug.1 (`985446dc599125b9a43ccf9639cb05f63f8f4db5`)
- Upstream release carried by the fork: v1.29.2 (`3866a16878b04c19627ef0db06a33f5cd79878cf`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`

These fixes were made in this fork after v1.29.2-aug.1. The upstream version and minimum server version stay the same.

### English

- Credential cards use icon buttons for reauthorization and ChatGPT binding.
  Tooltips identify both actions, and the card controls stay in view on narrow screens.
- Configuration conflicts show the updated diff in the save dialog. Confirmation and cancellation stay visible, and a
  rejected save can be retried with the same draft.
- Header menus and the mobile sidebar stay usable on narrow screens. System refresh reads the current configuration,
  models, and access limits; notifications stay with the page that started the refresh.
- Time filters and expanded request details stay readable on narrow screens.
  Service health dates follow the panel language and time zone.
- The model editor stays open while a save is pending. Model comparison labels and image endpoints remain readable on
  narrow screens. The plugin manager reports the last known state when its wait ends.
- Install the panel from version history or use `management.html`. GitHub Latest stays on v1.26.0-aug.6 for older
  updaters.

### 简体中文

- 凭证卡的重新授权和 ChatGPT 绑定改为图标，悬停显示操作名称，窄屏仍可看到并操作底栏按钮
- 保存发生并发冲突时，在弹窗内显示最新差异，「确认保存」和「取消」保持可见；服务器拒绝保存后，可以用原草稿重试
- 窄屏的顶栏菜单和侧栏可正常操作；中心信息刷新会读取当前配置、模型和访问限制，离开页面后不再弹出旧请求的结果
- 窄屏可使用时间筛选并查看展开的请求详情，服务健康日期按面板语言和时区显示
- 模型保存期间保留编辑弹窗，窄屏可查看完整的默认值对比和图像端点；插件等待达到期限时显示最后一次读取的状态
- 从版本历史安装面板，或使用 `management.html`；GitHub Latest 保留 v1.26.0-aug.6，供旧版更新器使用

## v1.29.2-aug.1

- Required server: CLIProxyAPI v8.0.23-aug.7

### Release basis

- Previous fork release: v1.26.0-aug.7
- Upstream releases compared: v1.26.0 through v1.29.2
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`

The changes below were adapted for this fork. 以下为当前 fork 的融合与适配改动

### English

- Upgrade CPA before installing this panel to use the new server capabilities.
  Install from version history or download `management.html` from this release.
  If you stay on CPA v8.0.23-aug.7 with periodic panel updates enabled, set
  `remote-management.disable-auto-update-panel: true` before installing the panel manually to keep it installed.
- GitHub Latest stays on CPAM v1.26.0-aug.6 for older updaters. With the paired CPA release, System shows the latest
  panel release and lists the highest compatible version if it differs. When no release qualifies, System says so.
  Version history shows the server requirement before installation.
- Sign-in returns you to the page you were trying to open. The panel shows the account, plugin, and configuration
  options supported by the connected server, including the management session lifetime in Visual Editor when available.
- Credential search, model filtering, and sorting use controls of the same height.
  The Codex eligibility check does not consume a reset credit. If the check fails, the last displayed count stays
  visible and confirmation is disabled.
- Configuration drafts survive concurrent edits. Model and plugin operations show the saved result and keep the draft
  when the server reports a different value.
- The credential editor validates priorities before saving. Batch deletion removes only confirmed items.
  Provider forms use the server's saved values and ignore results from a connection that has been left.
- Visual configuration preserves inherited YAML values and rejects ordinary numeric input that would lose precision.
  Request log downloads follow the selected request and node. CSV exports retain the original fields and values.

### 简体中文

- 使用后端新增功能时，先升级 CPA，再从版本历史安装面板，或从本次 Release 下载 `management.html`；继续使用 CPA v8.0.23-aug.7 且开启定期面板更新时，手动安装前将
  `remote-management.disable-auto-update-panel` 设为 `true`，保留所选版本
- GitHub Latest 保留 CPAM v1.26.0-aug.6，供旧版更新器使用；连接配套 CPA 时，系统页显示最新面板版本，最高兼容版与最新版不同时另行显示，查不到兼容版本时给出提示；从版本历史安装前会显示最低后端要求
- 登录后回到原页面；账号、插件和配置入口按当前后端支持的功能显示，后端支持时可在可视化编辑中设置管理会话有效期
- 凭证搜索、模型筛选和排序控件统一高度；Codex 资格查询不消耗重置次数，查询失败时保留上次显示的次数并禁用确认
- 并发修改配置时保留草稿；模型和插件操作显示实际保存结果，保存后读回不一致时保留草稿
- 凭证优先级在保存前校验；批量删除只移除已确认成功的条目；供应商表单使用后端保存结果，离开当前连接后忽略迟到结果
- 可视化配置保留继承的 YAML 值，拒绝会丢失精度的普通数字输入；日志下载对应选中的请求和节点，CSV 保留原字段和数值

## v1.26.0-aug.7 - 2026-11-25

### Release basis

- Upstream release: v1.26.0 (`c9e2f7cb0b065c13211285d9525bcc8761f17837`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous fork release: v1.26.0-aug.6

The changes below belong to this fork and follow the previous fork release

### English

- Required server: CLIProxyAPI v8.0.23-aug.7
- Upgrade CPA first, then select this panel version in version history or download `management.html` from this release.
- GitHub Latest stays on v1.26.0-aug.6 for older servers. If periodic panel installation is enabled, set
  `disable-auto-update-panel: true` before installing aug.7 to keep the selected version.
- Sign in through a revocable management session. The panel reuses the session on refresh, revokes it on sign-out, and
  encrypts remembered sessions in browser storage.
- Show where configuration values come from and preserve unedited YAML, exact numeric values, and legacy settings on
  save. Target credential and model edits to the selected entries and check catalog revision conflicts.
- Keep the last usable statistics when refresh fails, separate exact request matches from suggestions, and follow
  backend pagination limits. Report the results of backup, import, export, and retention operations.
- Distinguish saved plugin settings from runtime changes, keep account inspection results, and check panel and server
  versions independently.

### 简体中文

- 管理面板的最低后端版本为 v8.0.23-aug.7，先升级 CPA，再从版本历史选择新版面板，或从本次 Release 下载 `management.html`
- GitHub Latest 保留 v1.26.0-aug.6，供旧后端自动下载；启用定期安装时，安装 aug.7 前将 `disable-auto-update-panel` 设为 `true`，保留手动选定的版本
- 登录使用可撤销的管理会话，刷新时复用，退出时撤销；选择记住登录时，面板在浏览器中加密保存会话
- 显示配置值来源，保存时保留未改动的 YAML、精确数值和旧配置；按选中项修改凭证和模型，提示模型目录版本冲突
- 用量刷新失败时保留上次可用数据，区分精确请求与候选结果，分页以服务端允许访问的范围为准；显示备份、导入、导出和留存清理的实际结果
- 分别显示插件设置是否保存及运行状态，保留巡检结果，独立检查面板与后端版本

## v1.26.0-aug.6 - 2026-11-21

### Release basis

- Upstream release: v1.26.0 (`c9e2f7cb0b065c13211285d9525bcc8761f17837`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous local release: v1.26.0-aug.5
- Paired release: CLIProxyAPI v8.0.23-aug.6

This release collects the cumulative changes in the Pyrokine fork since v1.26.0-aug.5 on the v1.26.0 upstream base

### Features

- Edit model enablement and channel-specific Standard, Fast, and Ultrafast settings using the options supplied by the
  backend; retain existing model selections and explicit provider overrides
- Maintain structured prices for input/output tokens, cache writes by TTL, context length, region, effective dates,
  speed, modality, and independent media or tool charges
- Show costs directly throughout model management and usage pages, removing estimate/reference labels and completeness
  badges or selectors; keep rates, recorded usage, specific missing conditions, and request-time/current costs in the
  existing explanations
- Show requested and returned processing speed, initial and final forwarding addresses, selected and reported models
  and providers, and cache-field presence in compact multiline request details
- Preserve model and API-key aliases for display while retaining original identifiers, billing metadata, and pricing
  receipts in usage exports
- Display historical repricing and storage-upgrade progress, counts, errors, and maintenance times from the backend
- Preserve quota observation times and credential generations; distinguish cached, outdated, partial, unknown, and
  failed results, and show reset times, subscription details, and read-only grants from their own sources
- Keep model discovery and provider connection tests bound to the current connection; support selecting or clearing
  filtered models with an explicit application scope and retain unknown model metadata

### Fixes

- Isolate login, cached data, and late management responses by connection generation; preserve encrypted-storage
  transactions and revoke the old plugin resource session on logout
- Parse management-write receipts and read back affected resources so success, rejection, partial changes, and
  uncertain results remain distinct
- Preserve YAML comments, anchors, large integers, unknown fields, and concurrent-save checks across visual and YAML
  drafts, OAuth aliases, conditional payload rules, and API-key names and policies
- Preserve credential filters, pagination, and model dialogs through single and batch enable/disable, refresh, OAuth,
  and Vertex import operations; ignore stale results and read back actual credential state
- Save only changed plugin settings and wait for runtime completion; bind resource URLs, revocation, refresh, and
  connection changes to the owning plugin session
- Preserve log timestamps, history anchors, reading position, request filters, and expanded details across incremental
  updates and connection changes
- Keep version history paginated and display actual release or dev-build identity, backend compatibility, runtime
  catalog information, and rate-limit status; reconcile interrupted updates by attempt without reinstalling
- Keep menus above dialogs with wrapped labels, preserve keyboard focus and scroll behavior, and update notifications,
  sidebar state, and shared interface text consistently across all four languages

### Compatibility and builds

- The minimum compatible backend remains `8.0.23-aug.1`; pair this panel with CPA v8.0.23-aug.6 for the new management,
  pricing, and request-observation capabilities, using server capabilities and saved-state readback
- Update the panel before upgrading an older backend; installation retains explicit compatibility warnings and the
  status reported by that backend
- Reset-credit consumption keeps the existing current-eligibility checks and explicit confirmation; a read-only check
  leaves local quota cooldown unchanged
- Refresh the React, Router, Bun, TypeScript-native, build, and static-check dependencies with their lockfiles
- Keep `package.json` at `0.0.0`; release tags supply `VERSION` during the single-file build and the workflow extracts
  release notes from the matching changelog entry

### 中文

#### 版本依据

- 上游版本：v1.26.0（`c9e2f7cb0b065c13211285d9525bcc8761f17837`）
- 分叉点：`ee784b579cc2278563d44789afed7c9c864570a7`
- 上一个本地版本：v1.26.0-aug.5
- 配套版本：CLIProxyAPI v8.0.23-aug.6

本版本汇集 Pyrokine fork 自 v1.26.0-aug.5 以来的累计变更，上游基线保持 v1.26.0

#### 功能

- 根据后端提供的选项维护模型启用状态和各渠道的标准速度、Fast、Ultrafast，保留现有模型选择与显式 Provider 覆盖
- 维护输入与输出 Token、不同 TTL 的缓存写入、上下文长度、地区、生效时间、处理速度和模态价格，以及独立媒体或工具收费
- 模型管理与使用统计直接显示费用，移除估算、参考标签和完整性标记或选择，原有说明保留价格、已记录用量、具体缺项和请求时与当前费用
- 请求详情以精简多行展示申请与返回速度、初始和最终转发地址、选用与上游自报的模型和渠道，以及缓存字段是否明确返回
- 展示模型与 API Key 别名，使用量导出保留原始标识、计价元数据和计价凭据
- 根据后端状态展示历史重算和存储升级的进度、数量、错误与维护时间
- 配额保留观察时间与凭证代次，区分缓存、已失效、部分更新、未知和失败结果，恢复时间、订阅与只读 grant 分别标注来源
- 模型发现与 Provider 连接测试绑定当前连接，支持选择或清除筛选结果并明确应用范围，保留未知模型元数据

#### 修复

- 登录、页面缓存和迟到的管理响应按连接代次隔离，保留加密存储事务，退出时撤销原插件资源会话
- 解析管理写入回执并读回受影响资源，分别展示成功、拒绝、部分变更和结果待确认
- 可视化与 YAML 草稿、OAuth 别名、条件 Payload 和 API Key 名称及策略保留注释、锚点、大整数、未知字段与并发保存检查
- 凭证单项及批量启停、刷新、OAuth 和 Vertex 导入保留筛选、分页与模型弹窗，忽略旧结果并读回真实凭证状态
- 插件设置只保存变更字段并等待运行完成，资源 URL、撤销、刷新和连接变化归属对应插件会话
- 日志增量更新与连接变化期间保留时间、历史位置、阅读位置、请求筛选和展开详情
- 版本历史支持分页，展示真实发布版本或开发构建身份、后端兼容性、运行模型目录与限流状态，更新断连后按同一次安装核实结果，保持一次安装请求
- 菜单位于弹窗上方并支持标签换行，保留键盘焦点与滚动行为，通知、侧栏和共享界面文案在四种语言中保持一致

#### 兼容性与构建

- 最低兼容后端保持 `8.0.23-aug.1`，新增管理、计价和请求观察能力配合 CPA v8.0.23-aug.6 使用，按服务器能力与保存读回判断结果
- 升级旧后端前先更新面板，安装保留明确的兼容提示和该后端返回的状态
- 重置次数消费保留当前资格核查与明确确认，只读核查保持本地配额冷却不变
- 更新 React、Router、Bun、TypeScript native、构建与静态检查依赖及锁文件
- `package.json` 保持 `0.0.0`，单文件正式构建通过 tag 提供 `VERSION`，工作流从匹配的 changelog 章节提取发布说明

Full changelog: https://github.com/Pyrokine/Cli-Proxy-API-Management-Center/compare/v1.26.0-aug.5...v1.26.0-aug.6

## v1.26.0-aug.5 - 2026-10-22

### Release basis

- Upstream release: v1.26.0 (`c9e2f7cb0b065c13211285d9525bcc8761f17837`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous local release: v1.26.0-aug.4
- Paired release: CLIProxyAPI v8.0.23-aug.5

### Fixes

- Check current Codex reset credits before opening confirmation and again before submitting a reset
- Allow old, unknown and partial quota snapshots to start a read-only eligibility check, with subscription failures
  shown separately
- Require at least one currently valid owned credit, preserving the owned-one/applicable-zero case and checking supplied
  expiration details
- Keep yesterday's query separate from current reset eligibility
- Cancel obsolete checks after credential or connection changes and prevent repeated confirmation from replaying
  consumption
- Retain counts until reset success is confirmed, and keep uncertain results or subsequent refresh failures from
  triggering another consumption
- Keep reset guidance and failure messages consistent in all four languages

### Compatibility

- The minimum backend version for the management panel remains `8.0.23-aug.1`
- Codex reset eligibility checks require the paired CPA `v8.0.23-aug.5`; older backends receive an explicit
  update-required message for this action
- Current eligibility checks preserve existing quota cooldown until consumption is explicitly confirmed

### 中文

### 版本依据

- 上游版本：v1.26.0（`c9e2f7cb0b065c13211285d9525bcc8761f17837`）
- 分叉点：`ee784b579cc2278563d44789afed7c9c864570a7`
- 上一个本地版本：v1.26.0-aug.4
- 配套版本：CLIProxyAPI v8.0.23-aug.5

### 修复

- 打开 Codex 重置确认框前核查当前次数，确认提交时再次只读核查
- 旧、未知或部分更新的配额快照可以开始只读资格核查，订阅失败单独显示
- 当前至少持有一次有效机会才允许消费，保留持有 1／适用 0 的情况，并检查已提供的期限明细
- 昨天的查询只用于展示，当前重置资格以本次核查为准
- 凭证或连接变化时取消旧核查，重复确认保持单次消费
- 确认重置成功后才失效旧次数字段，消费结果未知或后续刷新失败均不自动重复消费
- 四种语言的重置说明与失败提示保持一致

### 兼容性

- 管理面板的最低后端版本保持 `8.0.23-aug.1`
- Codex 重置资格核查要求配套 CPA `v8.0.23-aug.5`，旧后端使用此操作时显示明确的更新提示
- 当前资格核查保留已有额度冷却，上游明确确认消费后才清理

Full changelog: https://github.com/Pyrokine/Cli-Proxy-API-Management-Center/compare/v1.26.0-aug.4...v1.26.0-aug.5

## v1.26.0-aug.4 - 2026-10-21

### Release basis

- Upstream release: v1.26.0 (`c9e2f7cb0b065c13211285d9525bcc8761f17837`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous local release: v1.26.0-aug.3
- Paired release: CLIProxyAPI v8.0.23-aug.4

### Fixes

- Display Codex subscription query errors separately from runtime status and available quota data
- Label reset credits as owned resets and explain why incomplete or outdated quota results block consumption
- Reconcile interrupted installations by update attempt and target version without repeating the installation request
- Use a validated acknowledgement from older backends to track their server-generated attempt ID; keep strict client-ID
  matching for backends that declare support
- Retain the current connection's update association when closing and reopening version history, including late
  acknowledgements
- Show inference-draining progress and distinguish statements such as "no schema migration" from actual migration
  requirements
- Keep confirmations, reset protections and explanations consistent in all four languages

### Compatibility

- The minimum backend version remains `8.0.23-aug.1`
- Update the panel before upgrading an older backend
- A lost initial acknowledgement from an older backend leaves that installation unconfirmed; checking again reads status
  without resubmitting
- Subscription query failures remain visible; this release does not change upstream subscription access

### 中文

### 版本依据

- 上游版本：v1.26.0（`c9e2f7cb0b065c13211285d9525bcc8761f17837`）
- 分叉点：`ee784b579cc2278563d44789afed7c9c864570a7`
- 上一个本地版本：v1.26.0-aug.3
- 配套版本：CLIProxyAPI v8.0.23-aug.4

### 修复

- Codex 订阅查询错误独立显示，保留运行状态和已取得的额度数据
- 重置额度标注为持有次数，配额结果不完整或已失效时显示消费被禁用的原因
- 安装期间断连时按更新 attempt 与目标版本核实结果，保持一次安装请求
- 旧后端通过本次有效响应关联服务器生成的 attempt ID，声明支持客户端 ID 的后端继续严格匹配
- 同一连接关闭再打开版本历史时保留更新关联，期间返回的有效安装响应仍可继续跟踪
- 显示等待推理结束的进度，区分“无需迁移”等否定表述与真实迁移要求
- 四种语言的确认、重置保护和说明保持一致

### 兼容性

- 最低后端版本保持 `8.0.23-aug.1`
- 升级旧后端前先更新管理面板
- 旧后端首次安装响应丢失时保留待确认状态，重新查询只读取状态，不会再次提交安装
- 订阅查询失败继续可见，本版本不改变上游订阅接口权限

Full changelog: https://github.com/Pyrokine/Cli-Proxy-API-Management-Center/compare/v1.26.0-aug.3...v1.26.0-aug.4

## v1.26.0-aug.3 - 2026-10-20

### Release basis

- Upstream release: v1.26.0 (`c9e2f7cb0b065c13211285d9525bcc8761f17837`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous local release: v1.26.0-aug.2
- Paired release: CLIProxyAPI v8.0.23-aug.2

### Changes

- Let development builds install a selected release from version history without assigning them a semantic version
- Show an installation confirmation in all four languages and retain compatibility checks, restart warnings and update
  progress

### Compatibility

The minimum backend version remains `8.0.23-aug.1`

### 中文

#### 版本依据

- 上游版本：v1.26.0（`c9e2f7cb0b065c13211285d9525bcc8761f17837`）
- 分叉点：`ee784b579cc2278563d44789afed7c9c864570a7`
- 上一个本地版本：v1.26.0-aug.2
- 配套版本：CLIProxyAPI v8.0.23-aug.2

#### 更新内容

- 开发构建可从版本历史安装所选正式版本，保留实际版本标识
- 四种语言均展示安装确认，保留兼容性检查、重启提示和更新进度

#### 兼容性

最低后端版本保持 `8.0.23-aug.1`

Full changelog: https://github.com/Pyrokine/Cli-Proxy-API-Management-Center/compare/v1.26.0-aug.2...v1.26.0-aug.3

## v1.26.0-aug.2 - 2026-10-20

### Release basis

- Upstream release: v1.26.0 (`c9e2f7cb0b065c13211285d9525bcc8761f17837`)
- Fork point: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous local release: v1.23.1-aug.1
- Paired release: CLIProxyAPI v8.0.23-aug.1

### Changes

- Place the local cooldown action on its own row with an 8-pixel gap below the observation time
- Keep credential actions icon-only during refresh and reset progress, and allow action rows to wrap
- Count all credential cards in the sidebar, including manual providers and each OpenAI-compatible key
- Preserve cached quota and observation times on enable/disable changes; reconcile server state after uncertain failures
- Label partial refreshes separately from successful refreshes and retain each query's error details

- Make configuration search focus the exact quota switch in both simple and full modes

- Update provider and Meta forms, model metadata editing, and discovery while retaining flat configuration and
  `/v0/management` requests
- Preserve configuration drafts, comments, unknown fields, and concurrent-save checks; associate field errors with their
  labels and configuration sections
- Keep credential login, refresh, mutation, and confirmation results bound to the active connection and credential
  identity
- Display subscription, native quota, and plugin quota states without presenting unavailable usage as a measured balance
- Display owned Codex reset credits and allow confirmation when the applicable count is zero; recheck the owned balance
  and snapshot freshness before submitting
- Preserve plugin OAuth and resource state across connection changes
- Preserve log cursors, reading position, filtering, pagination, and fullscreen state across updates

### Compatibility

The minimum backend version is `8.0.23-aug.1`; older versions produce a dismissible compatibility warning without
blocking login or disabling the panel

Model availability and image-generation access depend on the connected backend, provider, and account

### 中文

### 版本依据

- 上游版本：v1.26.0（`c9e2f7cb0b065c13211285d9525bcc8761f17837`）
- 分叉点：`ee784b579cc2278563d44789afed7c9c864570a7`
- 上一个本地版本：v1.23.1-aug.1
- 配套版本：CLIProxyAPI v8.0.23-aug.1

#### 更新内容

- 清除本地冷却按钮独立成行，与更新时间保留 8px 间距
- 凭证操作在刷新和重置过程中保持图标按钮，操作区允许换行
- 侧栏按全部凭证卡片计数，包含手动配置和 OpenAI-compatible 的每个 Key
- 启停时保留配额缓存与观测时间，返回结果不确定时读取服务端状态
- 部分刷新单独显示为部分更新，保留各查询的错误明细

- 配置搜索在简单和完整模式下均定位并聚焦对应的配额开关

- 更新 Provider 与 Meta 表单、模型元数据编辑和模型发现，保留 flat 配置与 `/v0/management` 请求
- 保留配置草稿、注释、未知字段和并发保存检查，字段错误关联到标签与配置分区
- 凭证登录、续期、状态修改和确认结果按当前连接与凭证身份处理
- 展示订阅、原生额度和插件额度状态，用量不可用时不显示为已测得的余额
- Codex 主动重置按持有次数显示，适用次数为 0 时仍可打开确认框；提交前重新检查持有次数和快照新鲜度
- 连接变化时保留插件 OAuth 与资源状态的归属
- 日志更新保留游标、阅读位置、筛选、分页和全屏状态

#### 兼容性

最低后端版本为 `8.0.23-aug.1`，较旧版本显示可关闭的兼容警告，不阻止登录或禁用面板

模型可用性和生图权限取决于连接的后端、Provider 与账号

Full changelog: https://github.com/Pyrokine/Cli-Proxy-API-Management-Center/compare/v1.23.1-aug.1...v1.26.0-aug.2

## v1.23.1-aug.1 - 2026-09-25

### Release Basis

- Upstream semantic basis: v1.23.1 (`c12997e1a544374336ea385d5e9a9bbabe1e4767`)
- Fork point with upstream v1.23.1: `ee784b579cc2278563d44789afed7c9c864570a7`
- Previous local release: v1.22.2-aug.1
- Local release: v1.23.1-aug.1
- Paired server release and minimum compatible server: CLIProxyAPI v7.3.2-aug.1

### What's Changed

- feat (config): Preserve visual YAML edits and unknown fields through merges and concurrent revisions; add typed
  Provider settings, credential overrides and configuration navigation
- feat (credentials): Add Devin OAuth and quota views, manual credential refresh and account inspection; keep refresh
  separate from active quota reset
- fix (oauth): Bind login attempts to their current owner and cancel stale polling after account, source or session
  changes
- fix (ui): Keep log previews, downloads and notifications scoped to the active request; refine navigation,
  accessibility and shared messages across four locales
- feat (models): Read Dashboard and System inventory from current runtime data, display model capabilities and prices,
  and recognize sync dirty builds in version history

### Compatibility

- This panel requires CLIProxyAPI v7.3.2-aug.1 or newer for the credential refresh endpoint; upgrade the server before
  installing this panel
- The release asset remains the single-file `management.html`
- Real paid Provider inference and active quota reset were not part of the local release checks

---

### 版本依据

- 上游语义基线：v1.23.1（`c12997e1a544374336ea385d5e9a9bbabe1e4767`）
- 与上游 v1.23.1 的分叉点：`ee784b579cc2278563d44789afed7c9c864570a7`
- 上一个本地版本：v1.22.2-aug.1
- 本地发布版本：v1.23.1-aug.1
- 配套后端与最低兼容版本：CLIProxyAPI v7.3.2-aug.1

### 更新内容

- feat (config)：合并及并发修订期间保留可视化 YAML 编辑和未知字段，增加类型化 Provider 设置、凭证覆盖项与配置导航
- feat (credentials)：增加 Devin OAuth 与 quota 展示、手动凭证刷新和账号巡检；凭证刷新与主动重置配额分开
- fix (oauth)：登录尝试绑定当前归属，账号、来源或会话变化后取消过期轮询
- fix (ui)：日志预览、下载和通知只更新当前请求，调整导航、无障碍交互与四语共用文案
- feat (models)：Dashboard 与 System 读取当前运行时模型，展示模型能力和价格，并在版本历史中识别 sync dirty 构建

### 兼容性

- 面板依赖 CLIProxyAPI v7.3.2-aug.1 或更新版本的凭证刷新接口，安装面板前先升级后端
- 发布资产仍是单文件 `management.html`
- 本地发版检查没有发起真实付费 Provider 推理或主动重置配额

## v1.22.2-aug.1 - 2026-09-13

### Release Basis

- Upstream semantic basis: v1.22.2
- Previous local release: v1.17.14-aug.2
- Local release: v1.22.2-aug.1
- Target server release: CLIProxyAPI v7.2.127-aug.1
- Minimum compatible server: CLIProxyAPI v7.2.67-aug.2

### What's Changed

- feat (providers): Add current DeepSeek V4.1 presets and retain protocol-specific connectivity tests while sharing
  model selection, request state, status handling, and common connection fields
- feat (images): Document GPT Image 2.5 Flare and Sunburst support in the image endpoint guidance for all four locales
- fix (credentials): Preserve bound credential identity across subscription changes and reject stale refresh responses
  after management-session or source changes
- fix (quota): Distinguish the general active-reset credit pool from credits applicable to the current credential, keep
  reset disabled when the applicable count is zero, and show every expiration in the effective user timezone without
  truncation
- fix (usage): Show complete request IDs from the first through last character with left-aligned wrapping and keep
  request
  log actions below the identifier in narrow layouts
- fix (errors): Format provider and Management API failures as readable structured messages instead of exposing raw
  nested response payloads
- fix (refresh): Keep credential, quota, runtime-model, and system requests tied to the current authenticated session so
  long-open pages cannot apply stale results after a successful refresh
- feat (security): Store sensitive browser values as `enc::v2::` using AES-256-GCM and PBKDF2-SHA-256, migrate readable
  legacy values, and avoid writing plaintext when secure storage is unavailable
- refactor (providers): Share provider presentation, focus restoration, connection fields, model selection, stable test
  signatures, and connectivity-test lifecycle without merging protocol-specific endpoints, headers, payloads, or auth
- chore (toolchain): Use TypeScript native 7.0.2 for application code, tests, root type checking, and builds while
  keeping the TypeScript 6 compatibility package only for `typescript-eslint`
- test (release): Repair the existing regression suite and validate the single-file `management.html` contract with the
  frozen Bun lockfile

### Compatibility

- This panel requires CLIProxyAPI v7.2.67-aug.2 or newer and is prepared for the v7.2.127-aug.1 paired release
- The release asset remains `management.html`; installation and upgrade paths do not change
- The build-time version remains `VERSION` → `git describe` → non-placeholder package version → `dev`

---

### 版本依据

- 上游语义基线：v1.22.2
- 上一个本地版本：v1.17.14-aug.2
- 本地发布版本：v1.22.2-aug.1
- 目标后端版本：CLIProxyAPI v7.2.127-aug.1
- 最低兼容后端：CLIProxyAPI v7.2.67-aug.2

### 更新内容

- feat (providers)：增加当前 DeepSeek V4.1 快速配置；保留各协议的连接测试，同时复用模型选择、请求状态、结果处理和公共连接字段
- feat (images)：在四种语言的图片端点说明中加入 GPT Image 2.5 Flare 与 Sunburst 支持范围
- fix (credentials)：套餐变化后保留已绑定凭证身份；管理会话或数据源变化后，过期刷新响应不能覆盖当前数据
- fix (quota)：区分通用主动重置 credit 池与当前凭证适用次数；适用次数为 0 时保持禁用，并按用户有效时区完整显示每条过期时间
- fix (usage)：request ID 从首字符到末字符完整显示并左对齐换行，窄布局中日志操作按钮位于 ID 下方
- fix (errors)：把 Provider 和 Management API 错误格式化为可读的结构化消息，不再直接展示嵌套原始响应
- fix (refresh)：凭证、配额、运行时模型和系统请求与当前认证会话关联，长时间打开页面后成功刷新的数据不会被旧请求覆盖
- feat (security)：敏感浏览器数据使用 AES-256-GCM 和 PBKDF2-SHA-256 保存为 `enc::v2::`；可读取的旧值会迁移，安全存储不可用时不写明文
- refactor (providers)：复用 Provider 展示、焦点恢复、连接字段、模型选择、稳定测试签名和连接测试生命周期，
  不合并协议专属 endpoint、header、payload 或 auth
- chore (toolchain)：应用代码、测试、根类型检查和构建使用 TypeScript native 7.0.2；
  TypeScript 6 compatibility package 仅供 `typescript-eslint` 使用
- test (release)：修复原有回归测试，并用 frozen Bun lockfile 验证单文件 `management.html` 构建契约

### 兼容性

- 本面板最低要求 CLIProxyAPI v7.2.67-aug.2，并已按 v7.2.127-aug.1 配套发版准备
- 发布资产仍为 `management.html`，安装和升级路径不变
- 构建版本来源仍为 `VERSION` → `git describe` → 非占位 package version → `dev`

## v1.17.14-aug.2 - 2026-08-02

### Release Basis

- Upstream semantic basis: v1.17.14
- Previous local release: v1.17.14-aug.1
- Local release: v1.17.14-aug.2
- Required server: CLIProxyAPI v7.2.67-aug.2 or newer

### What's Changed

- fix (system): Load the current service's registered runtime models through the authenticated Management API instead of
  calling public `/v1/models` with redacted proxy API keys
- fix (system): Cancel and clear model requests and caches when the authenticated management session changes
- docs (system): Describe runtime registry data, empty states, page refresh, and catalog refresh behavior accurately
- test (release): Run the Bun test suite before building the release asset
- fix (compat): Require CLIProxyAPI v7.2.67-aug.2 for the paired credential-source privacy release

### Compatibility

- This panel requires CLIProxyAPI v7.2.67-aug.2 or newer
- Dashboard keeps its public `/v1/models` request; provider model discovery keeps its authenticated Management
  `/api-call` proxy flow and provider-specific model endpoints
- The release asset remains `management.html`; deployment paths do not change

---

### 版本依据

- 上游语义基线：v1.17.14
- 上一个本地版本：v1.17.14-aug.1
- 本地发布版本：v1.17.14-aug.2
- 要求的后端版本：CLIProxyAPI v7.2.67-aug.2 或更新

### 更新内容

- fix (system)：通过已认证的 Management API 读取当前服务注册的运行时模型，不再用脱敏后的代理 API Key 请求公共 `/v1/models`
- fix (system)：管理认证会话变化时取消并清理模型请求与缓存
- docs (system)：准确说明运行时注册数据、空状态、页面刷新与模型目录刷新行为
- test (release)：构建 release 资产前执行 Bun 测试
- fix (compat)：配套使用统计 credential source 隐私修复，最低后端版本提升到 CLIProxyAPI v7.2.67-aug.2

### 兼容性

- 本面板要求 CLIProxyAPI v7.2.67-aug.2 或更新
- 仪表盘继续请求公共 `/v1/models`；provider 模型发现继续通过已认证的 Management `/api-call` 代理调用 provider 专用模型接口
- release 资产仍为 `management.html`，部署路径不变

## v1.17.14-aug.1 - 2026-07-31

### Release Basis

- Upstream semantic basis: v1.17.14
- Previous local release: v1.17.10-aug.1
- Local release: v1.17.14-aug.1
- Required server: CLIProxyAPI v7.2.67-aug.1 or newer

### What's Changed

- feat (xai): Display xAI weekly billing periods, reset timing, and quota usage from the server
- feat (providers): Add provider quick-fill presets that update only the Base URL and preserve unsaved drafts while
  concurrent data refreshes complete
- feat (config): Manage image artifact cache settings through the visual configuration editor without overwriting
  concurrent server changes when those fields were not edited
- feat (plugins): Validate plugin releases, query private repositories through server-side store authentication, and
  allow an explicit release version to be selected before installation
- fix (models): Cancel stale model and API-key requests so older responses cannot replace newer selections
- fix (auth-files): Preserve explicit false values in credential mappings instead of treating them as missing
- fix (usage): Preserve multi-key filters, redact request-log data, load model prices only from the server, and poll
  background historical repricing to completion
- fix (compat): Require CLIProxyAPI v7.2.67-aug.1 and compare augmented versions independently of their semantic base

### Compatibility

- This panel requires CLIProxyAPI v7.2.67-aug.1 because it uses the new model-catalog, usage backup, artifact cache,
  plugin release, and asynchronous repricing management APIs
- Saving model prices returns before historical repricing finishes; the Usage page displays progress and refreshes
  totals after the server reports completion
- The release asset remains `management.html`; deployment paths do not change

---

### 版本依据

- 上游语义基线：v1.17.14
- 上一个本地版本：v1.17.10-aug.1
- 本地发布版本：v1.17.14-aug.1
- 要求的后端版本：CLIProxyAPI v7.2.67-aug.1 或更新

### 更新内容

- feat (xai)：展示后端返回的 xAI 周账期、重置时间和 quota 使用情况
- feat (providers)：新增只修改 Base URL 的 provider 快速填充预设，并在并发数据刷新期间保留未保存草稿
- feat (config)：通过可视化配置编辑器管理图片 artifact cache 配置，未编辑这些字段时保留服务端并发修改
- feat (plugins)：校验 plugin release，通过后端 store 认证查询私有仓库，并允许安装前明确选择 release 版本
- fix (models)：取消过期的模型和 API Key 请求，避免旧响应覆盖较新的选择
- fix (auth-files)：保留凭证映射中的显式 false 值，不再把它们当作缺失字段
- fix (usage)：保留多 API Key 筛选、对请求日志数据脱敏、只从后端加载模型价格，并轮询后台历史费用重算直到完成
- fix (compat)：最低后端版本提升到 CLIProxyAPI v7.2.67-aug.1，augmented 版本号独立于语义基线进行比较

### 兼容性

- 本面板要求 CLIProxyAPI v7.2.67-aug.1，因为使用了新的模型目录、使用量备份、artifact cache、plugin release 和异步费用重算管理
  API
- 保存模型价格后不等待历史费用重算，Usage 页面会显示进度，并在后端报告完成后刷新统计结果
- release 资产仍为 `management.html`，部署路径不变

## v1.17.10-aug.1 - 2026-07-07

### Release Basis

- Upstream: v1.17.10
- Previous local release: v1.15.3-aug.1
- Local release: v1.17.10-aug.1
- Required server: CLIProxyAPI v7.2.50-aug.1 or newer

### What's Changed

- chore (deps): Upgrade frontend dependencies and keep the Bun/Vite single-file build current
- feat (plugins): Add plugin store and plugin resource pages with management API integration
- feat (config): Redesign the visual config editor with searchable indexed fields, collapsible sections, and expanded
  validation
- feat (credentials): Add provider health summaries, quota-aware credential cards, iFlow Cookie secret input, and richer
  account inspection states
- feat (logs): Add request-log cursor support, trace resolution, redacted table/filter/copy/raw/download output, and
  request detail improvements
- feat (system): Improve version history, update checks, notification dedupe, and security/quota notification handling
- refactor (ui): Update shared components, provider utilities, model tree handling, styles, and locale coverage
- refactor (ampcode): Remove Amp management UI, service client, type definitions, and icon

### Breaking Changes

- The panel now requires CLIProxyAPI v7.2.50-aug.1 or newer for the expanded management API surface
- Amp management UI is removed in this release
- The release asset remains `management.html`; deployment paths do not change

---

### 版本依据

- 上游版本：v1.17.10
- 上一个本地版本：v1.15.3-aug.1
- 本地发布版本：v1.17.10-aug.1
- 要求的后端版本：CLIProxyAPI v7.2.50-aug.1 或更新

### 更新内容

- chore (deps)：升级前端依赖，并保持 Bun/Vite 单文件构建链路更新
- feat (plugins)：新增插件商店和插件资源页面，并接入管理 API
- feat (config)：重设计可视化配置编辑器，新增可搜索字段索引、折叠分区和更完整校验
- feat (credentials)：新增 provider 健康汇总、quota 感知凭证卡片、iFlow Cookie 密文输入和更完整账号巡检状态
- feat (logs)：新增请求日志游标、trace 解析、表格/filter/copy/raw/download 脱敏和请求详情改进
- feat (system)：改进版本历史、更新检查、通知去重和安全/quota 通知处理
- refactor (ui)：更新共享组件、provider 工具、模型树处理、样式和多语言覆盖
- refactor (ampcode)：移除 Amp 管理界面、service client、类型定义和图标

### 不兼容变更

- 面板现在要求 CLIProxyAPI v7.2.50-aug.1 或更新，以使用扩展后的管理 API
- 本版本移除 Amp 管理界面
- release 资产仍为 `management.html`，部署路径不变

## v1.15.3-aug.1 - 2026-06-24

### Release Basis

- Upstream: v1.15.3 / 483dad6
- Previous local release: v1.12.0-aug.1
- Local release: v1.15.3-aug.1
- Required server: CLIProxyAPI v7.1.68-aug.1 or newer

### What's Changed

- chore (tooling): Switch release builds to Bun and make tag releases consume the matching changelog entry as release
  notes
- feat (management): Add model management and plugin management pages with routing and API clients
- feat (config): Expand the visual configuration editor, source configuration coverage, validation, and save/reload
  flows
- feat (credentials): Add account inspection, quota state handling, credential metadata editing, and provider-specific
  credential actions
- feat (usage): Improve request analytics, request event details, log parsing, token breakdown, model pricing, and usage
  filters
- docs: Update management-center copy and README content for the expanded panel behavior
- refactor (ui): Update shared components, table/status patterns, tabs, inputs, layout styles, and model tree utilities

### Breaking Changes

- The panel now requires CLIProxyAPI v7.1.68-aug.1 or newer for the expanded management API surface
- The release asset remains `management.html`; deployment paths do not change

---

### 版本依据

- 上游版本：v1.15.3 / 483dad6
- 上一个本地版本：v1.12.0-aug.1
- 本地发布版本：v1.15.3-aug.1
- 要求的后端版本：CLIProxyAPI v7.1.68-aug.1 或更新

### 更新内容

- chore (tooling)：切换 release 构建到 Bun，tag release 使用对应 tag 段落作为 release notes
- feat (management)：新增模型管理页和插件管理页，包含路由和 API client
- feat (config)：扩展可视化配置编辑器、源码配置覆盖、校验和保存/重载流程
- feat (credentials)：新增账号巡检、quota 状态处理、凭证元数据编辑和 provider 相关凭证操作
- feat (usage)：改进请求分析、请求事件明细、日志解析、token 分布、模型价格和使用筛选
- docs：更新管理面板说明和 README 内容，覆盖扩展后的面板行为
- refactor (ui)：更新共享组件、表格/状态模式、tabs、inputs、布局样式和模型树工具

### 不兼容变更

- 面板现在要求 CLIProxyAPI v7.1.68-aug.1 或更新，以使用扩展后的管理 API
- release 资产仍为 `management.html`，部署路径不变

## v1.12.0-aug.1 - 2026-05-27

### Release Basis

- Upstream: v1.12.0
- Local release: v1.12.0-aug.1

### What's Changed

- feat (xai): Add xAI/Grok OAuth flow, vendor registry, quota registration, and model discovery pages
- feat (i18n): Add full Traditional Chinese locale across pages and components
- feat (credentials): Add prefix proxy editor modal for inline prefix/proxy_url editing
- feat (dashboard): Update logs, auth files, quota hooks, and dashboard views with new data flows
- feat (config): Improve the visual config editor with payload validation, stable item IDs, visual save, and reload
  flows
- feat (system): Replace version switcher with a unified version card and inline version history with augmented tag
  support
- feat (usage): Expand analytics, rate-limit display, pricing data, and service health views
- refactor (ui): Rebuild shared components, Sheet table, DataStatusCard, stores, and routing
- chore (build): Upgrade Vite, TypeScript, CI workflow, and dependencies
- docs: Update README and ignore rules

---

### 版本依据

- 上游版本：v1.12.0
- 本地发布版本：v1.12.0-aug.1

### 更新内容

- feat (xai)：新增 xAI/Grok OAuth 流程、vendor registry、quota 注册和模型发现页
- feat (i18n)：全站新增繁体中文语言包
- feat (credentials)：新增 prefix proxy 编辑弹窗，支持内联编辑 prefix/proxy_url
- feat (dashboard)：更新日志、Auth file、quota hooks 和 dashboard 视图的数据流
- feat (config)：改进可视化配置编辑器，覆盖参数值校验、稳定 item ID、可视化保存和重载流程
- feat (system)：统一版本卡片替换切换器，内联版本历史支持 augmented tag
- feat (usage)：扩展分析视图、速率限制展示、价格数据和服务健康视图
- refactor (ui)：重建共享组件、Sheet 表格、DataStatusCard、stores 和路由
- chore (build)：升级 Vite、TypeScript、CI workflow 和依赖
- docs：更新 README 和 ignore 规则

## v1.10.1-aug.4 - 2026-05-27

### What's Changed

- fix (system): Force-refresh release metadata on update checks so stale cache does not show outdated version
  information

---

### 更新内容

- fix (system)：检查更新时强制刷新 release 元数据，避免缓存显示过期版本信息

## v1.10.1-aug.3 - 2026-05-27

### What's Changed

- fix (system): Correctly parse and display augmented patch tag formats in version history

---

### 更新内容

- fix (system)：版本历史正确解析并展示 augmented patch tag 格式

## v1.10.1-aug.2 - 2026-05-27

### What's Changed

- fix (system): Render release notes with proper formatting and line breaks in the system panel

---

### 更新内容

- fix (system)：系统面板中的更新说明正确渲染格式和换行

## v1.10.1-aug.1 - 2026-05-27

### Release Basis

- Upstream: v1.10.1
- Local release: v1.10.1-aug.1

### What's Changed

- feat (system): Add inline version history, one-click update checks, and augmented-tag release note viewing
- feat (logs): Match request logs by path and model, and refactor log parsing into composable hooks
- feat (config): Add source-preserving visual YAML editing, redesigned diff modal, and config reload fixes
- feat (usage): Expand per-model and per-credential stats, health grid, pricing data, and rate-limit display
- feat (credentials): Add backend-driven quota management, auth-file inline viewer, Codex WebSocket toggle, and health
  cleanup
- feat (providers): Add floating action controls, trace refresh, and xAI/Grok OAuth/model discovery scaffolding
- refactor (ui): Rebuild shared layout, presentation components, Sheet table, and DataStatusCard

---

### 版本依据

- 上游版本：v1.10.1
- 本地发布版本：v1.10.1-aug.1

### 更新内容

- feat (system)：新增内联版本历史、一键检查更新和 augmented tag release notes 查看
- feat (logs)：按路径和模型匹配请求日志，日志解析重构为可组合 hooks
- feat (config)：新增保留源 YAML 的可视化编辑、重设计 diff 弹窗和配置重载修复
- feat (usage)：扩展按模型/凭证统计、健康网格、价格数据和速率限制展示
- feat (credentials)：新增后端驱动的 quota 管理、Auth file 内联查看、Codex WebSocket 开关和健康状态清理
- feat (providers)：新增浮动操作控件、trace 刷新和 xAI/Grok OAuth/模型发现框架
- refactor (ui)：重建共享布局、展示组件、Sheet 表格和 DataStatusCard

## v1.7.16-aug.1 - 2026-05-27

### Release Basis

- Upstream: v1.7.16
- Local release: v1.7.16-aug.1

### What's Changed

- feat (usage): Add dashboard panels for request trends, token breakdown, model and credential stats, time-range
  filtering, and CSV export
- feat (pricing): Fetch model prices from the server API with localStorage fallback and a visual editor
- feat (security): Add AES-256-GCM credential storage, sessionStorage migration, and XSS hardening
- feat (credentials): Consolidate provider management with a unified editor layout, modal forms, and redesigned
  credential cards
- refactor (ui): Rebuild the component library, visual config editor, and layout system
- refactor (styles): Extract SCSS mixins, deduplicate global styles, and add font linting
- chore (build): Upgrade Vite, TypeScript, ESLint config, and dependencies

---

### 版本依据

- 上游版本：v1.7.16
- 本地发布版本：v1.7.16-aug.1

### 更新内容

- feat (usage)：新增请求趋势、token 分布、模型/凭证统计、时间范围筛选和 CSV 导出面板
- feat (pricing)：从服务端 API 拉取模型价格，带 localStorage fallback 和可视化编辑器
- feat (security)：新增 AES-256-GCM 凭证存储、sessionStorage 迁移和 XSS 加固
- feat (credentials)：用统一编辑器布局、弹窗表单和重设计凭证卡片整合 provider 管理
- refactor (ui)：重建组件库、可视化配置编辑器和布局系统
- refactor (styles)：抽取 SCSS mixins、去重全局样式并增加字体 lint
- chore (build)：升级 Vite、TypeScript、ESLint 配置和依赖
