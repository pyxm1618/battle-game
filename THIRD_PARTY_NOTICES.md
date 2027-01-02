# 第三方代码与许可（M0）

本仓库冻结的 D0 技术文档只是选型及复用计划，不表示其中所有组件已经被集成。

| 已使用上游 | 固定版本 | 实际复用范围 | 许可 |
| --- | --- | --- | --- |
| [诗仙大闯关](https://github.com/xuliang2024/shici-challenge/tree/6e185f98c124d30a15b762514a9178088e35c317) | `6e185f98c124d30a15b762514a9178088e35c317` | `古诗大闯关-小游戏/js/ui/widgets.js` 的触摸热区模式改成 `apps/minigame/zones.cjs`；未引入题库、美术、字体、音频或其 CloudBase 服务 | [MIT 原文](LICENSE-shici-MIT.txt) |
| [英语 PK](https://github.com/maxso5467-dot/english-pk/tree/bc67d1a1c363ba09dda73efbe32aafea802174bd) | `bc67d1a1c363ba09dda73efbe32aafea802174bd` | `server/scoring.js` 的服务器接收时间计分思想，改写为 `packages/rules/scoring.ts`；M0 固定分测试，不采用上游速度分、末三题倍数、SQLite 或题库 | [MIT 原文](LICENSE-english-pk-MIT.txt) |
| Colyseus | core 0.18.33、ws-transport 0.18.7、SDK 0.18.11、Schema 5.0.53 | 实际 QueueRoom/Match Room、匹配、保留座位、重连、HTTP/二进制 WS | MIT |
| Drizzle ORM / pg | 0.45.4 / 8.23.1 | PG 连接、事务和基础 ORM 接入；持久层使用参数化 SQL 明确锁和事务 | Apache-2.0 / MIT |
| Express / Zod | 5.3.0 / 4.6.7 | HTTP 路由及输入校验 | MIT |
| [@noble/hashes](https://github.com/paulmillr/noble-hashes) | 2.5.1（原锁定传递依赖，现直接锁定） | 仅开放数据域本人归属摘要及服务端对应摘要；不向主域输出好友资料，不依赖真机 WebCrypto | MIT |
| whatwg-url-without-unicode | 8.0.0-3 | 原生微信运行环境缺少 URL/URLSearchParams 时使用纯 JS 实现；不伪造微信接口 | MIT |

npm 完整解析版本与完整性由 `package-lock.json` 固定。原生游戏构建按 esbuild 实际输入生成 `dist/minigame/THIRD_PARTY_NOTICES.txt`，逐一包含 SDK、Schema 及所有打包进客户端的 npm 依赖的许可原文，而不仅是顶层声明；新增依赖缺许可文件时构建失败。服务端 npm 依赖安装目录保留其原始许可文件。若后续单独打包服务端，必须同样生成该工件对应的许可清单。

鸿琪竞技场、诗仙后台 React/AntD 组件、机器人及开放数据域实现，在本阶段尚未导入。题目为原创撰写的五个自有事实筛查样本，并非上游题库；不使用第三方音乐、视觉资产或生产凭据。生产题库及美术/音频授权是后续里程碑条件。
