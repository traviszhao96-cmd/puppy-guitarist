# macOS 播放器元数据：实测结论与接入方式

> 实测环境：macOS 27.2.1 (26B131) / 网易云音乐 3.0.9 / 2026-12-08
> 探针源码：`tools/np-probe.m`（三路并发探测）、`tools/track-probe.m`（生产接口原型）

## 一句话结论

**辅助功能（Accessibility）是唯一在 macOS 27 上真正可用的路径。** MediaRemote 私有框架被系统硬封锁，`lastPlaying` 本地解析需要完全磁盘访问且版本不匹配。辅助功能只读 UI 文本，一次开关，且**播放器窗口最小化后仍可读取**。

## 三条路径的实测结果

| 路径 | 实测 | 结论 |
|---|---|---|
| MediaRemote 私有框架 | 框架可 dlopen；`GetNowPlayingInfo` → null；`GetNowPlayingApplicationPID` → 0；framework log 显示 `clientProperties ... Operation not permitted` for `com.netease.163music` | **不可用**。带 `com.apple.mediaremote.get-now-playing` 权限重签后进程被 SIGKILL（exit 137），该权限仅 Apple 白名单可用 |
| AppleScript | 网易云 `sdef` → error -192（无脚本字典） | **不可用**。网易云不是 scriptable app |
| 本地播放状态文件 | `~/Library/Containers/com.netease.163music/Data` → `Operation not permitted`（需完全磁盘访问） | **不采用**。FDA 授权成本过高，且方案引用的 3.1.8 路径与实测 3.0.9 不符 |
| **辅助功能 AX** | `AXIsProcessTrusted=1` 后完整读取；标题/歌手/进度/时长/播放状态全部可得 | **可用，选为生产路径** |

## 辅助功能路径的技术要点

网易云是 Web 渲染界面，DOM 通过 `AXWebArea` 暴露。播放条位于窗口底部的 **`AXLandmarkContentInfo`** 容器内。

关键节点结构（`AXDOMClassList` 可用于精确锚定）：

```
AXLandmarkContentInfo  (播放条容器, h=81)
├── AXStaticText  AXValue = <歌名>        ← 标题
├── AXStaticText  AXValue = "-"
├── AXLink        AXTitle  = <歌手>       ← 歌手
├── AXButton      AXTitle  = pause        ← 播放中（停止时为 play）
├── AXStaticText  AXValue = "03:23"       ← 已播放
├── AXGroup       AXTitle  = 播放进度调节
├── AXStaticText  AXValue = "05:35"       ← 总时长
└── AXButton      AXTitle  = pre / next / like / loop
```

要点：

1. **不要用 `AXEnhancedUserInterface`**：设为 true 会返回 `-25208`，反而破坏可读性，不建议使用。
2. **播放状态靠按钮标题判断**：`pause` 存在 = 正在播放；`play` 存在 = 已暂停。比读进度可靠。
3. **歌名会重复出现两次**（播放条内有两个 wrapper），取最长文本即可去重。
4. **遍历时元素必须 `CFRetain`**：从 `NSArray` 取出后立即 `release` 会导致 `EXC_BREAKPOINT` 崩溃，这是第一个版本的崩溃原因。

## 已验证的边界情况

| 场景 | 结果 |
|---|---|
| 正常播放 | 完整读取，JSON 正常 |
| 自然切歌 | 下一次轮询即捕获新曲目（2s 内） |
| 窗口最小化 | **仍可读取**（关键：桌宠场景用户不会开着播放器） |
| 播放器退出 | 返回 `{"state":"player-not-running"}` |
| 播放器重启 | 启动约 8s 后界面就绪；未就绪前返回 `no-playbar`，需容错重试 |
| 暂停 | `state` 正确变为 `paused`，曲目信息保留 |

## 授权流程（用户侧仅 2 步）

1. 应用内点一个按钮 → 系统原生对话框「XXX 想控制此 Mac 并访问你的数据」
2. 点「打开系统设置」→ 在「设备控制和数据访问」列表里打开对应开关

**重要**（实测踩坑）：

- macOS 27 的辅助功能面板标题已改为「设备控制和数据访问」，左栏入口叫「无障碍」。
- **应用必须装在稳定路径**（如 `~/Applications` 或 `/Applications`）。放在 `/tmp` 下的应用**不会出现在授权列表里**，请求会被静默忽略。
- 一旦用户点过「拒绝」，同一 bundle id 会被固定在拒绝状态，再点按钮无效。需要 `tccutil reset Accessibility <bundle-id>`（普通终端可执行，但 WorkBuddy 沙箱内被拦截）或更换 bundle id 重新请求。
- 授权后**无需重启应用**，`AXIsProcessTrusted()` 自检到即可继续。

## 曲库搜索补全（2026-12-08 实测）

辅助功能只给出「歌名 + 歌手 + 时长」。速度与调性走曲库，不采样。实测两条接口已经接入 Solo Lab：

| 端点 | 作用 | 耗时 |
|---|---|---|
| `GET /api/track/now` | 一次 AX 快照，返回曲名/歌手/进度/时长/播放态 | 0.10 s |
| `GET /api/track/resolve?title=..&artist=..&duration=..` | 曲库匹配 + BPM + 封面 + 试听链接 | 0.5–2.0 s |

