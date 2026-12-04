# 查理王吉他手

基于 KuroCat 1.7.1 的 macOS 桌宠。移动鼠标换把位，按键弹琴，快弹会打出火花和连击特效。

## 安装

1. 下载 [macOS 离线安装包](dist/Cavalier-Guitarist-macOS-Offline.dmg)，打开后把「查理王吉他手」拖到「应用程序」。
2. 支持 macOS 11 或更新版本，包含 Apple 芯片和 Intel 架构。安装包自带素材。
3. 使用全局按键弹奏时，在「隐私与安全性 → 输入监控」为应用授权，然后重启应用。

安装包是临时签名的测试版，尚未经过 Apple 公证。其他 Mac 首次打开时可能遇到 Gatekeeper 拦截。应用使用独立标识 `com.cavalierguitar.offline`。

## 浏览器预览

在仓库目录运行 `python3 -m http.server 8769 --bind 127.0.0.1`，再打开 [本地预览](http://127.0.0.1:8769/)。快速交替按 A 和 S 可触发连击，12 连击出现 HIT，20 连击出现紫色冲击环。

## 源码与素材

- `assets/cavalier/` 存放查理王的分层素材。
- `assets/stratocaster-sunburst.png` 是离线版内置的日落色吉他。
- `assets/stratocaster-srv-relic.png` 是额外提供的 SRV 做旧透明素材。
- `native/` 存放基于上游版本的 macOS 修改。

重建桌面版时，从 [上游 KuroCat v1.7.1](https://github.com/chanke17/KuroCat/tree/v1.7.1) 的干净源码开始，依次应用 `native/kurocat-1.7.1.patch` 与 `native/offline-edition.patch`。将 `native/BeagleGuitar.swift` 复制到上游的 `Sources/`，把日落色 Strat 和 Marshall 音箱 PNG 放到 `Resources/BeagleGuitar/`，再把查理王的四张 PNG 放到 `Resources/BeagleGuitar/Cavalier/`。在上游源码目录运行 `KUROCAT_SIGN_IDENTITY=- bash build.sh` 可生成临时签名的 `KuroCat.app`。

原项目版权和 MIT 许可见 [LICENSE](LICENSE)。
