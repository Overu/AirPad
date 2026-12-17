import { Host, type Room, type RemoteController } from '@airpad/sdk'
import { buttons, neutral, readGamepad, type Button } from '@airpad/gamepad'
import { VirtualGamepads, type PadReport } from '@airpad/virtual-gamepad'

declare const __AIRPAD_ENDPOINT__: string
declare global {
  interface Window {
    __TAURI__?: { core: { invoke: (command: string, args: { pads: PadReport[] }) => Promise<void> } }
  }
}
const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) =>
  root.querySelector<T>(selector)!
const native = window.__TAURI__?.core
const endpoint = $<HTMLInputElement>('#endpoint')
const setup = $<HTMLFormElement>('#setup')
const stop = $<HTMLButtonElement>('#stop')
const error = $('#error')
const labels: Record<Button, string> = {
  south: 'A',
  east: 'B',
  west: 'X',
  north: 'Y',
  leftShoulder: 'LB',
  rightShoulder: 'RB',
  leftStick: 'LS',
  rightStick: 'RS',
  select: 'View',
  start: 'Menu',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→'
}
const fields = Object.keys(neutral) as (keyof typeof neutral)[]
const devices = new Map<string, () => void>()
let host: Host | undefined
let room: Room | undefined
const output =
  native &&
  new VirtualGamepads(
    (pads) => native.invoke('sync_gamepads', { pads }),
    (cause) => {
      error.textContent = 'Xbox 输出已停止，请检查 Windows 和 ViGEmBus 驱动。' + String(cause)
      refresh()
    }
  )

$('#notice').textContent = native
  ? '核对手机上的设备编号后，逐台启用 Xbox 输出。仅支持安装了 ViGEmBus 的 Windows。'
  : '浏览器仅预览输入。要控制电脑游戏，请使用 Windows 桌面版 Host。'
if (native) $('#mode').textContent = '桌面 Host'
else stop.hidden = true

function refresh() {
  $('#count').textContent = devices.size + ' / 4'
  $('#empty').hidden = devices.size > 0
  stop.disabled = !Array.from(devices.keys()).some((id) => output?.enabled(id))
  for (const render of devices.values()) render()
}
stop.onclick = () => {
  output?.clear()
  refresh()
}

function addDevice(source: Room, remote: RemoteController) {
  const id = source.id + '/' + remote.id
  const card = $<HTMLTemplateElement>('#device').content.cloneNode(true) as DocumentFragment
  const node = $('.card', card)
  const toggle = $<HTMLButtonElement>('.toggle', node)
  const remove = $<HTMLButtonElement>('.remove', node)
  const status = $('.status', node)
  const axes = $('.axes', node)
  $('b', node).textContent = '手柄 ' + remote.id.slice(0, 4)
  const keys = (Object.keys(labels) as Button[]).map((key) => {
    const badge = document.createElement('span')
    badge.textContent = labels[key]
    $('.buttons', node).append(badge)
    return { bit: buttons[key], badge }
  })
  $('#devices').append(node)
  let input = readGamepad(remote.inputs)
  function render() {
    const on = output?.enabled(id)
    toggle.hidden = !output
    toggle.disabled = !on && (!remote.connected || !input)
    toggle.textContent = on ? '停用输出' : '启用 Xbox 输出'
    toggle.classList.toggle('primary', !on)
    status.textContent = !remote.connected ? '重连中' : !input ? '等待输入' : on ? 'Xbox 输出' : '预览中'
    const pad = input ?? neutral
    for (const { bit, badge } of keys) badge.classList.toggle('down', !!(bit & pad.buttons))
    const label = (n: number) => n.toFixed(2)
    axes.textContent = `L (${label(pad.lx)}, ${label(pad.ly)})   R (${label(pad.rx)}, ${label(pad.ry)})   LT ${label(pad.lt)}   RT ${label(pad.rt)}`
  }
  toggle.onclick = () => {
    if (!output) return
    if (output.enabled(id)) output.disable(id)
    else if (remote.connected && input) {
      error.textContent = ''
      output.enable(id)
    }
    refresh()
  }
  remove.onclick = async () => {
    output?.disable(id)
    refresh()
    remove.disabled = true
    try {
      await source.removeController(remote.id)
    } catch {
      error.textContent = '移除失败，请检查连接后重试。'
      remove.disabled = false
    }
  }
  devices.set(id, render)
  const off = remote.on('input', ({ state }) => {
    const next = readGamepad(state)
    output?.update(id, next)
    const previous = input
    if (previous === next || (previous && next && fields.every((key) => previous[key] === next[key])))
      return
    input = next
    render()
  })
  const unsubscribe = remote.on('status', (value) => {
    if (value === 'left') {
      off()
      unsubscribe()
      devices.delete(id)
      node.remove()
    }
    if (!remote.connected) {
      input = undefined
      output?.disable(id)
    }
    refresh()
  })
  refresh()
}

