# 发布与验证

[投稿流程](../CONTRIBUTING.md) · [校验工作流](../.github/workflows/validate.yml) · [线上索引](https://mixyun-market.shizuku11451.workers.dev/registry.json)

## 合并前

1. 对照 `plugins/<id>/plugin.json` 检查版本、权限、入口和新增资源。查看 `registry.json` 差异，确认每个变更文件都有新摘要。
2. 解决并行 PR 的冲突时，先合并插件代码和清单，核对版本号，再运行 `node scripts/validate.mjs --sync <id>`。同一 ID 的两个发布版本应使用不同版本号。
3. 运行 `node scripts/validate.mjs` 和 `node --test tests/*.test.mjs`。在 Mixyun 里试用受影响的功能，PR 通过自动检查和人工审查后合并。

## Cloudflare 发布配置

[Cloudflare 部署 PR](https://github.com/Shizuku11451/mixyun-plugins/pull/14) 引入 `scripts/build-market.mjs` 和 `wrangler.jsonc`。在包含这两个文件的版本中，维护者可以先生成 `dist/`，核对文件列表后发布。

```sh
node scripts/build-market.mjs
npx wrangler@4.176.0 login
npx wrangler@4.176.0 deploy
```

自动发布需要在 GitHub Actions 中配置仓库变量 `CLOUDFLARE_ACCOUNT_ID` 和仓库密钥 `CLOUDFLARE_API_TOKEN`，令牌权限限定为目标账户的 Workers Scripts 编辑。检查 `main` 对应的 `deploy` 任务是否成功，`validate` 只负责检查。

## 确认分发状态

GitHub 原始索引跟随 `main`。Cloudflare 返回最近一次部署的内容。检查 Actions 中对应提交的发布任务，再用以下命令逐字节比较线上索引与当前检出的发布版本。

```sh
curl -fsS https://mixyun-market.shizuku11451.workers.dev/registry.json -o /tmp/mixyun-registry.json
cmp registry.json /tmp/mixyun-registry.json
```

`cmp` 成功时没有输出。若内容不同，核对部署对应的提交、工作流结果以及客户端使用的订阅地址。确认索引后，在隔离的客户端数据目录中刷新市场，安装或更新目标插件，检查版本、图标和启用状态。

## 回退

发现已发布的插件异常时，在修复分支恢复可用的代码和资源，将插件版本提高到已发布版本之上，重新同步索引、验证、提交 PR。发布后从市场执行一次更新，确认旧安装可以升级。
