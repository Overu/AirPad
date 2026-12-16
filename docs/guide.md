# AirPad SDK 0.9.0

Host（主机端）可管理多个 Room（房间）。每个房间可接入多个 Controller（控制端），每个 Controller 实例同一时刻只能加入一个房间。一个网页可以同时创建多个实例。所有实时数据使用独立的传输通道，每个设备独立校准、切换模式、计时与重连。

Host 示例位于 `apps/playground/src/host`，Controller 示例位于 `apps/playground/src/controller`。两端只导入 `@airpad/sdk` 的公开 API。SDK 默认使用 Cloudflare Workers + Durable Objects 完成房间管理与信令交换，坐标走 WebRTC DataChannel。它也提供独立的信令和传输扩展接口。

## 局域网体验

使用 Node.js 22.19+ 和 OpenSSL 3，在项目根目录依次运行 `npm ci` 和 `npm run lan`。可用 `npm run lan -- en0` 指定网卡名，默认 en0。

1. 电脑和手机连接同一 Wi-Fi，在电脑上打开终端显示的 Host 地址（默认端口 4177）。默认进入体感指针，地址后可加 `?scene=race` 或 `?scene=tilt`。左侧场景按钮会切换到已有房间，缺少时自动创建。右上角可再建同场景房间。
2. 用 iPhone 相机扫码，在 Safari 打开。也可以打开终端显示的 Controller 地址（HTTPS，默认端口 8444），输入六位配对码。此时 Host 会显示申请设备的短编号，请核对后确认。
3. 第一台手机连上后，Host 自动进入场景，手机显示对应的操控界面。切换到另一个房间时需要重新扫码。
   - **多人赛车**　横握手机，屏幕朝自己，点「校准方向」并授权。右手按油门，左手刹车。沿箭头顺时针行驶，接近第一个弯道时向右转动手机约 15°，出弯后回中。
   - **重力滚球**　手机平放，屏幕朝上校准，倾斜控制小球，避开圆形障碍到达终点。
   - **触摸操控**　两个游戏均可切换为拖动圆盘操作。在 Host 上点击「重新开始」可重置当前房间的游戏。
   - **体感指针**　手机顶部朝向屏幕中心，充电口朝向自己。点击红色按钮，允许运动与方向访问，稳定约半秒。再次点击可以重新居中。
4. 在体感指针场景校准后轻点「点击屏幕」。画布在点击时的指针位置显示同色波纹，左下角列出最近四次操作和设备编号。手机收到 Host 的回执后显示对应的点击序号。
5. 在画布点「房间管理」，让其他手机扫描同一二维码，再点「进入互动画布」。同一房间使用不同颜色标识各设备，Controller 和 Host 显示相同的短编号。按 M 可切换延迟监控。
6. 在设备监控或房间管理中点某台设备的「闪屏」，只有该手机显示对应颜色和短编号。在房间管理或指针画布点击「房间倒计时」，本房间的手机收到指令后各自显示 3、2、1。网络延迟会造成少量开始时间差。
7. 点击「全员就绪」，手机可选「已准备」或「暂未准备」。Host 逐台显示准备状态，15 秒内未答复的设备会标记超时。以上三项操作在连接后即可使用，无需先校准。
8. 两台手机加入同一房间后，无需校准即可点手机顶部「其他设备」。选择另一台设备打招呼、闪屏或发邀请。对方可在 15 秒内接受或拒绝。点「向其他设备打招呼」可通知同房间的其他在线设备。
9. 切换房间不会断开其他房间。暂停加入后，已连接设备继续工作。可单独移除设备或关闭房间。终端按 Control+C 结束局域网服务。

本地预览使用 Node 托管页面并运行相同的 Worker 处理逻辑，房间保存在内存中。局域网 STUN 仅查询地址，坐标仍通过 WebRTC 传送。仅在可信局域网使用。Host 页面使用 HTTP，Controller 页面使用两天有效的临时自签名证书，Safari 可能提示不受信任或限制传感器。部署时两端应使用受信任的 HTTPS。

## 集成 Host

先在仓库根目录运行 `npm run pack:sdk`，再安装本地包 `npm install ./artifacts/airpad-sdk-0.9.0.tgz`。也可直接引用 `packages/sdk/dist/airpad.js`，或使用普通 script 标签加载 `packages/sdk/dist/airpad.global.js`，从 `window.AirPadSDK` 读取同名导出。

