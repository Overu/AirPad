# 架构与数据流

## 设备连接

```mermaid
flowchart LR
  H[Host] --> R1[Room A]
  H --> R2[Room B]
  R1 <-->|WebRTC| A[Controller A]
  R1 <-->|WebRTC| B[Controller B]
  R2 <-->|WebRTC| C[Controller C]
  H -. 房间与协商 .-> S[信令服务]
  A -. 加入与协商 .-> S
  B -. 加入与协商 .-> S
  C -. 加入与协商 .-> S
```

1. Host（主机端）创建房间，生成配对码和带邀请凭证的二维码。手动输入配对码时由 Host 审批。
2. Controller（控制端）加入房间，每台设备独立协商传输。Host 按房间和连接确定发送者。设备短编号用于展示，业务路由使用完整 ID。
3. 默认 WebRTC 连接使用两条 DataChannel。无序的 `airpad-input` 通道传送最新状态和输入，可靠有序的 `airpad-commands` 通道传送指令和回执。双方通过 `airpadReliable`、`airpadDuplex`、`airpadRelay` 协商能力。信令服务继续管理成员、续租和重连。
4. 同一房间内各 Controller 之间的指令由 Host 转发。可分别开启成员发现和转发，Demo 通过授权回调限定可用指令。Host 可以看到转发内容。

## SDK 边界

公开导出集中在 [index.ts](../packages/sdk/src/index.ts)。应用通过包名导入，避免依赖内部文件。单设备 API 位于 [airpad.ts](../packages/sdk/src/airpad.ts)。

| 模块                                             | 责任                                                  |
| ------------------------------------------------ | ----------------------------------------------------- |
| [session](../packages/sdk/src/session)           | 管理 Host、Room、Controller、连接生命周期、心跳和配对 |
| [input](../packages/sdk/src/input)               | 体感计算、输入插件、采样调度、数值校验和输入快照      |
| [commands](../packages/sdk/src/commands)         | 可靠指令、请求回执、选择性广播与房间转发              |
| [signaling](../packages/sdk/src/signaling)       | 通过 HTTP 使用信令服务的客户端实现                    |
| [transport](../packages/sdk/src/transport)       | WebRTC 通道、协商和传输能力检测                       |
| [contracts.ts](../packages/sdk/src/contracts.ts) | 信令、传输、连接上下文及共享类型                      |

输入插件通过 Controller.addInput 注册。正常采样会刷新该设备的有效期，心跳不会重放控制值。超时或断开连接会清空非空输入快照。游戏应把缺失字段按中性值处理。传感器在用户点击时请求权限。

## 手柄与系统输出

```mermaid
flowchart LR
  UI["Controller 触控布局"] --> GP["GamepadInput"]
  GP --> C["SDK Controller"]
  C <-->|WebRTC| H["SDK Host"]
  H --> M["输入监视器"]
  H -->|逐台授权| V["virtual-gamepad"]
  V -->|本地 Tauri IPC| X["Windows 虚拟 Xbox 360 设备"]
```

手柄状态和按键位置由 `packages/gamepad` 统一定义。浏览器 Host 只预览，桌面 Host 将已授权的输入交给原生适配器。新布局可以复用同一状态，不需要修改信令服务。详见 [Xbox 虚拟手柄](gamepad.md)。

## 部署边界

- `packages/sdk/dist` 包含客户端脚本与声明，安装包无运行时 npm 依赖。
- `apps/playground/dist` 包含两端页面、样式、脚本和 SDK 副本。原有演示两端共享同一份公开 ESM 模块。`/host/` 和 `/gamepad/` 分别来自独立构建的 Host 与 Controller。浏览器联调页仅写入 `apps/playground/.preview`。
- `services/signaling/src/worker.mjs` 实现信令 HTTP 入口和 Room Durable Object。Wrangler 配置保留 ROOMS 绑定和 v1 迁移。默认 Worker 名称已改为 airpad-signaling，沿用既有部署时需先核对名称和对应命名空间。
- `scripts/lan.mjs` 提供同一份 Worker 逻辑的本地内存运行环境。它使用局域网地址和临时证书，进程退出后房间数据丢失。

构建时可设置 `AIRPAD_ENDPOINT` 与 `AIRPAD_STUN`。它们会进入浏览器脚本，只用于公开配置。替换实现及参数详见 [接入指南](guide.md)。
