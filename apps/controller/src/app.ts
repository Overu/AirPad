import { Controller } from '@airpad/sdk'
import { GamepadInput } from '@airpad/gamepad'

const $ = <T extends HTMLElement>(selector: string) => document.querySelector(selector) as T
const pad = new GamepadInput()
const stun = document.querySelector<HTMLMetaElement>('meta[name=stun]')?.content
const controller = new Controller({ inputHz: 60, iceServers: stun ? [{ urls: stun }] : undefined })
controller.addInput('gamepad', pad)
const join = $('#join'),
  surface = $('#pad'),
  status = $('#status'),
  joinStatus = $('#joinStatus')
const dialog = $<HTMLDialogElement>('#dialog')
const active = new Map<number, () => void>()
let connecting = false
let attempt = 0
const cancel = $<HTMLButtonElement>('#cancelJoin')
const submit = $<HTMLButtonElement>('#joinForm button[type=submit]')
function releaseAll() {
  for (const release of active.values()) release()
  active.clear()
  pad.reset()
  document.querySelectorAll('.pressed').forEach((el) => el.classList.remove('pressed'))
  document.querySelectorAll<HTMLElement>('.knob').forEach((el) => (el.style.transform = ''))
}
function report(message: string) {
  status.textContent = message
  joinStatus.textContent = message
}
controller.on('joining', ({ id }) => report('等待 Host 确认 · 设备 ' + id.slice(0, 4)))
controller.on('connected', () => {
  join.hidden = true
  surface.hidden = false
  $('#deviceId').textContent = controller.id.slice(0, 4)
  report('已连接')
})
controller.on('reconnecting', () => {
  releaseAll()
  report('正在重新连接')
})
controller.on('disconnected', () => {
  releaseAll()
  surface.hidden = true
  join.hidden = false
  report('连接已断开，请重新连接')
})
controller.on('inputError', () => report('输入异常，请重新连接'))
async function connect(code: string, invite?: string) {
  if (connecting) return
  connecting = true
  const current = ++attempt
  cancel.hidden = false
  submit.disabled = true
  report('正在连接 Host…')
  try {
    await controller.joinRoom(code, invite)
  } catch {
    if (current === attempt) report('连接失败，请检查配对码和网络')
  } finally {
    if (current === attempt) {
      connecting = false
      cancel.hidden = true
      submit.disabled = false
    }
  }
}
$<HTMLFormElement>('#joinForm').addEventListener('submit', (e) => {
  e.preventDefault()
  void connect($<HTMLInputElement>('#code').value)
})
$('#settings').addEventListener('click', () => {
  releaseAll()
  dialog.showModal()
})
async function leave() {
  ++attempt
  releaseAll()
  cancel.hidden = true
  submit.disabled = true
  try {
    await controller.leave()
  } finally {
    connecting = false
    submit.disabled = false
    surface.hidden = true
    join.hidden = false
    $('#deviceId').textContent = ''
    report('已断开连接')
  }
}
cancel.addEventListener('click', () => {
  void leave()
})
$('#leave').addEventListener('click', () => {
  dialog.close()
  void leave()
})
window.addEventListener('pagehide', () => {
  ++attempt
  releaseAll()
  void controller.leave()
})
window.addEventListener('blur', releaseAll)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) releaseAll()
})
document.querySelectorAll<HTMLElement>('[data-button], [data-trigger], [data-stick]').forEach((el) => {
  let pointer: number | undefined
  let triggerStart = 0
  const stop = () => {
    if (el.dataset.button) pad.setButton(el.dataset.button as Parameters<typeof pad.setButton>[0], false)
    if (el.dataset.trigger) {
      pad.setTrigger(el.dataset.trigger as 'left' | 'right', 0)
      el.style.removeProperty('--trigger')
      el.querySelector('.trigger-value')!.textContent = ''
    }
    if (el.dataset.stick) {
      pad.setStick(el.dataset.stick as 'left' | 'right', 0, 0)
      el.querySelector<HTMLElement>('.knob')!.style.transform = ''
    }
    el.classList.remove('pressed')
    pointer = undefined
  }
  const move = (event: PointerEvent) => {
    if (pointer !== event.pointerId) return
    if (el.dataset.trigger) {
      const value = Math.max(0, Math.min(1, 1 - (event.clientY - triggerStart) / 120))
      pad.setTrigger(el.dataset.trigger as 'left' | 'right', value)
      el.style.setProperty('--trigger', String(value * 100) + '%')
      el.querySelector('.trigger-value')!.textContent = Math.round(value * 100) + '%'
      return
    }
    if (!el.dataset.stick) return
    const rect = el.getBoundingClientRect(),
      radius = rect.width / 2
    let x = (event.clientX - rect.left - radius) / radius,
      y = (event.clientY - rect.top - rect.height / 2) / radius
    const length = Math.hypot(x, y),
      max = Math.max(1, length)
    x /= max
    y /= max
    const deadzone = Number($<HTMLSelectElement>('#deadzone').value)
    const scale =
      length <= deadzone ? 0 : (Math.min(length, 1) - deadzone) / (1 - deadzone) / Math.min(length, 1)
    pad.setStick(el.dataset.stick as 'left' | 'right', x * scale, y * scale)
    el.querySelector<HTMLElement>('.knob')!.style.transform = `translate(${x * 35}%, ${y * 35}%)`
  }
  el.addEventListener('pointerdown', (event) => {
    if (!controller.connected || dialog.open || pointer !== undefined) return
    event.preventDefault()
    pointer = event.pointerId
    el.setPointerCapture(pointer)
    el.classList.add('pressed')
    active.set(pointer, stop)
    if (el.dataset.button) pad.setButton(el.dataset.button as Parameters<typeof pad.setButton>[0], true)
    if (el.dataset.trigger) triggerStart = event.clientY
    move(event)
  })
  el.addEventListener('pointermove', move)
  const end = (event: PointerEvent) => {
    if (pointer === event.pointerId) {
      active.delete(event.pointerId)
      stop()
    }
  }
  el.addEventListener('pointerup', end)
  el.addEventListener('pointercancel', end)
  el.addEventListener('lostpointercapture', end)
})
const params = new URLSearchParams(location.hash.slice(1))
const code = params.get('code')
if (code && /^\d{6}$/.test(code)) {
  history.replaceState(null, '', location.pathname + location.search)
  $<HTMLInputElement>('#code').value = code
  void connect(code, params.get('invite') ?? undefined)
}