0.9.0 更改了默认 WebRTC 通道名与协商字段。Host 和 Controller 需同步升级，刷新页面后重新配对。

默认使用同源的 `/rooms/group` 和 `/phone/`。跨域时传入 `endpoint`，例如已部署的信令服务根地址。使用自建的 Controller 页面时另传 `controllerUrl`。此包未绑定公共云域名，单独托管静态文件不能完成配对。

```js
import { Host } from '@airpad/sdk'

const host = new Host()
const room = await host.createRoom({ maxControllers: 8 })
room.drawQR(document.querySelector('canvas'))
document.querySelector('#code').textContent = room.code

const points = new Map()
room.on('move', ({ controllerId, x, y }) => {
  if (!points.has(controllerId)) {
    const dot = document.createElement('div')
    dot.style.cssText =
      'position:fixed;width:16px;height:16px;border-radius:50%;background:red;translate:-50% -50%;pointer-events:none'
    document.body.append(dot)
    points.set(controllerId, dot)
  }
  const dot = points.get(controllerId)
  dot.hidden = false
  dot.style.left = x * 100 + '%'
  dot.style.top = y * 100 + '%'
})
room.on('controllerChanged', (c) => {
  if (points.has(c.id)) points.get(c.id).hidden = !c.state?.active
})
room.on('controllerLeft', (c) => {
  points.get(c.id)?.remove()
  points.delete(c.id)
})
room.on('error', console.error)
```

业务应用决定指针颜色、渲染与玩家身份。坐标归一化到 0～1，左上角为原点。使用多个房间时应按 roomId 和 controllerId 归属事件。短编号是 ID 的前四位，仅用于界面辨认。授权和事件归属由完整凭证与连接确定。

| 对象             | 常用 API                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Host             | createRoom、getRooms、getRoom(id)、broadcastCommand、broadcastRequest、close。监听 roomCreated、roomClosed、command、input、inputState                                                                                                                                                                                                                                                                             |
| Room             | id、code、url、drawQR、maxControllers、locked、closed、getControllers、getController(id)、setLocked、removeController、broadcast、broadcastCommand、broadcastRequest、handle、close                                                                                                                                                                                                                                |
| Room 事件        | controllerJoined、controllerChanged、controllerLeft 返回 RemoteController。move 返回包含 roomId 和 controllerId 的坐标帧，message 返回带来源的业务数据。另有 command、input、inputState、locked、closed、error                                                                                                                                                                                                     |
| RemoteController | id、status、connected、state、route、rtt、p95、history、send、reliable、canReceiveCommands、command、request、inputs、inputState。可独立监听 move、status、message、command、input、inputState                                                                                                                                                                                                                     |
| Controller       | joinRoom、calibrate、setMode、setProfile、pause、send、command、request、handle、addInput、removeInput、setInputRate、getPeers、commandTo、requestTo、broadcastCommand、setInputState、leave。可读取 pointer、reliable、canReceiveCommands、id、roomId、connected、state、route、rtt，监听 joining、connected、reconnecting、disconnected、status、message、command、peerJoined、peerChanged、peerLeft、inputError |

所有 on 返回取消订阅函数。房间管理操作返回 Promise。房间关闭后无法重新打开，Host 仍可另建房间。host.close() 关闭所有房间并结束该 Host。单个房间可传入 `aspect: () => width / height` 指定画布宽高比，默认取浏览器窗口比例。

## 集成 Controller

```js
import { Controller } from '@airpad/sdk'

const controller = new Controller()
const button = document.querySelector('button')
button.disabled = true
controller.on('connected', () => {
  button.disabled = false
})
controller.on('reconnecting', () => {
  button.disabled = true
})
controller.on('disconnected', () => {
  button.disabled = true
})
controller.on('status', ({ title, hint }) => console.log(title, hint))
button.onclick = () => controller.calibrate()

const params = new URLSearchParams(location.hash.slice(1))
const code = params.get('code')
const invite = params.get('invite') || undefined
history.replaceState(null, '', location.pathname)
await controller.joinRoom(code, invite)
```

手输时调用 `controller.joinRoom('012345')`，保留前导零。权限申请由用户点击触发。不要在自动连接过程中调用 calibrate。离开时调用 `await controller.leave()`，释放传感器、唤醒锁、监听器和传输。页面刷新后需重新加入，ID 会改变。

