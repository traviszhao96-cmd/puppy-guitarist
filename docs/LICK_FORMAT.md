# 乐句格式

当前乐句在 `solo-phrases.js`。乐句由几项描述和一组相对音符组成。所有音程以半音表示，播放音高是 `60 + tonic + offset`，其中 `tonic` 为 0–11。

```json
{
  "id": "blues-02",
  "version": 1,
  "name": "蓝音滑步",
  "style": "blues",
  "energy": 0.62,
  "anchor": "key-tonic",
  "scaleFamily": "minor-blues",
  "notes": [
    {"offset": 0, "velocity": 0.83, "articulation": "pick"},
    {"offset": 3, "velocity": 0.66, "articulation": "pick"},
    {"offset": 5, "velocity": 0.74, "articulation": "pick"},
    {"offset": 6, "velocity": 0.66, "articulation": "slide"},
    {"offset": 7, "velocity": 0.74, "articulation": "pick"},
    {"offset": 5, "velocity": 0.66, "articulation": "pick"},
    {"offset": 3, "velocity": 0.74, "articulation": "pick"},
    {"offset": 0, "velocity": 0.83, "articulation": "pick"}
  ]
}
```

`id` 在库内唯一。`style` 目前可用 `blues`、`rock` 和 `major`。`energy` 在 0–1 之间，用于匹配打字速度。`notes` 按逐键播放顺序排列，`velocity` 取 0–1。技法支持 `pick`、`bend`、`slide`、`vibrato` 和 `hammer-on`，由音频层提供当前演示曲线。将来可以增加和弦兼容性、弦位、推弦幅度、节拍和来源字段。导入 MIDI 后应先标定主音和八度，保留节奏作为可选数据。


## 两个模式如何消费同一个乐句库

`notes` 的 `offset` 是音阶度数，不是半音。两个模式都靠 `solo-engine.js` 里的音阶梯级（`licensedLadder`）把这串度数落成绝对音高，所以同一份乐句在两种模式下都不会离调。

- **演奏模式**：`PuppyKeys.performanceEvent()` 用按键位置直接取音高，一个键一个音，按下即发，重复按同音。乐句库不参与，游标也不存在。
- **乐句模式**：`PuppyKeys.lickAnchor()` 用按键位置给出锚点音高，`SoloEngine.lickPhrase()` 用锚点在该调性梯级上的位置取乐句，随后按 `notes` 逐音弹出（首音立即响，其余按 105–150 ms 的间隔跟进）。同一个键每次落到同一个锚点，所以同一个键每次起同一句。

锚点显示在 `performance-anchor` 而不是 `performance-last`：一段乐句会连发多个音，"最后弹的音"会随爆发漂移，锚点才是这个键对玩家的承诺。
