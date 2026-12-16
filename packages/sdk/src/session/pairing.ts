import QRCode from '../../vendor/QRCode/index.js'
import type { Pairing, Room } from '../contracts.js'

export function pairing(room: Room, controllerUrl: string, group = false): Pairing {
  const url = new URL(controllerUrl, globalThis.location?.href)
  const fragment = new URLSearchParams({ code: room.code })
  if (group) fragment.set('group', '1')
  if (room.invite) fragment.set('invite', room.invite)
  url.hash = fragment.toString()
  return {
    ...room,
    url: url.href,
    drawQR(canvas) {
      const code = new QRCode(0, 0)
      code.addData(url.href)
      code.make()
      const pixels = 10,
        size = code.getModuleCount()
      canvas.width = canvas.height = (size + 8) * pixels
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = '#151921'
      for (let y = 0; y < size; y++)
        for (let x = 0; x < size; x++) {
          if (code.isDark(y, x)) ctx.fillRect((x + 4) * pixels, (y + 4) * pixels, pixels, pixels)
        }
    }
  }
}

export function showPairing(room: Pairing, cancel: () => void) {
  const dialog = document.createElement('dialog')
  dialog.style.cssText =
    'border:0;border-radius:22px;text-align:center;padding:24px;font:16px system-ui;color:#191c22'
  const canvas = document.createElement('canvas')
  room.drawQR(canvas)
  canvas.style.cssText = 'width:min(65vw,256px);display:block;margin:auto'
  const title = document.createElement('strong')
  title.textContent = '用手机扫码连接 Host'
  const code = document.createElement('p')
  code.textContent = '配对码 ' + room.code
  const button = document.createElement('button')
  button.textContent = '取消'
  button.onclick = dialog.oncancel = cancel
  dialog.append(title, canvas, code, button)
  document.body.append(dialog)
  dialog.showModal()
  return () => dialog.remove()
}