- A 跟踪姿态。B 叠加短时线性加速度积分，存在漂移，不能恢复真实空间位置。两者沿用距离 2 米、宽 1.2 米的虚拟平面。切换模式后重新校准。
- fast 为极速，balanced 为均衡，predict 为预测。后两者使用自适应滤波，外推上限分别为 6 和 18 毫秒。切换手感无需重新校准。
- 每个通道每 450 毫秒测量一次应用层 RTT，最近 40 个样本至少有 5 个才显示 P95。RTT 包含浏览器调度，无法直接代表动作到像素的总延迟。FPS 反映画布的绘制节奏。
- `room.broadcast(data)` 返回成功提交的设备数量，`remote.send(data)` 和 `controller.send(data)` 返回是否提交成功。这些接口沿用无序、零重传通道，消息 JSON 封装后最多 4096 字节。需要执行结果时使用下文的 request。

## 操控插件与连续输入

实时输入使用低延迟通道，信令服务不处理游戏数据。可以把传感器和触摸组合成一份快照。未注册输入插件时不会额外启动采样循环。

### 方向盘和踏板

Controller 页面需要界面元素 #throttle、#brake 和 #calibrate，踏板建议设置 CSS `touch-action: none`。从点击事件内直接调用校准，在 iPhone 上按提示授权。

```js
import { Controller, SteeringInput, ButtonInput } from '@airpad/sdk'

const controller = new Controller({ inputHz: 60 })
const wheel = new SteeringInput({
  maxAngle: 35,
  deadZone: 2,
  sensitivity: 1,
  smoothing: 0.15,
  invert: false,
  autoCenter: false
})
controller.addInput('steering', wheel)
controller.addInput('throttle', new ButtonInput({ element: '#throttle' }))
controller.addInput('brake', new ButtonInput({ element: '#brake' }))
controller.on('inputError', (error) => console.warn(error))
document.querySelector('#calibrate').onclick = async () => {
  if (!controller.connected) return
  try {
    if (!(await wheel.calibrate())) console.warn('请检查握姿和传感器权限')
  } catch (error) {
    console.warn(error)
  }
}
await controller.joinRoom(code, invite)
```

Host 按 `controllerId` 更新每辆车。建议保留最新输入并在自己的游戏循环中推进物理。示例在超时或释放时让方向归中并松开踏板。

```js
import { Host } from '@airpad/sdk'

const host = new Host()
const room = await host.createRoom({ inputTimeoutMs: 300 })
const cars = new Map()
room.on('input', ({ controllerId, state, reason }) => {
  const steering = typeof state.steering === 'number' ? state.steering : 0
  cars.set(controllerId, {
    steering: Math.min(1, Math.max(-1, steering)),
    throttle: state.throttle === 1 ? 1 : 0,
    brake: state.brake === 1 ? 1 : 0
  })
  if (reason === 'timeout') console.log('输入已过期', controllerId)
})
room.on('controllerLeft', (device) => cars.delete(device.id))
```

### 内置输入

| 插件          | read() 输出             | 用法                                                                                                                                 |
| ------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| SteeringInput | -1 到 1                 | 屏幕朝自己，横握并校准，顺时针为正。angle 是相对角度，calibrated 表示当前有有效校准和数据。平放手机时绕垂直轴旋转无法用重力测量。    |
| TiltInput     | { x, y }                | 屏幕朝上平放校准，向右为正 x，向自己为正 y。每轴范围 -1 到 1。用 addInput('tilt', tilt) 后从 state.tilt 读取。                       |
| ButtonInput   | 0 或 1                  | 传入 element 选择器或 HTMLElement，多指按压时最后一指松开才归零。取消触摸、失焦或页面隐藏时释放。                                    |
| PointerInput  | { active, x, y, frame } | 通过 mode、profile、aspect、status 配置，校准后返回归一化指针。保留原有 controller.calibrate()、room.on('move') 路径，二者按需选择。 |

SteeringInput 与 TiltInput 默认满幅 35°、死区 2°、灵敏度 1、平滑系数 0.15。Demo 的滚球满幅为 25°。maxAngle 范围为 (0, 180]，deadZone 从 0 到小于满幅，sensitivity 非负，smoothing 从 0 到小于 1，越大越平滑。invert 可反向。SteeringInput 的 autoCenter 默认为 false，启用时只在中位附近缓慢修正零点。体感插件在新鲜样本不足时输出中性值，重连或从后台回来请重新校准。

