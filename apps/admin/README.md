# 问答对战运营台（M2）
这是独立的运营 Web 界面。玩家小游戏不加载后台包、样例题库或管理员凭据。没有商城、支付、广告开户或部署任务。

## 接入和运行
1. Node 按根目录 `.node-version`。按根锁安装服务端依赖；在本目录单独执行 `npm ci --ignore-scripts && npm run build`，使用锁定的 React 19.3.1、React DOM 19.3.1、Ant Design 5.29.3、React 19 补丁 1.0.3、Vite 6.4.5。依赖经本地构建验证，运行时代码使用上一阶段确认的相同基础组件版本，没有复制原诗仙的业务源码、云函数、商用素材或账号数据。构建包含所用第三方模块的许可与署名，见 `dist/THIRD_PARTY_NOTICES.txt`。
2. 先执行现有 001–003 迁移，再执行 004。调用 `registerOpsRoutes(app,pool,{environment,appId,ops,authenticatePlayer})`，应在应用级 JSON parser 前挂载，它仅处理 `/ops` 和 `/me/feedback`。管理员界面构建物可在同源 `/admin/` 提供；运营服务默认已挂载同源构建目录。上游图标 SVG 包省略了 LICENSE 文件，按同一 Ant Design Icons 仓库 [MIT 原件](https://github.com/ant-design/ant-design-icons/blob/master/LICENSE) 随包补充。
本地开发 Vite 默认只监听 loopback，API 代理本机 2567。前端发同源请求；不需要将管理员凭据配置进微信包或页面。正式环境的 HTTPS 与账号配置另验。
3. `ops.staff` 每项为 `{id,secretDigest,permissions}`。每个员工使用自有、唯一且随机生成至少 24 字符的高熵凭据（不要拿短密码散列来代替）；服务端配置仅存 SHA-256 十六进制摘要；权限列表见 `apps/server/src/ops/review.ts`。从部署方控制的受保护配置注入，不放入源码、浏览器环境变量、操作日志或查询字符串。未配置时不能后台登录，员工客户端仅在当前页内存持有短期独立凭据。每次接口与复核重验权限；员工禁用或撤权应移除凭据/能力并刷新服务配置。玩家令牌与运营令牌不能混用。
4. 首次运行先登记分类 `science`（科学）、`folk`（年俗）及专题 `general`、`spring`。点选专题 → 加载通识或春节的原创草稿模板，或粘贴 JSON/CSV → 查看逐行预检 → 保存草稿 → 申请发布。另到“复核”选固定申请，查看版本与原始题目和来源，填写复核说明后明确通过。届时同一普通 PG 事务才安装不可变发布版并切换游戏实际开局读的指针；申请、预览、草稿和生成样例均不发布。
5. 可登记其他分类/专题。每个专题一次导入是**整版替换**，不静默拼接或删除旧局题目。CSV 列：`id,version,category,difficulty,stem,A,B,C,D,correct,explanation,source`，JSON 用同名字段。1–100 题/批，HTTP JSON 256KB；难度 easy/normal/hard。固定表头不得重名；支持引号、逗号与引号内换行。错误列/重复题/缺来源逐行返回，可以保有错草稿但不能进入发布流程。来源录入 HTTPS 资料地址，或采用“书目：作者｜书名｜版次/卷页”，仍须人工判断内容是否确实支持题目。纠错保留已发行的题号，改变内容时必须新版本；浏览器不能从服务端校验直接推断事实为真，仍需内容审核者查原始资料。
6. 撤回前核对可用发布版，老局继续使用老版本，未开局不再装载已撤回版本。不同 app/环境使用相互独立指针 `JSON.stringify([environment,appId,topic])`；游戏房间仍以用户可见的 topic slug 展示。对内容审核、玩家禁用/解除、工单回复分别发起和确认；权限不足、对象变化、版本不符、拒绝不会产生指定的状态变化；日志留在同环境同应用的数据库。账号禁用与解除均清除旧会话；新登录后的正式准玩、广告资格需其他模块独立验证。
7. 玩家 `POST /me/feedback` 发送 `{clientRef,kind,text}`。clientRef 为同一次提交的稳定标识；report 须本人同局的 matchId 和对手 subjectId，correction 须本人 matchId 和已揭晓的 0-based roundNo。玩家 `GET /me/feedback` 仅看自己原件、状态与实际回复。后台“反馈”按编号、类别或状态查询；发起处理/驳回再复核；不会因为工单关闭自动惩罚玩家。玩家、对局、统计均来自相应环境应用的实际记录，不包含平台 openid、凭据、原包或未揭晓题。从后台“玩家”单独发起和复核账号操作。此模块不根据本地活动推算广告收入。
8. `npm test` 在项目根由原生隔离专库运行 `tests/ops-m2.test.ts`。如需从实际 Chromium 执行 React 界面测试，先构建本目录，再以 `OPS_BROWSER_MODULE` 指向已安装的 Playwright Core 模块入口（绝对路径）、`OPS_BROWSER_BIN` 指向真实可执行 Chromium、`PG_BIN` 指向本机 PostgreSQL bin，再运行根测试。同一测试启动 loopback HTTP 与随机隔离数据库 schema，仅合成员工/玩家；不会登录任何真实微信或运营账号。不要使用线上数据库或真实运营凭据。

## 边界
十道通识及春节例题均为本项目原创措辞、引用 NASA 或故宫博物院公开事实。春节历史题的时间/地域限定写在题干与解析里。例题默认不是已签发的生产题库。页签及接口按权限动态可见；真实运营人、正式凭据保管与轮换、生产发布、真实微信双机、真实广告账户和官方收入数据均不在本地验收中。
