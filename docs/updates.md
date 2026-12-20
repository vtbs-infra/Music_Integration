# Windows 更新包签名与发布

音桥的 Windows x64 便携版从[项目的最新稳定版](https://github.com/vtbs-infra/Music_Integration/releases/latest)获取 `Soundweave-Windows-x64.json`。客户端使用编译时内置的 [update.pub](../update.pub) 验证清单。清单包含产品标识、目标平台、版本、文件大小、SHA-256 摘要和更新说明，使用 ECDSA P-256 与 SHA-256 签名。客户端仅接受更高的稳定版本。

## 生成更新文件

1. 在 `Cargo.toml` 和 `tauri.conf.json` 中设置相同的版本号，例如 `0.1.1`。更新本地 `Cargo.lock` 中的音桥版本。保持应用标识 `io.soundweave.musiclab` 不变。
2. 使用持有原签名密钥的 Windows 账户，在仓库根目录运行以下命令。更新说明最多 4096 字节，按 UTF-8 编码计算。

```powershell
.\tools\package.ps1 -SignUpdate -Notes '改善歌单同步和播放体验'
cargo test --release --locked verify_signed_package -- --ignored
```

3. 创建对应的 GitHub Release，例如 `v0.1.1`。上传下表中同一次构建产生的三个文件，保持文件名不变。确认附件完整后发布为最新稳定版。

| dist 目录文件 | 用途 |
| --- | --- |
| `Soundweave.exe` | 更新器下载的程序 |
| `Soundweave-Windows-x64.json` | 更新器校验的签名清单 |
| `Soundweave-Windows-x64.zip` | 手动安装包，含使用指南和许可证 |

发布后请保留原版本的附件。若要更正文件，请递增版本号并重新签名。只推送代码、创建标签或上传 ZIP 都不会触发应用内更新。首次使用更新器的用户需手动下载带更新器的版本。

## 密钥与构建

签名脚本使用当前 Windows 用户的 CNG 密钥库，密钥名为 `vtbs-infra.Music_Integration.Windows.Update.v1`。仓库仅保存公钥。普通开发和不带 `-SignUpdate` 的打包无需签名密钥。更新清单的签名供音桥校验，与 Windows Authenticode 签名分开。

原发布账户应妥善备份密钥和恢复资料。不要将私钥放入仓库、构建输出或发布附件。重装系统或更换签名账户前，请先确认可用的恢复方案。若原密钥丢失，已有客户端无法验证用新密钥签名的清单，需要用户手动安装带新公钥的版本。

仅在首次建立独立的更新渠道时使用 `tools/update-signing.ps1 -Initialize`。初始化不会覆盖现有公钥。独立发行时还应更换发布地址、应用标识和密钥名。