两种重力输入都可以在构造时注入 `source: GravitySource`，提供 start(listener)、stop() 以及可选的异步 requestPermission()。listener 接收以设备坐标表示、单位为 m/s² 的 {x,y,z}。内置源通过 DeviceMotion 读取包含重力的加速度。大幅平移会影响读数。

### 自定义与生命周期

```js
let axis = 0
const detach = controller.addInput('custom', {
  start() {
    /* 连接就绪后绑定输入 */
  },
  read() {
    return axis
  },
  reset() {
    axis = 0
  },
  stop() {
    /* 解绑输入 */
  },
  destroy() {
    /* 释放实例 */
  }
})
controller.setInputRate(30)
// 不再需要时调用 detach()，或 controller.removeInput('custom')
```

- 可在入房前或连接后注册。每个 InputProvider 实例只能注册一次。start 可以异步完成，read 必须同步。可选的 calibrate 由应用触发。离开和断线会 reset、stop，重新连接后自动 start。移除会销毁插件，再次添加请创建新实例。插件启动失败时会清理资源并触发 inputError。
- 最多 16 个插件。每个返回有限数字、布尔值或含 1～16 个标量字段的普通对象，合计最多 32 个标量。名称为 1～32 个字符，以英文字母开头，后续允许字母、数字、下划线和连字符，排除 Object 原型保留名称。整帧包含协议字段最多 4096 字节。读取异常或格式错误时提交空输入并报告 inputError。
- `inputHz` 为 1～60 的整数，默认 60。实际发送频率还受浏览器调度影响。Host 或单个 Room 可设置 `inputTimeoutMs` 为 50～60000 的整数，默认 300。低频采样时请把超时设为采样间隔的数倍。带有新输入的帧才会延续有效期，普通心跳不会续期。
- Host、Room、RemoteController 均能监听 input，事件含 roomId、controllerId、state、reason。正常采样为 sample，非空输入超时或断开时 state 清空为 {}，reason 为 timeout 或 disconnect。通过 remote.inputs 可读取最新快照。调用方需将缺失字段按中性值处理。旧的 setInputState 与 inputState 通道保持独立，适合低频状态同步。
- Demo 中的 Controller 调用 `controller.request('demo.scene')` 获取房间场景。Host 只推进当前展示的游戏，回到房间管理会暂停游戏。赛车按顺时针经过两个检查点并越过起点后计圈，滚球进入终点加一分并回到起点。各玩家独立计分，车辆之间不模拟碰撞。触摸模式由自定义插件提供，松手即回中。

## 同房间 Controller 之间的指令转发

v0.7.0 通过 Controller A → Host → Controller B 转发，回复沿原路返回。两段都复用现有的可靠 WebRTC 通道，无需额外服务，Controller 之间也无需直连。Host 必须在线，且能读到转发的业务内容。转发不触发 Host 的普通 command 事件或 handle 处理函数。

### Host 按房间开启转发

```js
const room = await host.createRoom({
  relay: {
    enabled: true,
    discovery: true,
    maxPerSecond: 10,
    authorize({ name, request, broadcast }) {
      if (name === 'peer.wave') return !request
      if (name === 'peer.flash') return !request && !broadcast
      return name === 'peer.invite' && request && !broadcast
    }
  }
})
```

- `enabled` 和 `discovery` 默认分别关闭。可只开启发现，或由业务自行分发目标 ID 并只开启转发。仅开启转发且省略 authorize 时，允许向同房间的其他在线成员发送任意业务指令。建议像 Demo 一样显式限制指令名称和类型。
- Host 根据实际连接认定发送者。每个目标独立调用 `authorize(intent, signal)`，可同步或异步返回 true 放行。intent 包含 roomId、senderId、targetId、name、payload、request、broadcast。返回其他值或抛错都会拒绝。授权结束后重新核对连接，防止把指令交给替换后的设备。
- 每个发送者默认每秒最多 10 次转发，配置范围 1～1000。一次广播计一次，排除自己，逐台跳过未授权或无法提交的设备。SDK 不支持跨房间转发。

### Controller 发现设备、接收与发送指令

