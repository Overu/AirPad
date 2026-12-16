import { Controller } from '@airpad/sdk'
import { setupGame } from './game.mjs'
import { iceServers, el, report, feelNames, feelText, explain } from '../shared.mjs'

function start() {
  const params = new URLSearchParams(location.hash.slice(1))
  const code = params.get('code')
  if (location.hash) history.replaceState(null, '', location.pathname)
  if (code) return remote(code, params.get('invite') || undefined)
  el('join').hidden = false
  el('joinForm').onsubmit = (event) => {
    event.preventDefault()
    el('join').hidden = true
    remote(el('pin').value)
  }
}
function remote(code, invite) {
  el('remote').hidden = false
  const controller = new Controller({ iceServers: iceServers() })
  const game = setupGame(controller)
  let noticeTimer, pendingPrepare
  const hideNotice = () => {
    clearTimeout(noticeTimer)
    el('hostNotice').hidden = true
  }
  const cancelPrepare = () => {
    if (pendingPrepare) pendingPrepare(false)
  }
  controller.on('command', (event) => {
    if (event.relayed) {
      if (event.request || event.source !== 'controller') return
      if (event.name === 'peer.wave') peerStatus('设备 ' + event.senderId.slice(0, 4) + ' 向你打招呼 👋')
      if (event.name === 'peer.flash') {
        hideNotice()
        const notice = el('hostNotice')
        notice.dataset.kind = 'flash'
        notice.style.color = '#3478f6'
        notice.textContent = '设备 ' + event.senderId.slice(0, 4) + ' 向你闪屏'
        notice.hidden = false
        noticeTimer = setTimeout(hideNotice, 900)
      }
      return
    }
    if (event.request) return
    if (event.name === 'device.flash') {
      hideNotice()
      const color = /^#[0-9a-f]{6}$/i.test(event.payload?.color || '') ? event.payload.color : '#f03437'
      const notice = el('hostNotice')
      notice.dataset.kind = 'flash'
      notice.style.color = color
      notice.textContent = '设备 ' + controller.id.slice(0, 4)
      notice.hidden = false
      noticeTimer = setTimeout(hideNotice, 900)
    }
    if (event.name === 'game.countdown' && event.payload?.seconds === 3) {
      hideNotice()
      const notice = el('hostNotice')
      notice.dataset.kind = 'countdown'
      notice.style.color = '#263146'
      const end = performance.now() + 3000
      const step = () => {
        const left = end - performance.now()
        if (left <= 0) return hideNotice()
        const n = Math.ceil(left / 1000)
        notice.textContent = String(n)
        noticeTimer = setTimeout(step, Math.max(1, left - (n - 1) * 1000))
      }
      notice.hidden = false
      step()
    }
  })
  controller.handle(
    'game.prepare',
    (_event, signal) =>
      new Promise((resolve, reject) => {
        if (_event.relayed || _event.source !== 'host') return reject(new Error('Unsupported'))
        cancelPrepare()
        cancelInvite()
        const prompt = el('preparePrompt')
        prompt.hidden = false
        const finish = (ready) => {
          if (pendingPrepare !== finish) return
          pendingPrepare = undefined
          prompt.hidden = true
          el('prepareYes').onclick = el('prepareNo').onclick = null
          signal.removeEventListener('abort', abort)
          resolve({ ready })
        }
        const abort = () => finish(false)
        pendingPrepare = finish
        el('prepareYes').onclick = () => finish(true)
        el('prepareNo').onclick = () => finish(false)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })
  )
  let pendingInvite
  const cancelInvite = () => pendingInvite?.(false, true)
  controller.handle(
    'peer.invite',
    (event, signal) =>
      new Promise((resolve, reject) => {
        if (!event.relayed || event.source !== 'controller' || typeof event.senderId !== 'string')
          return reject(new Error('Unsupported'))
        if (pendingInvite || pendingPrepare) return resolve({ accepted: false, busy: true })
        const prompt = el('peerInvite')
        el('peerInviteText').textContent = '设备 ' + event.senderId.slice(0, 4) + ' 邀请你互动'
        prompt.hidden = false
        const finish = (accepted, busy = false) => {
          if (pendingInvite !== finish) return
          pendingInvite = undefined
          prompt.hidden = true
          signal.removeEventListener('abort', abort)
          el('peerAccept').onclick = el('peerDecline').onclick = null
          resolve({ accepted, busy })
        }
        const abort = () => finish(false)
        pendingInvite = finish
        el('peerAccept').onclick = () => finish(true)
        el('peerDecline').onclick = () => finish(false)
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
      })
  )
  let toastTimer,
    epoch = 0
  const inviting = new Set()
  const peerStatus = (text) => {
    el('peerStatus').textContent = text
    if (!el('peersPanel').hidden) return
    const toast = el('peerToast')
    clearTimeout(toastTimer)
    toast.textContent = text
    toast.hidden = false
    toastTimer = setTimeout(() => {
      toast.hidden = true
    }, 2600)
  }
  const peerError = (error) =>
    peerStatus(
      {
        RATE_LIMITED: '操作太快，请稍后再试',
        UNAVAILABLE: '对方暂时不在线',
        TIMEOUT: '未收到回复，操作可能已执行',
        FORBIDDEN: '房间未允许此操作',
        DISCONNECTED: '设备已断开连接'
      }[error.code] || '未能确认操作结果'
    )
  const sendPeer = async (id, name) => {
    const session = epoch
    try {
      const sent = await controller.commandTo(id, name, {})
      if (epoch === session) peerStatus(sent ? '已转交给设备 ' + id.slice(0, 4) : '设备暂不可用')
    } catch (error) {
      if (epoch === session) peerError(error)
    }
  }
  const renderPeers = () => {
    const peers = controller.getPeers()
    const list = el('peersList')
    list.replaceChildren()
    const count = peers.filter((p) => p.connected).length
    el('peerCount').textContent = String(count)
    el('peerCount').dataset.online = String(count > 0)
    if (!peers.length) list.textContent = '请让另一台手机扫描同一房间的二维码。'
    for (const peer of peers) {
      const row = document.createElement('div'),
        label = document.createElement('span')
      row.className = 'peerRow'
      label.textContent = peer.name
      const status = document.createElement('small')
      status.textContent = peer.connected ? '在线' : '重连中'
      label.append(status)
      row.append(label)
      const add = (title, cls, fn) => {
        const b = document.createElement('button')
        b.textContent = title
        b.className = cls
        b.setAttribute('aria-label', peer.name + ' ' + (cls === 'peerWave' ? '打招呼' : title))
        b.disabled = !peer.connected || (cls === 'peerInvite' && inviting.has(peer.id))
        b.onclick = fn
        row.append(b)
      }
      add('👋', 'peerWave', () => sendPeer(peer.id, 'peer.wave'))
      add('闪屏', 'peerFlash', () => sendPeer(peer.id, 'peer.flash'))
      add(inviting.has(peer.id) ? '等待中' : '邀请', 'peerInvite', async () => {
        const session = epoch
        inviting.add(peer.id)
        renderPeers()
        peerStatus('等待设备 ' + peer.id.slice(0, 4) + ' 回复…')
        try {
          const result = await controller.requestTo(peer.id, 'peer.invite', {}, { timeoutMs: 15000 })
          if (epoch === session)
            peerStatus(
              peer.name + (result?.busy ? ' 正忙' : result?.accepted === true ? ' 已接受' : ' 已拒绝')
            )
        } catch (error) {
          if (epoch === session) peerError(error)
        } finally {
          if (epoch === session) {
            inviting.delete(peer.id)
            renderPeers()
          }
        }
      })
      list.append(row)
    }
    el('peersBroadcast').disabled = !peers.some((p) => p.connected)
  }
  const togglePeers = (show) => {
    el('peersShade').hidden = !show
    el('peerToast').hidden = true
    el('peersPanel').hidden = !show
    el('peersToggle').setAttribute('aria-expanded', String(show))
    if (show) renderPeers()
  }
  el('peersToggle').onclick = () => togglePeers(el('peersPanel').hidden)
  el('peersClose').onclick = el('peersShade').onclick = () => togglePeers(false)
  const resetPeers = () => {
    epoch++
    inviting.clear()
    togglePeers(false)
    el('peersToggle').disabled = true
    el('peerStatus').textContent = ''
    renderPeers()
  }
  el('peersBroadcast').onclick = async () => {
    const session = epoch
    try {
      const count = await controller.broadcastCommand('peer.wave', {})
      if (epoch === session) peerStatus('已转交给 ' + count + ' 台设备')
    } catch (error) {
      if (epoch === session) peerError(error)
    }
  }
  for (const event of ['peerJoined', 'peerChanged', 'peerLeft']) controller.on(event, renderPeers)
  const button = el('calibrate')
  const action = el('action')
  const receipt = el('actionStatus')
  let latest = 0
  const showReceipt = (text, result = '') => {
    receipt.textContent = text
    receipt.dataset.result = result
  }
  const refreshAction = () => {
    const enabled = !!controller.pointer && controller.reliable
    if (enabled === !action.disabled) return
    action.disabled = !enabled
    latest++
    showReceipt(enabled ? '轻点后在 Host 上查看波纹' : '校准后可发送点击')
  }
  action.onclick = async () => {
    const pointer = controller.pointer
    if (!pointer || !controller.reliable) return
    const click = ++latest
    showReceipt('等待 Host 确认…')
    try {
      const result = await controller.request('click', { pointer }, { timeoutMs: 2500 })
      if (latest === click) showReceipt('Host 已确认 · 点击 #' + result.sequence, 'ok')
    } catch (error) {
      if (latest !== click) return
      const text = ['BUSY', 'UNAVAILABLE'].includes(error.code)
        ? '指令未提交，请检查连接'
        : error.code === 'UNHANDLED'
          ? 'Host 未启用点击功能'
          : '未收到确认，点击可能已执行'
      showReceipt(text, 'error')
    }
  }
  const say = (title, hint) => {
    el('prompt').textContent = title
    el('hint').textContent = hint
  }
  const describe = () => {
    const { mode, profile } = controller.state
    el('detail').textContent =
      feelNames[profile] + ' · ' + feelText[profile] + (mode === 'B' ? '。位移会漂移' : '')
  }
  const failed = (message) => {
    game.close()
    hideNotice()
    cancelPrepare()
    cancelInvite()
    resetPeers()
    refreshAction()
    button.disabled = true
    el('retry').hidden = false
    el('leave').hidden = true
    report('mobileStatus', message, 'bad')
    say('重新连接 Host', '扫描 Host 上的二维码，或输入六位配对码')
  }
  controller.on('status', ({ title, hint }) => {
    refreshAction()
    say(title, hint)
  })
  controller.on('joining', ({ id }) => {
    if (id !== 'solo') report('mobileStatus', '正在加入 · 设备 ' + id.slice(0, 4))
  })
  controller.on('connected', () => {
    game.connected()
    el('peersToggle').disabled = false
    renderPeers()
    button.disabled = false
    refreshAction()
    if (!controller.reliable) showReceipt('当前连接不支持点击，请更新两端页面', 'error')
    report('mobileStatus', '设备 ' + controller.id.slice(0, 4) + ' · ' + controller.route, 'good')
    say('对准屏幕中心', '充电口朝向自己，轻点红色按钮校准')
  })
  setInterval(() => {
    if (controller.connected) {
      const rtt = Number.isFinite(controller.rtt) ? ' · ' + Math.round(controller.rtt) + ' ms' : ''
      report(
        'mobileStatus',
        '设备 ' + controller.id.slice(0, 4) + ' · ' + controller.route + rtt,
        'good'
      )
    }
  }, 1000)
  controller.on('reconnecting', () => {
    game.disconnected()
    hideNotice()
    cancelPrepare()
    cancelInvite()
    resetPeers()
    button.disabled = true
    refreshAction()
    report('mobileStatus', '正在重新连接', '')
  })
  controller.on('disconnected', (error) =>
    failed(error?.status === 404 ? '已退出房间或房间已关闭' : '连接已断开')
  )

  el('retry').onclick = () => location.replace('/phone/')
  el('leave').onclick = async () => {
    await controller.leave()
    location.replace('/phone/')
  }
  for (const mode of ['A', 'B'])
    el('mode' + mode).onclick = () => {
      controller.setMode(mode)
      refreshAction()
      for (const value of ['A', 'B'])
        el('mode' + value).setAttribute('aria-pressed', String(value === mode))
      describe()
      say('对准屏幕中心', '保持手机稳定，轻点红色按钮重新校准')
    }
  for (const profile of Object.keys(feelNames))
    el(profile).onclick = () => {
      controller.setProfile(profile)
      for (const value of Object.keys(feelNames))
        el(value).setAttribute('aria-pressed', String(value === profile))
      describe()
    }
  button.onclick = async () => {
    button.disabled = true
    button.classList.add('busy')
    try {
      const calibration = controller.calibrate()
      refreshAction()
      await calibration
    } finally {
      refreshAction()
      button.disabled = !controller.connected
      button.classList.remove('busy')
    }
  }
  describe()
  if (!invite) say('等待 Host 确认', '请在 Host 上允许本次连接')
  controller.joinRoom(code, invite).catch((error) => failed(explain(error)))
}
start()