async function open() {
  if (host || $<HTMLButtonElement>('button', setup).disabled) return
  error.textContent = ''
  const submit = $<HTMLButtonElement>('button', setup)
  submit.disabled = true
  let stun = document.querySelector<HTMLMetaElement>('meta[name=stun]')?.content
  let phone = document.querySelector<HTMLMetaElement>('meta[name=controller]')?.content
  try {
    const url = new URL(native ? endpoint.value : location.origin)
    const local = native && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port
    if (
      native &&
      ((!local && url.protocol !== 'https:') ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash)
    )
      throw new Error('请输入 HTTPS 站点根地址或本机信令地址')
    if (local) {
      const response = await fetch(url.origin + '/gamepad-config', {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) throw new Error('本机信令不可用')
      const config = await response.json()
      const address = new URL(config.controller)
      if (
        address.protocol !== 'https:' ||
        !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/.test(address.hostname)
      )
        throw new Error('无效的局域网地址')
      phone = address.origin
      if (
        typeof config.stun === 'string' &&
        config.stun.startsWith('stun:' + address.hostname + ':') &&
        /:\d{1,5}$/.test(config.stun)
      )
        stun = config.stun
    }
    const current = new Host({
      endpoint: url.origin,
      controllerUrl: new URL('/gamepad/', phone || url.origin).href,
      iceServers: stun ? [{ urls: stun }] : undefined,
      inputTimeoutMs: 200
    })
    host = current
    const source = await current.createRoom({ maxControllers: 4 })
    if (current !== host) return
    room = source
    source.on('controllerJoined', (remote) => addDevice(source, remote))
    source.on('closed', () => {
      output?.clear()
      room = undefined
      host = undefined
      $('#room').hidden = true
      setup.hidden = false
      refresh()
    })
    source.on('error', (cause) => {
      error.textContent = '连接异常，' + cause.message
    })
    source.drawQR($('#qr'))
    $('#code').textContent = source.code
    $('#room').hidden = false
    setup.hidden = true
    refresh()
  } catch (cause) {
    await host?.close().catch(() => {})
    host = undefined
    setup.hidden = false
    error.textContent = '创建房间失败，请检查信令服务和允许的来源。' + String(cause)
  } finally {
    submit.disabled = false
  }
}
$('#copy').onclick = async () => {
  if (!room) return
  try {
    await navigator.clipboard.writeText(room.url)
    $('#copy').textContent = '已复制'
    setTimeout(() => ($('#copy').textContent = '复制配对链接'), 1500)
  } catch {
    error.textContent = '无法访问剪贴板，请扫码或手动输入配对码。'
  }
}
$('#renew').onclick = async () => {
  if (!host || !confirm('重建房间会断开所有手柄，确定继续？')) return
  output?.clear()
  await host.close().catch(() => {})
  if (!native) void open()
}
window.addEventListener('pagehide', () => {
  output?.clear()
  void host?.close().catch(() => {})
})
setup.onsubmit = (event) => {
  event.preventDefault()
  void open()
}
if (native) {
  endpoint.value = __AIRPAD_ENDPOINT__ || 'http://127.0.0.1:4177'
  setup.hidden = false
} else {
  endpoint.required = false
  $('label', setup).hidden = true
  endpoint.hidden = true
  void open()
}
