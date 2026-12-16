import { createGame } from './games.mjs'
import { Host } from '@airpad/sdk'
import { iceServers, el } from '../shared.mjs'

const host = new Host({
  iceServers: iceServers(),
  controllerUrl: document.querySelector('meta[name=controller]')?.content || '/phone/'
})
const colors = ['#f03437', '#3478f6', '#16a477', '#9a55d4', '#ed9630', '#00a8b5', '#dd5296', '#786a55']
const clickCounts = new WeakMap()
const scenes = {
  pointer: { title: '体感指针', tip: '对准屏幕中心，轻点手机上的红色按钮校准。' },
  race: {
    title: '多人赛车',
    tip: '横握手机，屏幕朝向自己。校准后按住油门，向右转动手机驶入第一个弯道。'
  },
  tilt: { title: '重力滚球', tip: '手机平放校准后，向目标方向倾斜。绕过障碍，把小球送到终点。' }
}
const sceneByRoom = new Map(),
  games = new Map()
const sceneOf = (room) => sceneByRoom.get(room?.id) || 'pointer'
const isGame = () => sceneOf(current) !== 'pointer'
const names = new Map(),
  views = new Map(),
  colorByDevice = new Map(),
  entered = new Set(),
  commandHistory = new Map(),
  preparations = new Map()
let current,
  showingStage = false,
  creating = false,
  roomNumber = 0,
  frames = 0,
  fps = 0,
  lastFps = performance.now()
const showError = (e) => {
  el('error').textContent = e?.message || String(e)
}
const label = (room) => names.get(room.id) || '房间'
const status = (c) =>
  ({
    connecting: '连接中',
    connected: isGame() ? (Object.keys(c.inputs).length ? '已连接' : '等待输入') : '待校准',
    ready: '使用中',
    reconnecting: '正在重连',
    left: '已离开'
  })[c.status] || c.status
