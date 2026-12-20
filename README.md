<div align="center">

# 音桥 · Soundweave

**聚合网易云音乐、QQ 音乐与酷狗音乐的 Windows 播放器**

一次搜索，选出喜欢的版本，把三个平台的歌排进同一个播放队列。

[获取音桥](#获取音桥) · [使用指南](WINDOWS.md) · [从源码构建](#从源码构建) · [反馈问题](https://github.com/vtbs-infra/Music_Integration/issues)

</div>

![音桥的发现音乐页，左侧为三个音乐账号，中间为热门单曲和来源，底部为播放控制栏](docs/soundweave.png)

## 用音桥听歌

- **聚合搜索。** 按 `Ctrl + K` 搜索歌名或歌手。结果保留平台来源和时长，方便挑选原唱、现场版或翻唱。
- **混合播放。** 点播单曲时保留已有队列。右键可插播、追加到队尾或查找其他平台版本，也可以拖动排序。重启后能从上次的位置继续听。
- **查看歌词。** 点击播放器左下角的封面或歌名，查看专辑和滚动歌词。点击带时间标记的歌词可跳到对应段落。
- **本地歌单。** 将三家平台的歌曲放进同一张本地歌单，按歌名或歌手筛选，导出 JSON 或带音桥曲目标识的 M3U 清单。
- **管理歌单。** 登录后可在「我的歌单」查看各平台的歌单。在网易云自建歌单中添加或移除歌曲时，音桥会先显示改动，等你确认后再保存并核对结果。
- **跨平台收藏。** 在 QQ 音乐或酷狗音乐的歌曲旁点 `＋`，从网易云搜索结果中选定同一录音，再选择要保存的网易云歌单。

在「设置与日志」中可切换浅色、深色或跟随系统，也可开启关闭窗口时最小化到托盘。音桥支持键盘媒体键和 Windows 系统媒体控制。

每首歌都从标注的平台播放。可播放范围和实际音质由该平台的曲目授权与账号权益决定，底部播放器会显示实际返回的音质。

## 获取音桥

音桥支持 **Windows x64**，运行时需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。无需安装三家官方桌面客户端。

目前可按下方步骤从源码构建。若 [Releases](https://github.com/vtbs-infra/Music_Integration/releases) 提供 `Soundweave-Windows-x64.zip`，下载解压后双击 `Soundweave.exe` 即可运行。

打开音桥后，可以直接浏览榜单、搜索并播放免费曲目。要访问个人歌单或使用会员权益，请在左侧「音乐账号」选择对应平台扫码。下次启动时，音桥会尝试恢复仍有效的会话。

## 从源码构建

准备好 Git、Rust 稳定版（MSVC 工具链）、Visual Studio C++ 桌面开发工具和 Windows SDK。详细步骤见 [Tauri 的 Windows 环境说明](https://v2.tauri.app/start/prerequisites/#windows)。

```powershell
git clone https://github.com/vtbs-infra/Music_Integration.git
Set-Location Music_Integration
cargo build --release --locked
.\target\release\soundweave.exe
```

界面资源随程序一起编译。构建和运行单个可执行文件无需 Node.js。若要生成包含使用指南和第三方许可的便携包，请安装 Node.js，运行 `.\tools\package.ps1`。若依赖已缓存，可加 `-Offline` 离线构建。

## 数据与反馈

音桥使用 Windows DPAPI 保护本机登录会话。歌单快照、收藏和播放偏好保存在本机。详见[账号与本地数据](WINDOWS.md#账号与本地数据)。

遇到问题时，请在 [GitHub Issues](https://github.com/vtbs-infra/Music_Integration/issues) 写明音桥版本、Windows 版本、音乐平台和复现步骤。请勿上传登录二维码、Cookie、令牌或本地数据库。

## 许可证与致谢

音桥的原创代码采用 [Parity Public License 7.0.0](LICENSE.md)。贡献者为 QingKong Isaac 和 Fox-yun。

音桥基于 Rust、Tauri 2 和 SQLite 构建。音乐平台适配器使用并修改了 [RustMusic](https://github.com/LingyunStudio/RustMusic/tree/94627ec362cae1f1912e72ccf9a597fad02f9da4/src-tauri/src) 的部分代码，版权归 LingyunStudio 所有，按 [Apache License 2.0](vendor/rustmusic/LICENSE) 使用。

音桥是独立的第三方客户端，与上述音乐平台无官方隶属关系。
