# Battle Game · V1.1 完整游戏工程候选

微信小游戏（原生 Canvas，不是 WXML 普通小程序）。完整产品范围的隔离工程候选，含三种对战、题库、成长排行、运营、隐私及默认关闭的广告接线。尚未取得真实微信及平台验收，不是正式上线许可。

当前唯一冻结范围：[V1.1 需求文档](docs/需求文档.md) / [V1.1 技术文档](docs/技术文档.md)，为 [PR #2](https://github.com/pyxm1618/battle-game/pull/2) 全新独审通过的准确 6ca61ba4d7e80ccd2bb80604b55d0e7656617581 文档原件，两份文件逐字保留当时的候选状态说明及历史记录。V1.1 仅广告变现、不做用户收费；早期 M0 验收说明保留历史，不再决定现行商业范围。[完整隔离运行与验收](docs/隔离运行与验收.md)；[M0 历史验收](docs/M0-验收说明.md)。当前开发候选按业主后续明确的全力推进指令完成可独立工程任务，真实平台阶段仍逐项未验、不得冒签。

## 本地可重复运行

Node.js 工程验收的准确补丁由仓库根 `.node-version` 唯一指定（当前 24.24.0），`engines` 的宽范围只表示兼容主版本，不替代验收。先安装该补丁与 PostgreSQL（实测 18.6），保证测试用户可运行 `initdb/pg_ctl/psql/createdb`，不用系统生产数据库。

```sh
# 例如本地使用 nvm（其他版本管理器也读取同一文件）
nvm install "$(cat .node-version)"
nvm use "$(cat .node-version)"
node scripts/check-node-version.mjs
npm ci --ignore-scripts
npm run typecheck
# PostgreSQL 不在 PATH 时，设置 PG_BIN 为其 bin 目录；否则省略。
PG_BIN=/path/to/postgresql/bin npm test
npm run build
```

标准测试脚本创建和停止独立临时 PG 实例、普通应用用户及本项目专用数据库；自动在本次自建数据库的 public 中建立合成既有题包、账号、会话、对局和答题作为哨兵，再跑完整测试及重复直接测试，核对活动指针和全部记录指纹不变。每个写库测试文件通过同一入口新建其独占的随机命名 schema，验证连接的实际 search_path 只有自身 schema 和 pg_catalog，所有业务迁移、题库、对局均在该 namespace。结束时只删除本次成功创建的独占 schema。不存在清空 public、重建既有库或复用上次测试 schema 的步骤。若角色没有新建 schema 的权限，明确拒绝而不进行业务写入。真实本地 HTTP/WS 与生成的小游戏 bundle 一起跑。成功时清理该独占临时集群，失败时保留本项目的日志及停止后的集群以供查证。最终默认构建不配置地址、无法进局，不包含测试密钥。第三方许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

未来托管 CI 必须先由版本选择步骤读取同一 `.node-version`（例如 setup-node 的 `node-version-file`），再运行 `node scripts/check-node-version.mjs`、锁定依赖安装及上述测试。常规 npm 入口、运行脚本及直接写库测试入口均核对准确版本，校验输出实际 Node 补丁；不匹配即停止。本阶段并未启动托管 CI。

需要手动运行时，仅使用已有独立本机 `battle_m0` 或 `battle_m0_...` 数据库。程序只监听 loopback，不能直接公开。数据库地址须带明确本机地址、端口、用户名、密码及专用库名，不能用默认 PG 环境或 URL 查询参数。已有授权专库需要复跑时可显式设置 `PG_TEST_URL` 后运行 `npm run test:db`，或直接 `node --test tests/store.test.ts` 等；同样使用当次独占新 schema，要求角色具备创建 schema 权限，不覆盖已有成果，重复运行可用。未获授权不用已有数据库，优先 `npm test`。若强制中断遗留自己专属 schema，下次仍新建而不接管或清理遗留空间。可以在本机通过自定义合成密钥启动分离的本地模式：

```sh
# 以下值均为自有隔离数据库与本地合成测试配置，非微信密钥。
export BG_DATABASE_URL='postgresql://battle_test:your-local-password@127.0.0.1:5432/battle_m0'
export BG_MODE=local-test
export BG_TEST_KEY='your-local-test-key'
npm start
```

另一终端用同一合成密钥和实际 localhost 端口生成隔离客户端：

```sh
BG_CLIENT_MODE=local-test BG_CLIENT_ENDPOINT=http://127.0.0.1:2567 BG_CLIENT_FIXTURE_KEY='your-local-test-key' npm run build
```

这是隔离合成身份，不是微信真实账号；不得发布或暴露该模式。清理测试配置后重新运行默认 `npm run build`。真实 AppID、合法域名和真实双机条件未获准前，不执行第三方真实登录、不部署、不实际收费；独立工程成果不替代 M0 真实平台通关或后续正式验收。

## 微信好友榜隔离接线合同（非真实开通）

好友榜固定使用全时段 `battle_rating_v1`，独立于全服/周榜筛选。现有后端 `FriendSyncProvider` 是待真实授权核验的条件写入端口：必须在合法的该应用、当前账号和数据代内原子地写入 `{points,revision,binding}` 并证实同一值；`binding` 是只针对本应用、当前账号代和该平台身份的不可逆摘要，而不是凭据。相同版本/分值的旧格式缺少 `binding` 时，只能凭经证实的条件写补齐；如果旧值冲突、账号代已变而平台不支持安全清理/迁移，或不能确认实际写入，则保持不可用/待同步，不伪造成功。服务端不读取好友关系。主域只把本人的当前确认版本/分数和作用域摘要传给授权开放域，不传任何好友 openid 或名单。

开放域用微信返回的 `UserGameData.openid` 按作用域重新计算摘要确定本人，并独立调用[本人的云托管读取](https://developers.weixin.qq.com/minigame/dev/api/open-api/data/wx.getUserCloudStorage.html)核对当前账号的确切值。不能识别、缺少本人读回、同版冲突或滞后时显示“好友榜未同步 / 不可核验”，不将本人的版本施加于其他好友。确实没有同玩好友但本人读回一致时仍可显示真实空榜。好友列表只在开放域渲染到共享 Canvas；任何真实权限、条件写协议、两个微信真实用户与真实真机的读回仍须独立验收。