function button(text, fn, cls = 'tool') {
  const b = document.createElement('button')
  b.className = cls
  b.textContent = text
  b.onclick = fn
  return b
}
function stage(show) {
  showingStage = show
  el('manager').hidden = show
  el('stage').hidden = !show
  if (show && isGame() && !el('meter').hidden) toggle()
  updateActions()
}
function clearViews() {
  for (const view of views.values()) {
    view.row.remove()
    view.metric.remove()
    view.point.remove()
  }
  views.clear()
}
function renderRooms() {
  el('roomList').replaceChildren(
    ...host.getRooms().map((r) => {
      const b = button(label(r), () => select(r), 'roomTab')
      const count = document.createElement('span')
      count.textContent = String(r.getControllers().length)
      b.append(count)
      b.setAttribute('aria-pressed', String(r === current))
      b.classList.toggle('selected', r === current)
      return b
    })
  )
}
function select(room) {
  current = room
  const scene = sceneOf(room)
  for (const b of document.querySelectorAll('#scenes button'))
    b.setAttribute('aria-pressed', String(!!room && b.dataset.scene === scene))
  el('stage').classList.toggle('gaming', isGame())
  el('gameCanvas').hidden = el('gameGuide').hidden = el('restart').hidden = !isGame()
  el('gameGuide').textContent = scenes[scene].title
  el('sceneTip').textContent = room ? scenes[scene].tip : ''
  el('enter').textContent = scene === 'pointer' ? '进入互动画布' : '进入游戏'
  if (!isGame() && el('meter').hidden) toggle()
  el('actionNotice').textContent = ''
  updateActions()
  el('ripples').replaceChildren()
  renderCommands()
  clearViews()
  renderRooms()
  el('manual').hidden = true
  el('manual').value = ''
  el('error').textContent = ''
  const exists = !!room
  for (const id of ['copy', 'lock', 'closeRoom', 'enter']) el(id).disabled = !exists
  el('pairPanel').hidden = !exists
  el('deviceSection').hidden = !exists
  el('roomTitle').textContent = exists ? label(room) : '暂无房间'
  el('roomInfo').textContent = exists
    ? room.locked
      ? '已暂停新设备加入'
      : '正在接受设备加入'
    : '创建房间后邀请 Controller 加入'
  el('stageTitle').textContent = exists ? label(room) : ''
  if (!exists) return
  el('code').textContent = room.code.slice(0, 3) + ' ' + room.code.slice(3)
  room.drawQR(el('qr'))
  el('phoneLink').href = room.url.split('#')[0]
  update()
}
function renderCommands() {
  const entries = commandHistory.get(current?.id) || []
  el('commandLog').replaceChildren(
    ...entries.map((entry) => {
      const line = document.createElement('div')
      line.textContent = entry.text
      line.style.borderLeft = '3px solid ' + entry.color
      return line
    })
  )
}
function receiveClick(room, event) {
  const p = event.payload?.pointer
  if (
    !p ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y) ||
    p.x < 0 ||
    p.x > 1 ||
    p.y < 0 ||
    p.y > 1 ||
    !Number.isSafeInteger(p.frame) ||
    p.frame < 0 ||
    !room.getController(event.controllerId)?.connected
  )
    throw new Error('Invalid pointer')
  const device = room.getController(event.controllerId)
  const sequence = (clickCounts.get(device) ?? 0) + 1
  clickCounts.set(device, sequence)
  const list = commandHistory.get(room.id) || []
  const color = colorByDevice.get(room.id + '/' + event.controllerId) || colors[0]
  list.unshift({ text: '设备 ' + event.controllerId.slice(0, 4) + ' · 点击 #' + sequence, color })
  commandHistory.set(room.id, list.slice(0, 4))
  if (current === room) {
    renderCommands()
    const ripple = document.createElement('div')
    ripple.className = 'ripple'
    ripple.style.left = p.x * 100 + '%'
    ripple.style.top = p.y * 100 + '%'
    ripple.style.color = color
    if (el('ripples').childElementCount >= 40) el('ripples').firstChild.remove()
    el('ripples').append(ripple)
    ripple.addEventListener('animationend', () => ripple.remove(), { once: true })
  }
  return { accepted: true, sequence }
}
function makeView(c, room) {
  const key = room.id + '/' + c.id
  if (!colorByDevice.has(key)) {
    const used = new Set(
      room.getControllers().map((other) => colorByDevice.get(room.id + '/' + other.id))
    )
    colorByDevice.set(key, colors.find((color) => !used.has(color)) ?? colors[0])
  }
  const color = colorByDevice.get(key),
    row = document.createElement('div'),
    name = document.createElement('strong'),
    info = document.createElement('span')
  row.className = 'device'
  name.textContent = '● 设备 ' + c.id.slice(0, 4)
  name.style.color = color
  const flash = () => {
    const sent = c.command('device.flash', { color })
    showNotice(sent ? '已发送至设备 ' + c.id.slice(0, 4) : '设备暂不可用')
  }
  const flashButton = () => {
    const b = button('闪屏', flash, 'tool flashDevice')
    b.setAttribute('aria-label', '设备 ' + c.id.slice(0, 4) + ' 闪屏')
    return b
  }
  const flashRow = flashButton(),
    flashMetric = flashButton()
  const readiness = document.createElement('small')
  readiness.className = 'readiness'
  const badge = readiness.cloneNode()
  row.append(
    name,
    info,
    readiness,
    flashRow,
    button('移除', async () => {
      try {
        await room.removeController(c.id)
      } catch (e) {
        showError(e)
      }
    })
  )
  el('devices').append(row)
  const metric = document.createElement('div'),
    title = document.createElement('strong'),
    details = document.createElement('p')
  metric.className = 'metricDevice'
  title.style.color = color
  const head = document.createElement('div')
  head.className = 'metricHead'
  head.append(title, flashMetric)
  metric.append(head, badge, details)
  el('metrics').append(metric)
  const point = document.createElement('div'),
    tag = document.createElement('span')
  point.className = 'multiPoint'
  point.style.background = color
  tag.textContent = c.id.slice(0, 4)
  point.append(tag)
  el('pointers').append(point)
  return { row, info, metric, title, details, point, flashRow, flashMetric, readiness, badge }
}
let noticeTimer
function showNotice(text) {
  clearTimeout(noticeTimer)
  el('actionNotice').textContent = text
  noticeTimer = setTimeout(() => {
    el('actionNotice').textContent = ''
  }, 3200)
}
function updateActions() {
  const members = current?.getControllers().filter((c) => c.connected) || []
  const run = preparations.get(current?.id)
  const enabled = members.some((c) => c.canReceiveCommands)
  el('roomActions').hidden = !members.length || (isGame() && showingStage)
  el('countdownAll').disabled = !enabled
  el('prepareAll').disabled = !enabled || !!run?.pending
  el('prepareAll').textContent = run?.pending ? '等待确认…' : '全员就绪'
  let summary = enabled ? '' : '请更新 Controller 页面以接收指令'
  if (run) {
    const replies = [...run.values.values()]
    const count = (value) => replies.filter((x) => x === value).length
    const total = replies.length
    const waiting = count('等待确认')
    const missing = total - count('已准备') - count('暂未准备') - waiting
    summary = '本轮已准备 ' + count('已准备') + '/' + total
    if (count('暂未准备')) summary += ' · 暂未准备 ' + count('暂未准备')
    if (waiting) summary += ' · 等待 ' + waiting
    if (missing) summary += ' · 未确认 ' + missing
  }
  if (el('prepareStatus').textContent !== summary) el('prepareStatus').textContent = summary
}
function update() {
  updateActions()
  if (!current) return
  el('roomInfo').textContent = current.locked ? '已暂停新设备加入' : '正在接受设备加入'
  el('lock').textContent = current.locked ? '继续加入' : '暂停加入'
  el('qr').classList.toggle('dim', current.locked)
  el('copy').disabled = current.locked
  el('empty').textContent = current.locked
    ? '已暂停加入。恢复后，Controller 可再次扫码加入本房间。'
    : '等待 Controller 连接，多台设备可以扫描同一个二维码。'
  const controllers = current.getControllers(),
    ids = new Set(controllers.map((c) => c.id))
  el('aimHint').textContent = controllers.length
    ? '手机顶部对准这里，轻点红色按钮'
    : '请先在房间管理中邀请 Controller 加入'
  el('count').textContent = controllers.length + ' / ' + current.maxControllers
  el('empty').hidden = controllers.length > 0
  for (const [id, v] of views)
    if (!ids.has(id)) {
      v.row.remove()
      v.metric.remove()
      v.point.remove()
      views.delete(id)
    }
  for (const c of controllers) {
    let v = views.get(c.id)
    if (!v) {
      v = makeView(c, current)
      views.set(c.id, v)
    }
    const s = c.state || {}
    v.flashRow.disabled = v.flashMetric.disabled = !c.canReceiveCommands
    const result = preparations.get(current.id)?.values.get(c.id) || ''
    for (const node of [v.readiness, v.badge]) {
      node.textContent = result
      node.dataset.ready = String(result === '已准备')
    }
    v.info.textContent = status(c) + (Number.isFinite(c.rtt) ? ' · ' + Math.round(c.rtt) + ' ms' : '')
    v.title.textContent = '● ' + c.id.slice(0, 4) + ' · ' + status(c)
    if (isGame()) {
      const pct = (n) => (Number.isFinite(n) ? Math.round(n * 100) + '%' : '—')
      const a = c.inputs
      v.details.textContent =
        '往返 ' +
        (Number.isFinite(c.rtt) ? Math.round(c.rtt) + ' ms' : '—') +
        '　' +
        fps +
        ' FPS\n' +
        (sceneOf(current) === 'race'
          ? '转向 ' + pct(a.steering) + '　油门 ' + pct(a.throttle) + '　刹车 ' + pct(a.brake)
          : '水平 ' + pct(a.tilt?.x) + '　垂直 ' + pct(a.tilt?.y))
      continue
    }
    v.details.textContent =
      '往返 ' +
      (Number.isFinite(c.rtt) ? Math.round(c.rtt) + ' ms' : '—') +
      '　P95 ' +
      (Number.isFinite(c.p95) ? Math.round(c.p95) + ' ms' : '—') +
      '\n采样 ' +
      (s.hz ?? '—') +
      ' Hz　发送 ' +
      (s.tx ?? '—') +
      ' Hz\n绘制 ' +
      fps +
      ' FPS　预测 ' +
      (Number.isFinite(s.lead) ? Math.round(s.lead) + ' ms' : '—') +
      '\n' +
      (s.mode || 'A') +
      ' · ' +
      ({ fast: '极速', balanced: '均衡', predict: '预测' }[s.profile] || '极速')
  }
}
function draw(t) {
  frames++
  if (t - lastFps >= 1000) {
    fps = Math.round((frames * 1000) / (t - lastFps))
    frames = 0
    lastFps = t
  }
  if (showingStage && current && isGame()) {
    const canvas = el('gameCanvas'),
      ctx = canvas.getContext('2d'),
      dpr = Math.min(2, devicePixelRatio || 1)
    const width = canvas.clientWidth,
      height = canvas.clientHeight
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const players = current
      .getControllers()
      .filter((c) => c.status !== 'connecting')
      .map((c) => ({
        id: c.id,
        name: c.id.slice(0, 4),
        color: colorByDevice.get(current.id + '/' + c.id),
        state: !c.connected ? {} : sceneOf(current) === 'tilt' ? c.inputs.tilt || {} : c.inputs
      }))
    games.get(current.id).draw(ctx, width, height, players, t)
    const guide = players.length ? scenes[sceneOf(current)].title : '返回房间管理，扫码加入游戏'
    if (el('gameGuide').textContent !== guide) el('gameGuide').textContent = guide
  } else if (showingStage && current) {
    let active = false
    for (const c of current.getControllers()) {
      const v = views.get(c.id),
        s = c.state
      if (!v) continue
      v.point.hidden = !s?.active
      if (s?.active) {
        active = true
        v.point.style.transform = `translate3d(${Math.max(10, Math.min(innerWidth - 10, s.x * innerWidth))}px,${Math.max(10, Math.min(innerHeight - 10, s.y * innerHeight))}px,0)`
      }
    }
    el('aim').hidden = active
  }
  requestAnimationFrame(draw)
}
async function create(scene = 'pointer') {
  if (creating) return
  creating = true
  el('newRoom').disabled = true
  try {
    const room = await host.createRoom({
      maxControllers: 8,
      relay: {
        enabled: true,
        discovery: true,
        authorize: ({ name, request, broadcast }) =>
          name === 'peer.wave'
            ? !request
            : name === 'peer.flash'
              ? !request && !broadcast
              : name === 'peer.invite' && request && !broadcast
      }
    })
    sceneByRoom.set(room.id, scene)
    if (scene !== 'pointer') games.set(room.id, createGame(scene))
    room.handle('demo.scene', () => ({ scene }))
    names.set(room.id, scenes[scene].title + ' ' + ++roomNumber)
    for (const event of ['controllerJoined', 'controllerLeft', 'controllerChanged'])
      room.on(event, (controller) => {
        if (event === 'controllerLeft') colorByDevice.delete(room.id + '/' + controller.id)
        const run = preparations.get(room.id)
        if (run?.values.has(controller.id) && !controller.connected) {
          run.values.set(controller.id, '已断开')
        }
        if (event !== 'controllerChanged') renderRooms()
        if (current !== room) return
        update()
        if (event === 'controllerJoined' && controller.connected && !entered.has(room.id)) {
          entered.add(room.id)
          stage(true)
        }
      })
    room.handle('click', (event) => receiveClick(room, event))
    room.on('error', showError)
    room.on('closed', () => {
      sceneByRoom.delete(room.id)
      games.delete(room.id)
      preparations.delete(room.id)
      commandHistory.delete(room.id)
      names.delete(room.id)
      for (const key of colorByDevice.keys())
        if (key.startsWith(room.id + '/')) colorByDevice.delete(key)
      entered.delete(room.id)
      if (current === room) {
        stage(false)
        select(host.getRooms().find((r) => r !== room))
      } else renderRooms()
    })
    select(room)
  } catch (e) {
    showError(e)
  } finally {
    creating = false
    el('newRoom').disabled = false
  }
}
el('countdownAll').onclick = () => {
  if (!current) return
  const count = current.broadcastCommand('game.countdown', { seconds: 3 })
  showNotice('倒计时已发送至 ' + count + ' 台设备')
}
el('prepareAll').onclick = async () => {
  const room = current
  if (!room || preparations.get(room.id)?.pending) return
  const members = room.getControllers().filter((c) => c.connected)
  if (!members.length) return
  const run = { pending: true, values: new Map(members.map((c) => [c.id, '等待确认'])) }
  preparations.set(room.id, run)
  el('actionNotice').textContent = ''
  update()
  try {
    await room.broadcastRequest(
      'game.prepare',
      {},
      {
        timeoutMs: 15000,
        onResult: (result) => {
          if (preparations.get(room.id) !== run || run.values.get(result.controllerId) !== '等待确认')
            return
          const value = result.ok
            ? result.data?.ready === true
              ? '已准备'
              : '暂未准备'
            : { TIMEOUT: '已超时', DISCONNECTED: '已断开', UNAVAILABLE: '不可用' }[result.error] ||
              '未确认'
          run.values.set(result.controllerId, value)
          if (current === room) update()
        }
      }
    )
  } catch {
    preparations.delete(room.id)
    if (current === room) showNotice('准备请求未完成')
  } finally {
    run.pending = false
    if (current === room) update()
  }
}
el('newRoom').onclick = () => {
  el('roomPicker').returnValue = ''
  el('roomPicker').showModal()
}
el('roomPicker').onclose = () => {
  const scene = el('roomPicker').returnValue
  if (Object.hasOwn(scenes, scene)) create(scene)
}
for (const button of document.querySelectorAll('#scenes button'))
  button.onclick = () => {
    if (creating) return
    const scene = button.dataset.scene
    if (current && sceneOf(current) === scene) return
    const existing = host.getRooms().find((room) => sceneOf(room) === scene)
    if (existing) select(existing)
    else create(scene)
  }