在两个 Controller 加入房间前注册监听。下面的邀请示例自动接受，Demo 会等待用户选择。

```js
const refresh = () => console.table(controller.getPeers())
for (const event of ['peerJoined', 'peerChanged', 'peerLeft']) controller.on(event, refresh)

controller.on('command', (event) => {
  if (!event.relayed || event.request) return
  if (event.name === 'peer.wave') console.log(event.senderId, '向你打招呼')
  if (event.name === 'peer.flash') console.log(event.senderId, '请求闪屏')
})
controller.handle('peer.invite', (event) => {
  if (!event.relayed || event.source !== 'controller') return { accepted: false }
  console.log('邀请来自', event.senderId)
  return { accepted: true }
})
```

加入后，在用户选中某台设备时使用它的完整 ID。下例选取第一台在线设备。

```js
const target = controller.getPeers().find((peer) => peer.connected)
if (target) {
  try {
    await controller.commandTo(target.id, 'peer.flash')
    const reply = await controller.requestTo(target.id, 'peer.invite', {}, { timeoutMs: 15000 })
    console.log('对方回复', reply)
    const count = await controller.broadcastCommand('peer.wave')
    console.log('已转交设备数', count)
  } catch (error) {
    console.warn(error.code, error.message)
  }
}
```

- `getPeers()` 返回不含自己的 `PeerInfo[]`，每项只有 id、name 和 connected。显示名是短编号，可能重复。对方临时断线时 connected 变为 false，移除后触发 peerLeft。本机断线清空目录，重新连接后再次同步。
- `commandTo` 返回 Promise&lt;boolean&gt;，成功时为 true，表示 Host 已提交给目标通道。`broadcastCommand` 返回 Promise&lt;number&gt;，表示已提交的目标数量，可能为零。要确认目标已处理，请使用 `requestTo<T>` 获取接收方 handle 的结果。三个接口均可在 payload 后传入 `{ timeoutMs }`，默认 3000 毫秒，包含授权和转发时间。异步授权可能改变顺序，有顺序依赖时请依次 await。
- 接收方通过 `event.relayed` 和 `event.senderId` 识别原始发送者。转发事件的 source 为 controller，targetId 和兼容字段 controllerId 都指向接收指令的 Controller。Host 直发时 senderId 为 host，Controller 直发给 Host 时 targetId 为 host。不要从 payload 读取发送者身份。仅供 Host 调用的处理函数应检查 source 和 relayed。
- 转发关闭、向自己发送或授权被拒绝时，单播返回 FORBIDDEN。超出频率返回 RATE_LIMITED。目标不在本房间、离线或版本不支持时返回 UNAVAILABLE。超时或断线时结果可能未知，SDK 不自动重放，处理函数可监听 AbortSignal 结束等待。每一跳的完整消息均须符合下文的大小限制。

## 从 Host 向 Controller 发送指令

自 v0.6.0 起，Host 下发指令复用现有可靠通道。每个方向独立递增序号，双方可以同时发起请求。Controller 只连接自己的 Host。设备间的业务转发、授权和结果判定交给 Host。

### Controller 注册监听与处理函数

在 joinRoom 之前注册即可接收连上后立刻发来的指令。监听与处理函数属于 Controller 实例，重连或重新加入后仍有效。离开房间时，SDK 会取消连接中的任务，业务层可调用返回的函数注销监听与处理函数。

```js
const stop = controller.on('command', (event) => {
  if (event.request || event.relayed || event.source !== 'host') return
  if (event.name === 'device.flash') console.log('闪屏', event.controllerId)
  if (event.name === 'game.countdown') console.log('倒计时', event.payload?.seconds)
})

const unregisterStatus = controller.handle('getStatus', (event) => {
  if (event.relayed || event.source !== 'host') throw new Error('Host only')
  return { calibrated: controller.pointer !== null, mode: controller.state.mode }
})

const unregisterPrepare = controller.handle('game.prepare', (event, signal) => {
  if (event.relayed || event.source !== 'host') throw new Error('Host only')
  // 应用可以返回 Promise，并在 signal 触发 abort 时关闭确认弹窗。
  return { ready: document.querySelector('#ready')?.checked === true }
})
```

### Host 单播、选择性广播与全局广播

