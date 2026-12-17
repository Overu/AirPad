# Xbox 虚拟手柄

用手机操作 Xbox 布局的手柄。浏览器 Host 可预览每个按键、摇杆和扳机。Windows 桌面 Host 可为每台获准的 Controller 创建一个虚拟 Xbox 360 手柄，支持 XInput 的游戏通常无需修改。一个房间最多加入四台设备。真实手柄也可能占用系统的 XInput 槽位。

## 在局域网试用

在同一可信局域网使用电脑和手机。电脑需要 Node.js 22.19 或以上版本和可从命令行调用的 OpenSSL 3。

- 使用源码时，先在仓库根目录执行 `npm ci`，再执行 `npm run lan`。
- 使用包含前端构建产物的 Windows 测试包时，解压后在包目录运行 `node scripts/lan.mjs`。保持终端开启，结束时按 Ctrl+C。

**浏览器预览**。在电脑上打开终端中的「Xbox 输入预览」地址，路径为 `/host/`。用手机扫描二维码，或打开终端中的「Xbox Controller」地址（`/gamepad/`），手动输入配对码并在 Host 确认。手机页面使用临时自签名 HTTPS 证书，仅适用于可信开发网络。正式环境部署受信任的 HTTPS 站点。

**Windows 游戏输出**。需要 WebView2 Runtime 和可用的 [ViGEmBus](https://github.com/nefarius/ViGEmBus) 驱动。该驱动已停止维护，首版用于兼容性验证。AirPad 不安装驱动，不包含驱动安装包。没有驱动时仍可使用浏览器预览。

1. 运行 `airpad-host.exe`。若目录中带有 `WebView2Loader.dll`，请保留在同一目录。
2. 填入终端显示的「Xbox 桌面 Host 信令」地址，默认是 `http://127.0.0.1:4177`。点击「创建房间」。如 WebView 提示访问本地网络，请按实际需要授权。此地址仅供同一电脑的桌面 Host 访问。
3. 手机扫码连接，核对两端显示的设备短编号。先观察输入，再点击对应的「启用 Xbox 输出」。其他设备继续处于预览模式。
4. 在 Windows 的 `joy.cpl` 检查虚拟设备，再启动游戏。检查 A、B、X、Y、双摇杆、方向键和扳机。游戏使用自己的按键绑定。个别游戏可能限制虚拟设备，无法保证所有游戏都兼容。
5. 用「停止全部输出」立即撤销所有设备的输出授权。离开房间或检测到断线后需重新启用。不要在未确认设备来源时开启输出。

手机上可同时触摸多个控件。按住 LT 或 RT 得到满量程，向下滑动减小力度。LS 和 RS 使用独立按钮。设置中可调整摇杆死区或断开连接。首版不提供震动回传、耳机或 Xbox 导航键。

## 从源码构建桌面 Host

Windows x64 需要 [Tauri 2 Windows 开发环境](https://v2.tauri.app/start/prerequisites/)，包括 Rust stable、MSVC C++ 构建工具、Windows SDK 和 WebView2。使用本仓库锁文件构建。

```sh
npm ci
npm run build:desktop
```

程序位于 `apps/host/src-tauri/target/release/airpad-host.exe`。普通 `npm run build` 只构建 Web 资源和 TypeScript 包，不要求 Rust。

## 独立 HTTPS 部署

将 `apps/playground/dist` 作为现有信令 Worker 的静态资源，确保 `/gamepad/` 和 `/rooms/group` 可访问。显式把 Windows 桌面应用的来源 `http://tauri.localhost` 加入该服务的 `CORS_ORIGINS`，保留已有的允许来源。不要开放任意来源。桌面 Host 输入部署站点的 HTTPS 根地址，不需要运行局域网脚本。构建时可用 `AIRPAD_ENDPOINT` 预填地址，两端可用 `AIRPAD_STUN` 指定 STUN 服务。WebRTC 无法连通时不会转用 HTTP 传输手柄输入。

## 增加其他 Controller

- `apps/controller` 负责连接、触控布局、设置和输入释放。新增布局应将自己的键帽映射到通用位置，例如 PS 的 × 和 Xbox 的 A 都调用 `setButton('south', true)`。接入同样的手柄状态即可复用现有 Host。
- `@airpad/gamepad` 提供 `GamepadInput`、`buttons`、`GamepadState` 和 `readGamepad`。Controller 使用 `addInput('gamepad', input)` 注册。方向约定与 [W3C 标准手柄布局](https://www.w3.org/TR/gamepad/#remapping) 一致。数字按键位号对应标准按钮索引，6 和 7 留给独立模拟扳机。四个摇杆轴范围为 -1 到 1，右和下为正。扳机范围为 0 到 1。
- `apps/host` 以房间 ID 和完整设备 ID 区分输入。短编号仅供核对。Host 明确授权后才把该设备的报告交给 `@airpad/virtual-gamepad`，后者将位置位映射为 [XInput 位掩码](https://learn.microsoft.com/windows/win32/api/xinput/ns-xinput-xinput_gamepad)，串行提交。Rust 适配器转换 Y 轴、摇杆和扳机量程。
- 新的系统输出后端放入 `packages/virtual-gamepad`。无关手柄的输入类型可以独立实现 SDK 的 `InputProvider`，并配套新的 Host 输出适配。SDK、房间与信令协议不依赖 Xbox。

输入按 60 Hz 采样。按钮和扳机在两次采样间的短按会保留一次。传输仍使用无序零重传通道，不能保证每次短按都送达。Host 在 200 ms 内未收到新输入时归零。原生线程空闲 500 ms 会释放虚拟设备，前端调用等待上限为 3 秒。如果底层驱动本身挂起，进程无法保证按期释放，请停止使用并退出 Host。游戏全屏和 Host 最小化后的后台调度需在目标 Windows 环境验证。

## 验证

运行 `npm run verify`，然后分别运行以下两项原生测试。

```sh
cargo test --locked --manifest-path packages/virtual-gamepad/windows/Cargo.toml
cargo test --locked --manifest-path apps/host/src-tauri/Cargo.toml
```

Windows 真机验收还需检查多手柄槽位、握持中断网、切后台、移除设备、全局停止、重新连接和退出 Host。确认中断后摇杆归中、按键释放，已撤销授权的设备不能自动恢复输出。