el('restart').onclick = () => games.get(current?.id)?.reset()
el('copy').onclick = async () => {
  if (!current) return
  try {
    await navigator.clipboard.writeText(current.url)
    el('copy').textContent = '已复制'
    setTimeout(() => (el('copy').textContent = '复制配对链接'), 1500)
  } catch {
    el('manual').hidden = false
    el('manual').value = current.url
    el('manual').focus()
    el('manual').select()
  }
}
el('lock').onclick = async () => {
  if (!current) return
  try {
    await current.setLocked(!current.locked)
    update()
  } catch (e) {
    showError(e)
  }
}
el('closeRoom').onclick = async () => {
  if (!current || !confirm('确定关闭此房间并断开其中的设备吗？')) return
  try {
    await current.close()
  } catch (e) {
    showError(e)
  }
}
el('enter').onclick = () => {
  if (current) {
    entered.add(current.id)
    stage(true)
  }
}
el('back').onclick = () => stage(false)
function toggle() {
  el('meter').hidden = !el('meter').hidden
  el('toggleMeter').textContent = el('meter').hidden ? '显示监控' : '隐藏监控'
}
el('toggleMeter').onclick = el('hideMeter').onclick = toggle
el('toggleFull').onclick = () => {
  const d = document
  if (d.fullscreenElement) d.exitFullscreen()
  else d.documentElement.requestFullscreen?.()
}
addEventListener('keydown', (e) => {
  if (showingStage && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'm')
    toggle()
})
setInterval(update, 500)
requestAnimationFrame(draw)
const initial = new URLSearchParams(location.search).get('scene')
create(Object.hasOwn(scenes, initial) ? initial : 'pointer')