```js
// controllerId 使用完整 ID，可从 room.on('controllerJoined', ...) 获取。
const device = room.getController(controllerId)
if (device?.canReceiveCommands) {
  const sent = device.command('device.flash', { color: '#3478f6' })
  const status = await device.request('getStatus', {}, { timeoutMs: 1500 })
  console.log(sent, status)
}

// 发送到当前房间，或只发送到当前房间指定的设备。
const count = room.broadcastCommand('game.countdown', { seconds: 3 })
room.broadcastCommand('team.ready', { team: 'red' }, { targets: [controllerId] })

// 覆盖当前 Host 的所有房间。
host.broadcastCommand('system.pause')
const devices = await host.broadcastRequest('getStatus', {}, { timeoutMs: 2000 })
```

`command` 返回本地提交是否成功，`broadcastCommand` 返回成功提交的设备数。需要知道 Controller 的处理结果时，使用 `request` 或 `broadcastRequest`。可靠指令不回退到坐标通道。

### 逐台收取回执

```js
const report = await room.broadcastRequest(
  'game.prepare',
  {},
  {
    timeoutMs: 15000,
    onResult(result) {
      const status = result.ok ? result.data?.ready === true : result.error
      console.log(result.roomId, result.controllerId, status)
    }
  }
)
const ready = report.results.filter((r) => r.ok && r.data?.ready === true).length
console.log('已回复', report.succeeded, '未确认', report.failed, '已准备', ready, '总数', report.total)
```

- 广播默认取调用时已连接的设备快照。新加入的设备等待下一轮。Room 可附加 `targets`，按第一次出现的顺序去重。空数组不发送，省略该属性表示全房间。未知、已离线或属于其他房间的 ID 在请求结果中标为 UNAVAILABLE。Host 全局广播不接受 targets。
- 每台设备独立处理，onResult 按完成顺序报告。最终 results 按目标顺序返回，每项携带 roomId、controllerId、ok 及 data 或 error。无目标时 total、succeeded 和 failed 都为 0，results 为空数组。暂未准备对应有效回复，仍计入 succeeded。超时、断开、无处理函数等错误计入 failed，其他设备的结果会保留。
- TypeScript 支持 `device.request<Status>('getStatus')` 和 `room.broadcastRequest<Ready>('game.prepare')` 的泛型结果，包内导出 BroadcastTargets、BroadcastOptions、BroadcastResult 和 BroadcastSummary。运行时应检查回复格式。
- 使用单向传输时，请检查 `device.canReceiveCommands`。若设备不支持接收指令，反向 command 返回 false，反向 request 以 UNAVAILABLE 拒绝。

## 从 Controller 向 Host 发送指令

Controller 和 Host 使用同一条 WebRTC 连接。`airpad-input` 通道传坐标、输入状态和原有 send 消息，采用无序、零重传。`airpad-commands` 通道可靠有序，传指令、请求和响应。两条通道之间没有全局顺序，点击时应附上坐标快照。指令可独立于传感器使用，只有需要坐标的交互才需要先校准。

### Controller

```js
// 无需执行结果。true 只表示已提交给传输层。
const queued = controller.command('confirm', { item: 7 })

// 点击时读取快照。未连接、未校准或已暂停时为 null。
async function clickScreen() {
  const pointer = controller.pointer
  if (!pointer || !controller.reliable) return
  try {
    const receipt = await controller.request('click', { pointer }, { timeoutMs: 2500 })
    console.log('Host 已确认', receipt.sequence)
  } catch (error) {
    console.warn('未获得确认', error.code)
  }
}
```

### Host

```js
// 三种监听范围按需选择。一次请求和普通指令都会触发 command。
host.on('command', (e) => console.log(e.roomId, e.controllerId, e.name, e.request))
room.on('command', (e) => {
  if (!e.request && e.name === 'confirm') console.log('确认', e.controllerId)
})
room.on('controllerJoined', (remote) => {
  remote.on('command', (e) => console.log('设备事件', e.id))
})

// 只有 request 才会触发 handle。每间房每个名称只注册一个处理函数。
const unregister = room.handle('click', (event, signal) => {
  const p = event.payload?.pointer
  if (
    !p ||
    ![p.x, p.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1) ||
    !Number.isSafeInteger(p.frame) ||
    p.frame < 0
  )
    throw new Error('无效快照')
  signal.throwIfAborted()
  console.log('点击', event.controllerId, p.x, p.y, p.frame)
  return { accepted: true, sequence: event.sequence }
})
// 结束时调用 unregister()，关闭房间也会清理注册。
```

