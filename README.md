# QQ 音乐、网易云音乐与酷狗音乐的开源整合方案

## Windows 验证程序「音桥」

本工作区已提供 [Windows x64 程序](dist/Soundweave.exe)、[便携压缩包](dist/Soundweave-Windows-x64.zip)和[验证步骤与开发说明](WINDOWS.md)。三平台可聚合搜索和播放，网易云音乐另支持向自己的歌单逐首回写。登录与会员权限的验证结果可在左下角「验证记录」查看。

下文为开发前的开源项目调研。音桥实测结果单独记录在 [Windows 验证说明](WINDOWS.md) 中。

**更新于 2026 年 12 月 20 日（北京时间）。** 面向中国大陆个人用户，兼顾酷我、咪咕、汽水音乐和哔哩哔哩。资料来自项目文档、发布记录和公开问题单，未登录真实账号测试播放或回写。文中的版本号用于定位核对依据。

## 先按目标选

| 你希望做到什么 | 优先试用 | 最需要确认的一点 |
|---|---|---|
| 在电脑上把三家的歌和本地文件放进同一张歌单 | [CoCo Music](https://github.com/markcxx/CoCoMusic) | 混合歌单保存在本地，各首歌仍由各自来源播放 |
| Windows 11 上沿用各家的会员，同时听 NAS 里的歌 | [RustMusic](https://github.com/LingyunStudio/RustMusic/blob/v0.9.3/README.md) | 三家都写明可导入账号歌单，发布版只对网易云明确写了红心同步 |
| Android 和电脑上整理三家账号的歌单 | [Q-music](https://github.com/Nshpiter/Q-music) | 可选原平台歌单保存歌曲，在线播放还要另配音源 |
| iPhone 上集中浏览三家歌单 | [Beans Music](https://github.com/XIaodou0416/Beans-Music) | 要考虑签名安装，酷狗歌单能否写回还需验证 |
| 在苹果设备上把一首歌收藏到其他平台 | [Coda](https://github.com/Wow-CaiCai/Coda/releases/tag/v0.1.6) | 会匹配目标平台的版本，需要插件支持搜索和收藏 |
| 保留官方客户端，只想少切窗口 | [LyricHover](https://github.com/BochengYao/LyricIsland) | Windows 上统一歌词和播放控制，找歌、收藏仍在原客户端 |
| 想备份、换平台，或担心第三方播放器日后失效 | [Playlist Out](https://github.com/LengxiQwQ/playlistout) | 先核对每张歌单导出的歌曲数量，再保存 JSON 和 CSV。曲目清单不含音频文件 |

**最容易混淆的是“同步”。** 以一首来自 QQ 音乐的歌为例，加入本地混合歌单、存回 QQ 自建歌单、在网易云找到相同录音再收藏，是三个不同的操作。本次查阅的项目中，未找到能可靠地让三家官方账号持续互相同步新增、删除、排序和听歌记录的完整方案。会员可播范围也要逐平台确认。

## 一、能直接用原账号做什么

这里的“导入”表示把已有歌单读到客户端。“回写”表示能在原平台客户端看到修改。只写明导入时，表中不推定可以回写。

| 方案及核对版本 | QQ 音乐 | 网易云音乐 | 酷狗音乐 | 优势与限制 |
|---|---|---|---|---|
| [CoCo Music](https://github.com/markcxx/CoCoMusic) · [0.1.8](https://github.com/markcxx/cocomusic/releases/tag/v0.1.8) | 独立登录、搜索、推荐 | 独立登录、搜索、私人 FM | 普通版与概念版分别接入 | Windows、macOS、Linux。切平台时队列继续，混合歌单能加本地文件。搜索可切来源，安装包据作者说明尚未做开发者签名 |
| [RustMusic](https://github.com/LingyunStudio/RustMusic) · [0.9.3](https://github.com/LingyunStudio/RustMusic/blob/v0.9.3/README.md) | 扫码、播放、导入歌单 | 同左，另有红心同步、每日推荐 | 扫码、播放、导入歌单 | 可在同一队列听本地文件、三家曲库和 Navidrome。作者[主力维护 Windows 11](https://github.com/LingyunStudio/RustMusic/issues/17)，另有 macOS 和 Linux 版，无移动版计划 |
| [Q-music](https://github.com/Nshpiter/Q-music) · [0.4.50](https://github.com/Nshpiter/Q-music/releases/tag/v0.4.50) | 读取账号歌单、同平台收藏 | 同左，可回传网易云曲目的收听记录 | 读取账号歌单、同平台收藏 | Windows、macOS、Arch Linux、[Android](https://github.com/Nshpiter/Q-music/blob/android/README.md)。能指定有编辑权限的原平台歌单。默认点心形存到本地，登录后仍需另配播放源 |
| [Beans Music](https://github.com/XIaodou0416/Beans-Music) · [1.6.6](https://github.com/XIaodou0416/Beans-Music/releases) | 歌单同步、收藏 | 歌单同步、增删歌单、添加歌曲 | 搜索、歌单广场、同步到本地 | iOS 15+。三家都能[把歌单带到本地](https://github.com/XIaodou0416/Beans-Music/blob/main/CHANGELOG.md)，[账号操作说明](https://github.com/XIaodou0416/Beans-Music/blob/main/FEATURES.md)对 QQ 和网易云更详细。自行构建须有 Mac、Xcode 和签名条件 |
| [FuoEvolve](https://github.com/feeluown/FuoEvolve/blob/master/README.zh-CN.md) · [1.7.2](https://github.com/feeluown/FuoEvolve/releases) | 个人音乐库、歌单、推荐 | 收藏、歌单、云盘音乐 | 当前支持清单未列出 | Android 和三大桌面系统。统一搜索，也适合同时听 B 站。若酷狗是主力，优先选前几项 |

**版本差异会影响结论。** RustMusic 的[主分支说明](https://github.com/LingyunStudio/RustMusic)把三家功能合并介绍，而 [0.9.3 随版说明](https://github.com/LingyunStudio/RustMusic/blob/v0.9.3/README.md)逐家列出。上表采用后者。喜欢自己写脚本的桌面用户还可看 [FeelUOwn](https://github.com/feeluown/FeelUOwn) 的文本歌单和控制接口，另有 [QQ 插件](https://github.com/feeluown/feeluown-qqmusic)与[网易云插件](https://github.com/feeluown/feeluown-netease)。需留意插件和主程序的版本兼容。

## 二、统一搜索、播放和歌词

| 方案 | 三家平台接入方式 | 优点 | 主要成本或缺点 |
|---|---|---|---|
| [Listen 1](https://listen1.github.io/listen1/) | 文档列出三家，也支持酷我、咪咕、B 站 | 浏览器扩展或桌面版，便于找歌和建自己的歌单 | [桌面发布页](https://github.com/listen1/listen1_desktop/releases)所见最新版为 2025 年 6 月的 2.33.0。2026 年 9 月有用户报告 [QQ 部分曲目无法播放](https://github.com/listen1/listen1_desktop/issues/1411)、[网易云搜索页加载失败](https://github.com/listen1/listen1_desktop/issues/1409)，先试常听的歌 |
| [Folia](https://github.com/chthollyphile/folia-major) | 内置 QQ 和酷狗。网易云从 [0.8.3](https://github.com/chthollyphile/folia-major/releases/tag/v0.8.4) 起改为社区模组 | 桌面、Web、Docker，可结合本地文件和 Navidrome，全屏歌词是特色 | 三家一起用要维护额外模组。能从网易云匹配歌词，不代表已接入网易云播放 |
| [LX Music 洛雪](https://github.com/lyswhut/lx-music-desktop) | [内置多平台目录](https://lxmusic.toside.cn/desktop/scheme-url)，在线播放需[自定义源](https://lxmusic.toside.cn/desktop/faq/cannot-play-and-download) | 桌面和 [Android](https://github.com/lyswhut/lx-music-mobile)，可在设备间[同步 LX 收藏](https://lxmusic.toside.cn/desktop/faq/sync) | [更新在线歌单](https://lxmusic.toside.cn/desktop/faq/songlist-update)会覆盖对应本地列表。桌面 [2.12.7](https://github.com/lyswhut/lx-music-desktop/releases) 仍在修复问题，开发重心已转向 Any Listen |
| [MusicFree](https://github.com/maotoumao/MusicFree) · [桌面版](https://github.com/maotoumao/MusicFreeDesktop) | 三家在线搜索、导入、播放均取决于插件。[官方示例库](https://github.com/maotoumao/MusicFreePlugins)已停止提供国内厂商音源 | Android、HarmonyOS、桌面。可听本地音乐，移动版支持 WebDAV 备份，也可配[歌单导入插件](https://github.com/LengxiQwQ/playlistout/blob/main/plugins/musicfree/README.md) | 插件可能只处理歌单或歌词，要分别核对可播放范围和维护情况 |
| [Coda](https://github.com/Wow-CaiCai/Coda) | 现版三家均依赖插件。[插件文档](https://github.com/Wow-CaiCai/Coda/blob/main/PluginSDK/GUIDE.md)说明旧版曾内置平台 | Mac、iPhone、iPad。具备[跨平台匹配后收藏](https://github.com/Wow-CaiCai/Coda/releases/tag/v0.1.6)的界面，可合并或分组看歌单 | 目标插件需要支持相应操作，匹配也可能选错录音。iOS 需[自行签名安装](https://wow-caicai.github.io/Coda/) |
| [LyricHover 歌词岛](https://github.com/BochengYao/LyricIsland) | 通过 Windows 系统媒体会话识别三家正在播放的客户端 | 保留原客户端的登录、会员与播放逻辑，统一切歌、歌词和进度显示 | 只能控制原客户端提供的功能。网易云内拖动进度可能不同步，不合并曲库 |

## 三、备份和搬运歌单

| 工具 | 输入与输出 | 适用场景与限制 |
|---|---|---|
| [Playlist Out](https://github.com/LengxiQwQ/playlistout) · [3.1.0](https://github.com/LengxiQwQ/playlistout/releases) | QQ、网易云、酷狗等歌单，可导出 JSON、CSV、Excel、TXT 等。另有 [本地命令行版](https://github.com/LengxiQwQ/playlistout/blob/main/cli/README.md) | 适合长期备份。QQ 和网易云可批量取公开歌单。支持为部分来源生成 LX、Listen 1 导入文件，也可接入 MusicFree |
| [GoMusic](https://github.com/Bistutu/GoMusic) | 三家的公开歌单或酷狗码，转成歌名与歌手文本，可按 500 首分批 | 适合一次性搬家。QQ 与网易云互转时用[目标客户端的文本导入](https://music.unmeta.cn/)，结果由目标平台匹配，需要复核 |
| [歌单无界 LocalMusicHelper](https://github.com/Winnie0408/LocalMusicHelper) | 三家在线歌单与手机本地音频匹配，输出椒盐音乐、APlayer、Poweramp 等可读的歌单 | 适合已有 MP3、FLAC 等文件的 Android 用户。可保留原来顺序，缺少音频或标签错误时要补查。工具只转换清单 |

**酷狗用户尤其要核对歌曲数量。** 按 [Playlist Out 支持说明](https://github.com/LengxiQwQ/playlistout)，普通酷狗歌单免登录只解析前 10 首，完整导出需扫码登录。酷狗概念版的集合歌单可免登录完整解析。这项限制仅适用于这里介绍的导出方式。

### 一次迁移如何验收

1. **保留原单。** 每个平台先选一张超过 10 首、有现场版和同名曲的歌单。原始 JSON 留作备份，CSV 用于核对。私密歌单优先用可信客户端的本地方式处理。
2. **核对完整度。** 对照原平台总数和实际导出数。若采用 [Playlist Out 数据格式](https://github.com/LengxiQwQ/playlistout/blob/main/docs/JSON-SCHEMA.md)，检查 `trackCount`、`loadedTrackCount` 和 `isPartial`。字段缺失时直接数曲目并抽查末尾几首。
3. **防止错配。** 保留来源、原曲 ID 和顺序。跨平台优先核对可用的 ISRC，再看歌手、专辑、时长及 Live、伴奏、重制版等标记。遇到不同版本就分开保留。
4. **验证回写。** 新建空白测试歌单，添加一首歌后回官方 App 刷新，确认写入哪个账号。再试一首常听的会员曲能否完整播完，确认无误再批量迁移。

## 四、自建曲库和二次开发

| 方案 | 解决的问题 | 需要自己承担的部分 |
|---|---|---|
| [Holly Music](https://github.com/redcatH/HollyMusic/blob/main/README.zh-CN.md) | 家庭成员各自保存收藏、歌单、历史。支持 Web 和 Subsonic 客户端 | 需部署服务和配置播放源。[导入矩阵](https://github.com/redcatH/HollyMusic/blob/main/docs/USER-GUIDE.md)列明 QQ 可导入公开链接，网易云要含歌曲 ID 的 CSV，酷狗可从发现页保存，暂不支持直接导入链接 |
| [Navidrome](https://github.com/navidrome/navidrome) | 以已有音频文件为主库，提供多用户、浏览器播放、转码和 Subsonic 接口。可配 RustMusic、Folia | 自备文件、存储、备份和服务器。不会自动读取三家账号的会员曲库 |
| [Meting](https://github.com/metowolf/Meting) + [MetingJS](https://github.com/metowolf/MetingJS) + [APlayer](https://github.com/DIYgod/APlayer) | 开发者用统一接口查歌和歌单，在网页嵌入播放器。文档列出网易云、腾讯音乐和酷狗 | 还要处理接口变动、播放授权、版本匹配和数据持久化。适合做原型，不能直接当作三家账号同步服务 |

### 许可证和账号边界

项目名链接指向原仓库或项目文档。代码许可证与曲目播放权限分开核对。比如 CoCo Music 标注 GPL-3.0，RustMusic 标注 Apache-2.0，Playlist Out 和 Beans Music 标注 MIT。插件和自建服务的条款要另看。

[LX Music](https://lxmusic.toside.cn/desktop/license)、[MusicFree](https://github.com/maotoumao/MusicFree) 和 [FeelUOwn](https://github.com/feeluown/FeelUOwn) 在标准许可证之外还写有使用说明或非商业要求。[Any Listen](https://github.com/any-listen/any-listen) 支持桌面和 Web，能直接听本地及 WebDAV 音乐，在线内容靠扩展。它明确要求商用须另获书面许可，按 [OSI 定义第 6 条](https://opensource.org/osd) 仅作源码公开的相邻方案列出。

需要授权时，先确认维护者、登录目标和插件权限。不要把账号 Cookie、令牌或含登录状态的备份提交到陌生网站或公开问题单。只需统一控制，优先保留官方客户端。只需整理公开歌单，优先用无需提供账号凭据的导出功能。
