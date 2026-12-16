import { SteeringInput, TiltInput, ButtonInput } from '@airpad/sdk'

export function setupGame(controller) {
  let scene = 'pointer',
    sensor,
    generation = 0,
    touching = false,
    x = 0,
    y = 0,
    pointer,
    raf,
    wakeLock
  const root = document.createElement('section')
  root.id = 'gameController'
  root.hidden = true
  root.innerHTML = `<div class="game-top">
      <h1 id="gameTitle"></h1><span id="gameConnection"></span>
      <button id="gamePeers">其他设备</button><button id="gameLeave">退出</button>
    </div>
    <p id="gameHint"></p>
    <div class="game-middle">
      <button id="gameBrake" class="pedal"><span>刹车</span><small>BRAKE</small></button>
      <div class="game-center">
        <div id="gamePad" aria-label="触摸操控区域"><div id="gameDial"></div><span id="gameDot"></span><strong id="gameValue"></strong></div>
        <div class="game-buttons"><button id="gameCalibrate">校准方向</button><button id="gameTouch">触摸操控</button></div>
        <p id="gameStatus" role="status"></p>
      </div>
      <button id="gameThrottle" class="pedal accelerate"><span>油门</span><small>THROTTLE</small></button>
    </div>`
  document.body.append(root)
  const $ = (id) => root.querySelector('#' + id)
  const pad = $('gamePad'),
    dot = $('gameDot'),
    dial = $('gameDial'),
    status = $('gameStatus'),
    value = $('gameValue')
  const pedals = []
  function resetPad() {
    x = y = 0
    pointer = undefined
  }
  function resetPedals() {
    for (const p of pedals) p.reset()
  }
  function clear() {
    cancelAnimationFrame(raf)
    for (const key of ['steering', 'tilt', 'brake', 'throttle']) controller.removeInput(key)
    pedals.length = 0
    resetPad()
    sensor = undefined
    touching = false
  }
  function selectMode(touch) {
    wasReady = false
    touching = touch
    resetPad()
    resetPedals()
    const key = scene === 'race' ? 'steering' : 'tilt'
    controller.removeInput(key)
    sensor = touch ? undefined : scene === 'race' ? new SteeringInput() : new TiltInput({ maxAngle: 25 })
    controller.addInput(
      key,
      sensor ?? {
        start() {},
        stop: resetPad,
        reset: resetPad,
        destroy: resetPad,
        read() {
          return scene === 'race' ? x : { x, y }
        }
      }
    )
    root.classList.toggle('touch', touch)
    $('gameCalibrate').disabled = false
    $('gameCalibrate').hidden = touch
    $('gameTouch').textContent = touch ? '切换体感' : '触摸操控'
    $('gameHint').textContent = touch
      ? scene === 'race'
        ? '在圆盘左右滑动转向，按住油门前进'
        : '拖动圆盘控制小球，松手回中'
      : scene === 'race'
        ? '横握手机，屏幕朝向自己，像方向盘一样转动'
        : '屏幕朝上平放，校准后向目标方向倾斜'
    status.textContent = touch ? '拖动圆盘，松手回中' : '点击校准，允许访问运动与方向'
  }
  async function wake() {
    if (!navigator.wakeLock || root.hidden || document.hidden || (wakeLock && !wakeLock.released)) return
    try {
      const lock = await navigator.wakeLock.request('screen')
      if (root.hidden || document.hidden || (wakeLock && !wakeLock.released)) await lock.release()
      else wakeLock = lock
    } catch {}
  }
  function connection() {
    if (root.hidden) return
    const rtt = Number.isFinite(controller.rtt) ? ' · ' + Math.round(controller.rtt) + ' ms' : ''
    $('gameConnection').textContent = controller.connected
      ? '● ' + controller.id.slice(0, 4) + rtt
      : '正在重连'
  }
  setInterval(connection, 800)
  function open(next) {
    clear()
    scene = next
    root.hidden = next === 'pointer'
    document.body.classList.toggle('playing', !root.hidden)
    if (root.hidden) {
      void wakeLock?.release()
      return
    }
    root.dataset.scene = scene
    connection()
    void wake()
    $('gameTitle').textContent = next === 'race' ? '多人赛车' : '重力滚球'
    $('gameBrake').hidden = $('gameThrottle').hidden = next !== 'race'
    if (next === 'race') {
      for (const [key, id] of [
        ['brake', 'gameBrake'],
        ['throttle', 'gameThrottle']
      ]) {
        const pedal = new ButtonInput({ element: $(id) })
        pedals.push(pedal)
        controller.addInput(key, pedal)
      }
    }
    selectMode(false)
    render()
  }
  $('gameCalibrate').onclick = async () => {
    const device = sensor,
      button = $('gameCalibrate')
    if (!device || !controller.connected) return
    button.disabled = true
    resetPedals()
    void wake()
    status.textContent = '请保持稳定，正在校准…'
    try {
      const ok = await device.calibrate()
      if (sensor === device && controller.connected)
        status.textContent = ok ? '校准完成，可以开始了' : '校准失败，检查姿势和权限或切换触摸'
    } catch {
      if (sensor === device) status.textContent = '无法访问传感器，可切换触摸操控'
    } finally {
      if (sensor === device) button.disabled = false
    }
  }
  $('gameTouch').onclick = () => {
    if (controller.connected) selectMode(!touching)
  }
  const move = (e) => {
    if (!touching || pointer !== e.pointerId) return
    const r = pad.getBoundingClientRect()
    x = Math.max(-1, Math.min(1, (e.clientX - r.left - r.width / 2) / (r.width / 2)))
    y =
      scene === 'race'
        ? 0
        : Math.max(-1, Math.min(1, (e.clientY - r.top - r.height / 2) / (r.height / 2)))
  }
  pad.onpointerdown = (e) => {
    if (touching && pointer === undefined) {
      pointer = e.pointerId
      try {
        pad.setPointerCapture(pointer)
      } catch {}
      move(e)
    }
  }
  pad.onpointermove = move
  pad.onpointerup =
    pad.onpointercancel =
    pad.onlostpointercapture =
      (e) => {
        if (pointer === e.pointerId) resetPad()
      }
  window.addEventListener('blur', resetPad)
  document.addEventListener('visibilitychange', () => {
    if (root.hidden) return
    if (document.hidden) {
      resetPad()
      resetPedals()
      if (!touching) status.textContent = '回到初始姿势，请重新校准'
    } else void wake()
  })
  $('gamePeers').onclick = () => document.getElementById('peersToggle').click()
  $('gameLeave').onclick = async () => {
    await controller.leave()
    location.replace('/phone/')
  }
  let wasReady = false
  function render() {
    if (root.hidden) return
    const ready = !!(controller.connected && (touching || sensor?.calibrated))
    if (!ready && wasReady && controller.connected && !touching && !$('gameCalibrate').disabled)
      status.textContent = '请重新校准，或使用触摸操控'
    wasReady = ready
    for (const p of pedals) {
      if (!ready) p.reset()
    }
    for (const id of ['gameBrake', 'gameThrottle']) if ($(id).disabled === ready) $(id).disabled = !ready
    const sample = sensor?.read()
    const vx = touching ? x : typeof sample === 'number' ? sample : sample?.x || 0
    const vy = touching ? y : sample?.y || 0
    const degrees = touching ? vx * 35 : sensor?.angle || 0
    const range = (pad.clientWidth - 26) / 2 / Math.max(1, Math.hypot(vx, vy))
    dot.style.transform = 'translate(' + vx * range + 'px,' + vy * range + 'px)'
    dial.style.transform = 'rotate(' + degrees + 'deg)'
    const label = scene === 'race' ? Math.round(degrees) + '°' : ''
    if (value.textContent !== label) value.textContent = label
    raf = requestAnimationFrame(render)
  }
  return {
    async connected() {
      const current = ++generation
      try {
        const data = await controller.request('demo.scene', {}, { timeoutMs: 3000 })
        if (current === generation) open(['race', 'tilt'].includes(data?.scene) ? data.scene : 'pointer')
      } catch {
        if (current === generation) open('pointer')
      }
    },
    disconnected() {
      generation++
      connection()
      status.textContent = '连接中断，等待重连后请重新校准'
    },
    close() {
      generation++
      open('pointer')
    }
  }
}