- `CommandEvent` 包含 id、roomId、controllerId、sequence、timestamp、name、payload、request、source、senderId、targetId 和 relayed。source 为 host 或 controller。SDK 从接收连接确定房间和成员，根据房间、成员、连接代次、方向和递增序号生成 id。只在同一连接内去重。timestamp 是发送端 Unix 毫秒时间，payload、快照和时间均需按外部输入看待。业务权限及参数校验由应用负责。
- `command` 和 `request` 共享单连接序号。请求也会触发三个层级的监听，建议仅在 handle 中执行业务操作，监听用于记录。异步处理函数可以按不同于到达顺序的次序完成，回执按序号匹配，只有请求方会收到。TypeScript 可用 `controller.request<Result>(...)` 声明结果类型。自定义结果应由调用方校验。
- 名称需非空且最多 96 个 UTF-16 码元。参数与结果使用 JSON，每帧含信封上限 4096 字节。超长或不可序列化的请求可能抛错。每条连接最多同时等待 32 个请求。默认超时 3000 毫秒，可传 1～60000 的整数。
- `CommandError.code` 包含 UNAVAILABLE（未连接或不支持可靠传输）、BUSY（拥塞或并发已满）、UNHANDLED（无处理函数）、HANDLER_FAILED（处理函数抛错）、INVALID_RESULT（结果无法编码）、TIMEOUT、DISCONNECTED。后两项代表结果未知，操作可能已执行。SDK 不重放旧请求或自动重试。需要业务幂等时，请另设业务操作 ID。
- 双方通过状态帧提供单调时钟参考。发送端获得样本后，随请求传送估算的对端截止时间，过期的请求在分发前丢弃。尚无样本时，接收端从收包起计算处理时限。接收端处理超时或断线会触发处理函数的 AbortSignal，应用需主动停止后续工作，已提交的副作用无法撤销。

### 按住与摇杆状态

```js
room.on('inputState', ({ controllerId, state }) => {
  console.log(controllerId, state.held ?? false, state.axisX ?? 0)
})
controller.setInputState({ held: true, axisX: 0.65 })
controller.setInputState({}) // 全部释放
```

每次传入完整快照，最多 16 个布尔值或有限数字，键名以英文字母开头，后续可用字母、数字、下划线、连字符，最多 32 个字符。返回值表示当次状态帧是否成功提交。后续坐标帧和心跳会携带最新快照。Host、Room、RemoteController 都可监听 inputState，内容相同只通知一次，断线时清空非空状态。可读取 remote.inputState。需要逐次记录的短按请使用 command 或 request。

## 房间与权限

房间默认容纳 8 个 Controller，可设置 1～16。多人二维码在房间有效期内可复用，持有链接者可直接申请连接。手动输入配对码时默认由 Host 确认。Host 或 createRoom 均可传入 `confirmJoin({ roomId, code, controllerId, method })` 返回布尔值或 Promise，自定义策略会接管扫码和手输两种方式，method 为 qr 或 manual。待审核和握手中的设备也占用名额，未就绪的成员 60 秒后失效。

Host 每 850 毫秒查询一次成员目录，按需续租。Host 离线且租约不再续期时，房间最迟约 120 秒后过期。连接成功后停止该设备的 SDP/ICE 轮询并清理协商数据，成员查询仍继续，便于后续加入和重连。每个 Controller 有独立的随机凭证和连接代次。临时断线时，Controller 在 25 秒内尝试恢复原身份，Host 在检测到断开后为原连接保留约 30 秒。重连成功需重新校准。关闭页面、主动退出、被移除或超时后重新加入会分配新 ID。

暂停加入允许已授权设备重连。移除会撤销当前成员凭证，不会禁止同一台设备使用仍有效的邀请再次申请。需要限制入场时应锁定房间或使用业务审批。不要分享或记录二维码链接。每个来源 IP 每分钟最多创建 30 次、扫码加入 30 次、手动申请 5 次，多个用户可能共享出口 IP。公开部署时另行配置身份验证和边缘限流。

## 替换信令与传输