**切歌到出结果约 1.3–1.9 秒**，不再有 15 秒采样等待。

### 商店地域

`country=cn` 对中文歌返回 **0 条**（实测「晴天 周杰伦」）。可用顺序：`tw` → `hk` → `jp` → `us`。台湾/香港商店对周杰伦、五月天、告五人都能命中，且歌手名是繁体，需靠归一化而非字面相等来比。

### 匹配评分

```
score = 标题相似 0.52 + 歌手相似 0.28 + 时长吻合 0.20
```

- 时长吻合：误差 ≤ max(3s, 2%) 记 1.0；≤ max(8s, 6%) 记 0.45；更差记 0，并把总分乘 0.55。
- 这一条是必要的。否则「After Midnight」会命中 2:23 的短版，「Get Lucky」会命中 8-Bit 翻奏。
- 置信度：`high` ≥ 0.80 且时长吻合；`medium` ≥ 0.65；其余 `low`，不写缓存。

### 调性（key）

曲库**不给调性**。改用官方 30 秒试听片段本地估算：

- iTunes 的 `previewUrl` 与 Deezer 的 `preview` 都返回 `Access-Control-Allow-Origin: *`，**浏览器可直接 fetch 并解码**，不需要 ffmpeg、不需要采集权限。
- 用与 `solo-analysis-worker.js` 相同的 Krumhansl 轮廓打分。已核对调性的 6 首命中 5 首：

| 曲目 | 试听判定 | 已知调性 |
|---|---|---|
| 晴天 | G major (0.961 / margin 0.208) | G major ✅ |
| 稻香 | E major (0.950 / 0.257) | E major ✅ |
| Tears in Heaven | A major (0.899 / 0.233) | A major ✅ |
| Let It Be | C major (0.937 / 0.187) | C major ✅ |
| 倔强 | A major (0.896 / 0.196) | A major ✅ |
| Get Lucky | F♯ minor (0.805 / 0.117) | 常标 B minor，五度关系争议 |

- **margin < 0.025 一律判「待定」**，不输出猜测。实测 `Hell At Home` 的 margin 只有 0.012，属于两个调性打平，页面显示「待定」而不是给一个错答案。
- 30 秒片段只覆盖部分段落，遇到转调多的曲子仍会偏。界面标「估算」，不标「确认」。
- 离线校验脚本：`node tests/preview-key-check.cjs '<json>'`。

### 仍未解决

- 中文歌的 BPM 大多缺失：Deezer 对华语曲库覆盖薄，返回 `bpm: 0` 或 `null`。此时只显示调性，速度留给用户手填或跟拍。
- Deezer 文本搜索会串味（「晴天」搜到「Sunny Day」），所以它只用来补 BPM，不参与标题定案。

## 接入建议

### 接口设计

```swift
struct TrackMetadata {
    let title: String
    let artist: String
    let duration: TimeInterval?
    let elapsed: TimeInterval?
    let playbackState: PlaybackState   // playing / paused / stopped
    let source: MetadataSource          // accessibility / applescript / shazamkit / manual
    let confidence: Double              // 1.0 = 权威元数据，0.6 = UI 抓取
}
```

`source` 与 `confidence` 必须暴露给上层。理由：**「读不到」和「读错」的修复成本差一个量级**，混在一起统计准确率会导致不知道该修哪一层。

### 轮询策略

- 基础间隔 2s。网易云窗口最小化时 AX 调用成本低，可接受。
- 切歌检测：`title|artist|state` 三元组做签名比对，变化才触发下游。
- 播放器重启后有约 8s 的 `no-playbar` 窗口期，需要退避重试而非报错。

### 元数据入库前的清洗

方案原文第 9 条「歌曲变化后自动触发调性缓存查询」有污染风险。实测网易云的播放条可能短暂显示：

- 电台/每日推荐标题（非真实曲名）
- 广告位文案
- 直播房间名

建议加一层 normalize + 黑名单（`AXDOMClassList` 含 `should-hide-under-vinyl-mode` 这类特征可用于识别特殊播放模式），通过校验后才写入缓存。

## 对其他播放器的扩展

| 播放器 | 方式 | 状态 |
|---|---|---|
| 网易云音乐 | Accessibility | ✅ 已验证 |
| Apple Music | AppleScript (`current track`) | 待验证，需自动化权限 |
| Spotify | AppleScript (`current track`) | 待验证，需自动化权限 |
| 浏览器音乐 | Media Session / 扩展 | 未评估 |

统一在 `TrackMetadataProvider` 协议后，按 bundle id 分派。AppleScript 路径需「自动化」权限，授权弹窗与应用列表均与辅助功能不同，不要共用一套引导文案。

## ShazamKit 兜底定位

**不建议作为主路径**，但可作为 Audio Capture 已有能力的延伸：

- 已有 `native/SoloAudioCapture.swift` 可拿到网易云的 PCM 流（CoreAudio process tap）
- 接入 ShazamKit 需联网 + Apple Developer 配置
- 适用场景：辅助功能被用户拒绝、或遇到 AX 完全读不到的特殊播放模式

优先级排在辅助功能之后，不要反过来。