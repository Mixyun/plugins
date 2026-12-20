# Mixyun 插件市场

给 [Mixyun](https://github.com/Shizuku11451/mixyun) 添加音乐来源、歌词和播放工具。可以只安装自己常用的插件，之后在设置里单独启用或停用。

[安装与更新](#安装与更新) · [切换订阅源](#切换订阅源) · [开发插件](CONTRIBUTING.md) · [市场索引](registry.json)

## 有哪些插件？

| 音乐来源 | 可以做什么 | 安装后试一试 |
| --- | --- | --- |
| [网易云音乐](plugins/netease/) | 搜索、歌词、歌单、相似歌曲和扫码登录 | 在「设置 → 账户」登录后，打开音乐库查看个人歌单 |
| [QQ 音乐](plugins/qqmusic/) | 搜索歌曲、播放公开音频、查看歌词 | 搜索歌曲，播放后打开歌词面板 |
| [酷狗音乐](plugins/kugou/) | 搜索歌曲、播放免费音频 | 在搜索结果中选择酷狗音乐 |
| [哔哩哔哩](plugins/bilibili/) | 搜索视频、解析 BV 号、播放视频音频、扫码登录 | 在搜索框粘贴 BV 号，选择要听的分 P |

**播放工具** · [Remaining Time](plugins/remaining-time/) 在播放页和侧边栏显示当前歌曲与队列的剩余时间。也可以在命令面板运行 `Remaining time: announce`。

## 安装与更新

1. 打开 Mixyun 的 **市场 → 插件**，或从 **设置 → 插件 → 获取插件** 进入。
2. 选择插件，查看作者和权限，点击 **安装**，按提示启用。
3. 支持登录的音源会在 **设置 → 账户** 中提供登录入口。已安装插件可在 **设置 → 插件** 中管理。

有新版本时，在市场卡片上点击更新。市场索引缓存 10 分钟，按 <kbd>F5</kbd> 或在 macOS 按 <kbd>⇧</kbd> + <kbd>⌘</kbd> + <kbd>R</kbd> 可立即刷新。

## 切换订阅源

如果插件列表已经正常显示，可以直接安装。需要手动配置时，在 **设置 → 插件 → 社区插件市场** 打开远程插件市场，将下面的地址粘贴到「注册表地址」。点击 **验证**，核对插件数量后选择 **使用此注册表**。

```text
https://mixyun-market.shizuku11451.workers.dev/registry.json
```

已经从其他地址安装过同名插件？先查看[来源冲突与更新排查](docs/marketplace.md)。

## 参与维护

| 想做的事 | 从这里开始 |
| --- | --- |
| 反馈播放、登录或歌词问题 | [提交问题](https://github.com/Shizuku11451/mixyun-plugins/issues/new)，附插件版本、系统、复现步骤和公开歌曲或视频 ID |
| 写第一个插件 | [开发与投稿](CONTRIBUTING.md) · [可运行示例](examples/hello-mixyun/) |
| 给插件添加文件、权限或音源标识 | [插件清单与索引规范](docs/registry.md) |
| 更新市场、检查线上文件 | [发布与验证](docs/publishing.md) |
