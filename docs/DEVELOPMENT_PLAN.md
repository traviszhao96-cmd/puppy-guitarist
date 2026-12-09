# Adaptive Solo Engine · 开发与验证

## 运行

先在仓库根目录执行 `bash native/build-solo-capture.sh` 与 `bash native/build-track-probe.sh`，再用 `python3 native/solo-lab-server.py` 启动 [Solo Lab](http://127.0.0.1:8769/solo-lab.html)。

页面顶部的「正在播放 · 曲库直读」会自动跟随网易云：切歌后约 1–2 秒填出曲名、歌手、专辑、封面、进度和 BPM，并用该曲的官方 30 秒试听片段估算调性。**这条路径不采样音频，也不需要系统录音权限**，只需要辅助功能授权（首次点击「跟随播放器」时按系统提示打开开关）。

「开始试听」后在页面按键。需要采样实际音频时（曲库没命中、或想验证真实播放内容），在「跟着外部播放器」模式点击「直接采集网易云」，采样约 15 秒。Tone Studio 的「试听同一条乐句」可独立播放固定的 10 音对比句。测试页位于 [音色基准测试](http://127.0.0.1:8769/tests/solo-benchmark.html)。

## Phase 0 和 Phase 1

- 完成现有 Swift 桌宠及 Solo Lab 架构审查。网页保留现有素材与动画入口，内置 12 小节伴奏作为可重复的开发基线。
- 逐键独奏、12 个主音、20 条原创布鲁斯乐句、3 条摇滚和 3 条大调五声乐句已接入。键盘和「弹一下」共用事件通路，音符游标和调度时间可在网页查看。
- Tone Studio 使用预加载的真实吉他干声和六个独立 DSP 预设。NAM 原型留在验证页，使用一份有明确授权的清音 Capture 完成 WebAudio Worklet 推理与箱体路由验证。
- 本地文件／浏览器共享片段提供调性、速度估算。乐曲信息卡区分内置设定、文件标签、手填来源和未知值。

## 实测

在当前 Mac 的内置浏览器测试。四个 `node --test tests/solo-engine.test.cjs` 用例通过，覆盖十二调、逐键游标、短暂停顿、切换会话和快捷键过滤。浏览器实测普通按键、空格和 Enter 推进，`Ctrl+A` 保持游标。导入测试音频显示 D 大调和 112 BPM，另一段合成测试音频在分析 Worker 中返回 E 小调和 132 BPM。静音无识别结果。

| 测项 | 本次结果 |
| --- | --- |
| 12 个 DI WAV | 本地请求加解码 16 ms，解码 PCM 2.75 MiB |
| 六个预设使用同一条乐句 | 六组波形不同，RMS −16.9 至 −16.7 dBFS，首个超过指定电平的波形出现在 3.1–3.6 ms |
| 20 键/秒离线压力测试 | 240 音，JS 调度 P95 0.10 ms，峰值 −5.7 dBFS，13.5 秒音轨约 209 ms 离线渲染 |
| RiffSmith Clean NAM 工作线程 | 48 kHz，模型请求至就绪约 113 ms，3.5 秒音轨约 345 ms 离线渲染。Amp+Cab 旁路静音 IR 有声，独立 IR 的合成响应测到额外起音时间 |

延迟的测量终点分别为 JS 提交或离线波形。按键到物理扬声器延迟、实时掉帧、整进程内存和 CPU 占用、音画偏差尚未实测。20 ms 硬件回环目标需用有线输出和外部录制测量。离线渲染用时可以提供方案对比，实时 CPU 占用需要在同一硬件、采样率和缓冲设置下单独采样。实际响度会随乐句和用户参数变化。


## 键盘映射与音色收尾（本轮）

三行按键按行序映射，不按物理横坐标：Z 行是最低把位、A 行居中、Q 行靠上。每行基音落在音阶度数上而不是堆积半音，这是之前整行跑调的直接原因（`rowBases = [0,16,32]` 时第 1 行基音 16 mod 12 = 4，不在 blues 音阶内）。改为度数推进后，`rowSpan = 6`、行基 `[0,7,14]`，11 项断言全过：左低右高、行序 Z<A<Q、同键同音、24 个不同音高、tonic 11 时顶端 92、相邻不超小三度。

乐句模式改成"一键一句"：同一个键每次按下都从同一个锚点起同一句，不再共用游标。浏览器实测 `KeyZ 45/45 KeyA 48/48 KeyG 74/74 KeyQ 86/86 KeyP 87/87`，锚点稳定且随键盘递增。

伴奏默认改无声。背景一直动、一直响没有必要，所以 `silent` 只走节拍不出声，实测空按 3.2 秒 `peak 0 / rms 0`；切回 `builtIn` 时 `peak 0.1618 / rms 0.0209`，出声正常。

音色方面补齐三张一直没用上的音箱图（`vox-ac30`、`mesa-dual-rectifier-stack`、`hiwatt-dr103-stack`），并把九个预设按同一乐句实测校准。校准前响度差 24.8 dB，校准后差 0.8 dB，峰值最高的 classic 是 0.796，不触顶。频谱形状也做了对比，最接近的一对是 orange 与 mesa，差值 2.01 dB，说明九个预设不是同一个音色的九档音量。

## 实测（本轮）

| 测项 | 本次结果 |
| --- | --- |
| 键盘映射断言 | 11 项全过 |
| 演奏模式页面实测 | 43 < 58 < 61 < 72 < 82，同键重复 STABLE |
| 乐句模式页面实测 | 锚点 45/48/74/86/87，同键重复 STABLE |
| 无声伴奏 | peak 0 / rms 0（3.2 秒空按） |
| 内置伴奏对照 | peak 0.1618 / rms 0.0209 |
| 九预设响度 | 校准前 24.8 dB → 校准后 0.8 dB |


## 换琴换音色（本轮）

素材有两套，数量不对等，这一点先说清楚：

- **外观**：`assets/` 下 9 张 PNG。Strat 三款（2167×726）、Silver Sky 天空蓝（2164×727）、Tele 五款（1055×333）。桌面版另有 `recoloredBody()` 在运行时从天空蓝重调出绿/粉/白三色，所以桌面菜单是 12 款；网页版没有这一步，因此只列 9 款——列了会点出空白。
- **音色**：只有三套真实采样。`strat-neck`（琴颈，13 音高）、`strat-bridge`（琴桥，13 音高）、`freepats-direct`（琴桥干声，17 音高含力度层）。MD5 全库零交集，频段比对同音高相差 5–10 dB，确认是三份不同录音。**没有 Telecaster 的实录**。

绑定方式按家族：Strat → 琴颈，Silver Sky → 琴桥，Tele → 琴桥干声。这里踩过一个坑：原本 9 个预设都自带 `instrument` 字段，于是换琴永远无法改变音色——第一次实测三次换琴采样库纹丝不动。拾音本来就该由琴决定，预设只决定音箱，因此把 `instrument` 从预设里全部移除，并把描述里"琴颈/琴桥"的说法改成只描述音箱。预设若将来显式标注 `instrument` 仍会覆盖琴型。

`guitar.js` 补了 `setGuitar()` 与 `guitarFile()`。换琴必须等差分（`guitarRequest` 计数）并且先 `decode()` 再换，否则切换瞬间会画出一张空白琴。

同一预设、同一条乐句、三个家族实测频谱（band shape 距离）：Strat vs Silver Sky 6.55 dB，Strat vs Tele 8.94 dB，Silver Sky vs Tele 2.97 dB。前两组是能明显听出的差别，后一组接近——因为 Tele 用的是琴桥干声，本来就和琴桥实录相近。

顺带两处修正：

- 「正在播放」卡片把播放器未就绪误报成"本地服务没有响应"。网易云进程开着但界面关掉时会返回 `no-playbar`，这时服务是好的。加了 `serviceDown()` 探一次 `/api/solo-audio/status` 才决定文案。
- 控制区第一行六件控件挤在一起，把 BPM 挪到按钮行。

## 实测（换琴）

| 测项 | 本次结果 |
| --- | --- |
| 琴型列表 | 9 项，全部有图 |
| Strat → Silver Sky | 采样切到琴桥实录 |
| Strat → Tele | 采样切到琴桥干声 |
| 外观实际生效 | `guitarFile()` 逐次确认 |
| 频谱差异 | 6.55 / 8.94 / 2.97 dB |
| 九预设响度 | 默认琴型下 0.2 dB |
| 页面异常 | 0 |

## 下一阶段

1. Phase 2 已通过 Core Audio Process Tap 对网易云做单次进程直采。后续增加连续分析、播放状态和切歌校准。分别验证无权限、暂停、拖动、切歌和多段不同调性。曲名优先读可用的播放器元数据，另评估 ShazamKit。
2. Phase 3 评估 Rubato 或别的和弦模型。验证代码、权重许可与真实乐曲准确率，再把和弦作为乐句选择、落音的条件。
3. 音色线验证其他采样率、真实设备 CPU、NAM 负载和音画同步，再加入更多琴的采样库、力度层和 Round Robin。自定义模型导入需根据 Capture 类型配置模型输入、IR 旁路和可调参数。
4. 增加 MIDI 乐句导入与可选节拍模式。完整自动编曲、AI 乐句生成和外部 MIDI 输出目前属于后续扩展。

## 开源调研

| 能力 | 候选与当前处理 |
| --- | --- |
| 调性与 BPM | [Essentia.js](https://github.com/MTG/essentia.js) 有完整的 WASM 方案，项目标注 AGPL-3.0。本轮用 MIT 的 [Meyda](https://github.com/meyda/meyda) 提取频谱，再本地估算。 |
| macOS 指定进程音频 | [Apple Core Audio taps](https://developer.apple.com/documentation/CoreAudio/capturing-system-audio-with-core-audio-taps) 和 [AudioCap](https://github.com/insidegui/AudioCap) 是参考。AudioCap 的权限探测示例含私有 API，产品采用公开权限流程。 |
| 实时和弦 | [Rubato](https://github.com/helloparthshah/rubato) 提供浏览器实时原型。代码和模型权重的再分发许可需独立核对。 |
| 曲名 | [Chromaprint](https://github.com/acoustid/chromaprint) 配 AcoustID 更适合整曲或较长音源。[ShazamKit](https://developer.apple.com/shazamkit/) 可做录音片段匹配，需要 App ID 开通目录服务。 |
| 乐句和编曲 | [Impro-Visor](https://github.com/Impro-Visor/Impro-Visor) 可参考规则生成与伴奏。[Cadenza](https://github.com/Piskocis/Cadenza) 有和弦跟随和 MIDI 风格转换，采用 Windows/JUCE 与 GPL-3.0。[Basic Pitch](https://github.com/spotify/basic-pitch) 适合把独奏录音转成 MIDI 作为素材制作入口。 |
| 吉他音色 | [RiffSmith](https://github.com/hartmamt/riffsmith) 验证了采样和 NAM AudioWorklet 的组合。仓库中明示授权的 RiffSmith Clean 已在本机验证页成功运行。 |
