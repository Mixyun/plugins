# 发布与验证

[投稿流程](../CONTRIBUTING.md) · [校验工作流](../.github/workflows/validate.yml) · [线上索引](https://mixyun.cc/market/registry.json)

## 合并前

1. 对照 `plugins/<id>/plugin.json` 检查版本、权限、入口和新增资源。查看 `registry.json` 差异，确认每个变更文件都有新摘要。
2. 解决并行 PR 的冲突时，先合并插件代码和清单，核对版本号，再运行 `node scripts/validate.mjs --sync <id>`。同一 ID 的两个发布版本应使用不同版本号。
3. 运行 `node scripts/validate.mjs` 和 `node --test tests/*.test.mjs`。在 Mixyun 里试用受影响的功能，PR 通过自动检查和人工审查后合并。

## 官网市场同步

官网服务器每 5 分钟检查 `main`。对应 push 的 `validate` 任务通过后，服务器按提交 ID 拉取快照，只发布索引列出的文件。发布过程不执行快照中的脚本，也不需要 GitHub 写权限或 SSH 部署密钥。下载失败、校验失败、索引指定外部 `baseUrl` 或发布前分支发生变化都会保留现有版本。旧 Workers 的 `deploy` 任务独立运行。

运维文件在 [deploy/](../deploy/)。在使用 systemd、Python 3.11 和 Caddy 的主机上：

1. 创建无登录权限的 `mixyun-market` 系统用户及同名组。将 `sync_market.py` 安装在 `/usr/local/lib/mixyun-market/`，将同目录下的 service 和 timer 文件安装到 `/etc/systemd/system/`。这些配置由管理员维护，不随插件更新而执行新版本。
2. `systemctl daemon-reload` 后先运行 `systemctl start mixyun-market.service`。检查 `/var/lib/mixyun-market/current` 指向已验证的提交，再用 `systemctl enable --now mixyun-market.timer` 开启定时任务。用 `journalctl -u mixyun-market.service` 查看错误。
3. 将 `market.caddy` 放在 `/etc/caddy/`，在官网站点块中 `import /etc/caddy/market.caddy`，将原站文件服务放在无匹配条件的 `handle` 块里。验证配置后平滑重载。市场文件设置 `no-store, no-transform`，避免新旧文件混用或内容被改写。
4. 手工回退时先停止 timer 并确认同步服务已结束。保留版本位于 `/var/lib/mixyun-market/` 下，确认旧提交后用临时软链接原子替换 `current`。修复并验证 `main` 后恢复定时任务。离线回归：`python3 -B -m unittest discover -s deploy`。

## 旧客户端的 Cloudflare Workers 发布配置

仓库中的 `scripts/build-market.mjs` 校验并生成 `dist/`，`wrangler.jsonc` 指定 Cloudflare Workers 静态资源目录。维护者核对文件列表后发布。

```sh
node scripts/build-market.mjs
npx wrangler@4.176.0 login
npx wrangler@4.176.0 deploy
```

自动发布需要在 GitHub Actions 中配置仓库变量 `CLOUDFLARE_ACCOUNT_ID` 和仓库密钥 `CLOUDFLARE_API_TOKEN`，令牌权限限定为目标账户的 Workers Scripts 编辑。检查 `main` 对应的 `deploy` 任务是否成功，`validate` 只负责检查。

## 确认分发状态

检查 `main` 对应的 `validate` 任务，再用以下命令逐字节比较线上索引和本地检出的同一提交。旧客户端的 Workers 入口则单独核对 `deploy` 任务。

```sh
curl -fsS https://mixyun.cc/market/registry.json -o /tmp/mixyun-registry.json
cmp registry.json /tmp/mixyun-registry.json
```

`cmp` 成功时没有输出。若内容不同，核对部署对应的提交、工作流结果以及客户端使用的订阅地址。确认索引后，在隔离的客户端数据目录中刷新市场，安装或更新目标插件，检查版本、图标和启用状态。

## 回退

发现已发布的插件异常时，在修复分支恢复可用的代码和资源，将插件版本提高到已发布版本之上，重新同步索引、验证、提交 PR。发布后从市场执行一次更新，确认旧安装可以升级。
