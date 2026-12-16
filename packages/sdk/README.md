# AirPad SDK

浏览器端多设备交互 SDK。Host（主机端）创建并管理房间，Controller（控制端）加入房间并发送输入。SDK 提供体感指针、方向盘、倾斜、触摸按钮和自定义输入。默认使用 WebRTC 数据通道，可替换信令和传输实现。

本包仅供获授权的项目成员在本地使用。请在仓库根目录运行 `npm run pack:sdk`，在接入项目中用 `npm install /path/to/airpad-sdk-0.9.0.tgz` 安装生成的文件。

```js
import { Host } from '@airpad/sdk'

const host = new Host()
const room = await host.createRoom()
room.drawQR(document.querySelector('canvas'))
room.on('input', ({ controllerId, state }) => console.log(controllerId, state))
```

示例假设页面与信令服务同源，并在 `/phone/` 提供 Controller 页面。独立部署可配置 `endpoint` 和 `controllerUrl`。SDK 包不含 Worker 或演示页面。

ESM 入口为 `dist/airpad.js`。直接加载 `dist/airpad.global.js` 可使用 `window.AirPadSDK`。单设备模式使用 `AirPad` 和 `AirPadOptions`。0.9.0 已更新 WebRTC 通道和协商字段，请同步升级 Host 和 Controller。

详细使用方法见源码仓库的 `docs/guide.md`。项目自有代码保留所有权利，第三方组件许可见 NOTICE.md 与 vendor/LICENSE。