```ts
import {
  Host,
  Controller,
  type GroupSignalingProvider,
  type TransportProvider,
  type PeerContext
} from '@airpad/sdk'

function createEndpoints(
  signaling: GroupSignalingProvider,
  transportFactory: (peer: PeerContext) => TransportProvider
) {
  const host = new Host({ signaling, transportFactory })
  const controller = new Controller({ signaling, transportFactory })
  return { host, controller }
}
```

- 只传 signaling，保留默认 WebRTC。默认信令实现是 ServerlessRooms。createRoom 返回房主操作句柄，joinRoom 返回单一成员凭证句柄。各端通过 channel 取得绑定单个成员和代次的 PeerSignals，传输层无需自行解析房间消息。接口见 `packages/sdk/src/contracts.ts`，实现见 `packages/sdk/src/signaling/groups.ts`。
- 只传 transportFactory，保留默认房间服务。每条连接及重连都调用一次工厂，传入 role、roomId、controllerId、generation。必须返回新实例。connect 接收信令通道和 AbortSignal，就绪后 resolve。send 和 onMessage 传递 Uint8Array，onClose 报告异常断开，disconnect 清理资源。两端实现需兼容。
- 自定义 TransportProvider 可实现可靠通道。connect 完成时可靠有序通道已就绪，令 reliable 为 true，并提供 sendReliable(bytes) 和 onReliableMessage(listener)。每次连接独立，须暂存到监听器注册前的早到帧，并在通道断开时触发 onClose。自定义可靠传输默认允许双向指令，仅支持上行时设置 duplexCommands 为 false。不支持转发的双向传输须设置 relayCommands 为 false。默认 WebRTC 通过 offer 和 answer 中的 `airpadReliable`、`airpadDuplex` 和 `airpadRelay` 字段协商，自建信令需要完整透传。自定义成员 ID 长度为 1～128 个 UTF-16 码元，不能使用保留值 host，建议使用简短的 ASCII ID 以便整个目录装入一帧。仅有实时输入通道时坐标、输入状态和 send 仍能使用，reliable 为 false，command 返回 false，request 拒绝并返回 UNAVAILABLE。
- 默认 SDK 不使用外部 STUN/TURN。若浏览器只提供 mDNS 地址，某些网络无法直连。可在两端配置 iceServers，或使用构建参数。STUN 协助确定地址，提供 TURN 配置时可能经过中继。默认无 WebSocket/HTTP 坐标回退。
- 单设备模式使用 `AirPad`、`AirPadOptions` 和 `ServerlessSignaling`。配置 `role` 时，Host 使用 `screen`，Controller 使用 `phone`。一次性房间的描述类型为 `RoomInfo`，多人模式的 `Room` 表示 Host 创建的运行时房间。

## 构建、验证与部署

```sh
npm ci
npm test
npm run check:worker
npm run lan
```

- npm test 构建 SDK、类型声明与两个页面并执行测试。npm run check:worker 仅进行部署预检。npm run dev 启动本地 Workers 和 Durable Objects。
- 在可直连的测试网络中，运行 `npm run dev:browser` 并访问 `/webrtc`。测试页用同一浏览器的多个 PeerConnection 检查单设备连接、两个房间和三个 Controller、广播隔离、锁房重连、单独移除、指令归属、转发回执和连接数。访问 /demo 可用模拟传感器检查两端页面的点击回执、波纹位置、横竖屏布局、闪屏、倒计时、就绪回复、两个 Controller 互相打招呼、邀请和广播。访问 `/play?scene=race` 和 `/play?scene=tilt` 可用注入的重力样本验证实际游戏页面、输入传输、横竖屏尺寸和触摸回中。测试页面仅构建到 apps/playground/.preview，正式产物与其隔离。
- 若要跨域，设置 `services/signaling/wrangler.jsonc` 中的 `"vars": { "CORS_ORIGINS": "https://app.example.com,https://demo.example.com" }`。默认允许同源。Worker 使用 apps/playground/dist 静态资源和 ROOMS Durable Object，迁移配置已包含。
- 可运行 `AIRPAD_STUN=stun:stun.example.com:3478 AIRPAD_ENDPOINT=https://airpad.example.com npm run build` 写入默认值。占位域名需换成自己的服务。构建参数会公开，不能放入永久密钥。
- 获得部署授权后，在项目根目录执行 `npx wrangler deploy --config services/signaling/wrangler.jsonc`。npm 包只包含客户端脚本和类型，部署 Worker 需使用完整源码包。
