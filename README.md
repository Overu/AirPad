# <img src="apps/playground/src/brand/airpad.svg" alt="AirPad" width="220" />

让手机浏览器成为大屏的无线控制器。一个 Host 可管理多个独立房间，每个房间可连接多台手机。内置体感指针、方向盘、倾斜与触摸按钮，也可接入自己的输入、信令和传输实现。

[SDK 接入指南](docs/guide.md) · [架构与数据流](docs/architecture.md) · [开发与测试](CONTRIBUTING.md) · [变更记录](CHANGELOG.md)

## 在 iPhone 上体验

使用 Node.js 22.19 以上版本、npm 10 以上版本和 OpenSSL 3。在仓库根目录运行以下命令。

```sh
npm ci
npm run lan
```

电脑和 iPhone 接入同一可信局域网。打开终端输出的大屏地址，选择场景，然后用相机扫描二维码。也可以用 Safari 打开终端中的手机地址，输入六位配对码，在大屏确认。

| 场景     | 大屏路径       | 手机操作                                       |
| -------- | -------------- | ---------------------------------------------- |
| 体感指针 | `/`            | 手机顶部对准屏幕中心，轻点红色按钮校准         |
| 多人赛车 | `/?scene=race` | 横握手机，屏幕朝自己。校准后按住油门并转动手机 |
| 重力滚球 | `/?scene=tilt` | 手机平放校准，向目标倾斜，绕开障碍             |

第一台设备连接后会自动进入场景，点击「房间管理」可继续邀请其他设备。两个游戏都支持触摸操控。手机端使用临时自签名 HTTPS 证书，Safari 可能限制传感器访问。正式环境应使用受信任的 HTTPS。退出预览按 Control+C。

默认大屏和手机端口分别为 4177 和 8444。已有实例运行时，可用 `AIRPAD_HOST_PORT=4178 AIRPAD_PHONE_PORT=8445 npm run lan`。多网卡机器可指定 `npm run lan -- en0`。macOS 也可双击「启动局域网.command」。

## 代码布局

本仓库采用 npm workspaces，依赖版本统一记录在根目录的 package-lock.json 中。

| 目录                                     | 职责                                                           |
| ---------------------------------------- | -------------------------------------------------------------- |
| [packages/sdk](packages/sdk)             | `@airpad/sdk` 浏览器 SDK，输出 ESM、全局脚本和 TypeScript 声明 |
| [apps/playground](apps/playground)       | 大屏、手机控制器和游戏，只依赖 SDK 公开接口                    |
| [services/signaling](services/signaling) | Cloudflare Worker、Durable Objects 与内存信令实现              |
| [scripts](scripts)                       | 构建、局域网预览、STUN 和独立安装验证                          |
| [tests](tests)                           | 跨模块集成测试、浏览器联调和安装包消费测试                     |

## 常用命令

| 命令                  | 用途                                                   |
| --------------------- | ------------------------------------------------------ |
| `npm run build`       | 构建 SDK 和演示页面                                    |
| `npm run dev`         | 本地运行 Worker 与正式页面                             |
| `npm run dev:browser` | 运行独立浏览器测试预览，路径见开发指南                 |
| `npm test`            | 构建后运行全部 Node 测试                               |
| `npm run verify`      | 格式、静态检查、类型、测试、Worker 预检及 SDK 安装验证 |
| `npm run pack:sdk`    | 构建并验证 `artifacts/airpad-sdk-0.9.0.tgz`            |

## 升级到 AirPad 0.9.0

本次升级移除了旧名称和兼容别名。大屏和手机需同时更新，刷新已打开的页面后重新配对。

- 安装 `@airpad/sdk`，单设备模式使用 `AirPad` 和 `AirPadOptions`，多人模式继续使用 `Host` 和 `Controller`。
- 直接加载 `airpad.global.js` 时使用 `window.AirPadSDK`。构建配置改用 `AIRPAD_ENDPOINT` 和 `AIRPAD_STUN`。
- 默认 WebRTC 通道与协商字段已更名。自建信令需透传[协商字段](docs/architecture.md)，自定义传输两端需使用相同的协议。

## 权利与第三方代码

项目自有代码保留所有权利，当前未授予开源许可。所有工作区均标记为 private。详见 [LICENSE](LICENSE)、[第三方声明](packages/sdk/NOTICE.md) 和 [二维码组件许可](packages/sdk/vendor/LICENSE)。
