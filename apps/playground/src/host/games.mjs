const clamp = (n, min, max) => Math.min(max, Math.max(min, Number.isFinite(n) ? n : 0))
const colors = ['#ff5364', '#4e8fff', '#f6b94f', '#56ccac', '#bb86fc', '#ff87bc', '#6dcfea', '#f38d56']
const obstacles = [
  [0.34, 0.36, 0.065],
  [0.65, 0.35, 0.075],
  [0.48, 0.67, 0.08],
  [0.78, 0.7, 0.05]
]
const track = { left: 300, right: 700, cy: 310, radius: 180, half: 72 }

export function raceDistance(x, y) {
  return Math.hypot(x - clamp(x, track.left, track.right), y - track.cy)
}
export function createRaceState(i = 0) {
  return {
    x: 548 + Math.floor(i / 2) * 53,
    y: 465 + (i % 2) * 60,
    angle: Math.PI,
    speed: 0,
    laps: 0,
    checkpoint: 0
  }
}
export function stepRace(v, state, dt) {
  dt = clamp(dt, 0, 0.05)
  const valid =
    Number.isFinite(state?.steering) && Number.isFinite(state?.throttle) && Number.isFinite(state?.brake)
  if (!valid) {
    v.speed = 0
    return
  }
  const steer = clamp(state.steering, -1, 1),
    throttle = clamp(state.throttle, 0, 1),
    brake = clamp(state.brake, 0, 1)
  const offroad = Math.abs(raceDistance(v.x, v.y) - track.radius) > track.half
  v.speed = clamp(
    v.speed + (throttle * 190 - brake * 300 - (offroad ? 135 : 45)) * dt,
    0,
    offroad ? 80 : 190
  )
  v.angle += steer * dt * Math.min(2.4, 0.5 + v.speed / 65)
  const oldX = v.x
  v.x += Math.cos(v.angle) * v.speed * dt
  v.y += Math.sin(v.angle) * v.speed * dt
  v.x = clamp(v.x, 25, 975)
  v.y = clamp(v.y, 25, 595)
  if (v.checkpoint === 0 && v.x < 300 && v.y < 310) v.checkpoint = 1
  if (v.checkpoint === 1 && v.x > 700 && v.y < 310) v.checkpoint = 2
  if (
    v.checkpoint === 2 &&
    oldX > 500 &&
    v.x <= 500 &&
    v.y > 310 &&
    Math.abs(raceDistance(v.x, v.y) - track.radius) <= track.half + 20
  ) {
    v.laps++
    v.checkpoint = 0
  }
}
export function createTiltState(i = 0) {
  return { x: 120 + (i % 4) * 52, y: 120 + Math.floor(i / 4) * 55, vx: 0, vy: 0, score: 0 }
}
export function stepTilt(v, state, dt) {
  dt = clamp(dt, 0, 0.05)
  if (!Number.isFinite(state?.x) || !Number.isFinite(state?.y)) {
    v.vx = 0
    v.vy = 0
    return
  }
  v.vx = (v.vx + clamp(state.x, -1, 1) * 220 * dt) * Math.pow(0.36, dt)
  v.vy = (v.vy + clamp(state.y, -1, 1) * 220 * dt) * Math.pow(0.36, dt)
  v.x = clamp(v.x + v.vx * dt, 49, 951)
  v.y = clamp(v.y + v.vy * dt, 49, 571)
  for (const [x, y, r] of obstacles) {
    const dx = v.x - x * 1000,
      dy = v.y - y * 620,
      d = Math.hypot(dx, dy),
      min = r * 620 + 14
    if (d < min) {
      const nx = d > 0.001 ? dx / d : 1,
        ny = d > 0.001 ? dy / d : 0
      v.x = x * 1000 + nx * min
      v.y = y * 620 + ny * min
      const dot = v.vx * nx + v.vy * ny
      if (dot < 0) {
        v.vx -= 1.5 * dot * nx
        v.vy -= 1.5 * dot * ny
      }
    }
  }
  if (Math.hypot(v.x - 875, v.y - 500) < 33) {
    v.score++
    v.x = v.startX ?? 120
    v.y = v.startY ?? 120
    v.vx = 0
    v.vy = 0
  }
}
function capsule(ctx) {
  ctx.beginPath()
  ctx.moveTo(track.left, track.cy - track.radius)
  ctx.lineTo(track.right, track.cy - track.radius)
  ctx.arc(track.right, track.cy, track.radius, -Math.PI / 2, Math.PI / 2)
  ctx.lineTo(track.left, track.cy + track.radius)
  ctx.arc(track.left, track.cy, track.radius, Math.PI / 2, Math.PI * 1.5)
  ctx.closePath()
}
function raceTrack(ctx) {
  ctx.fillStyle = '#dcefe4'
  ctx.beginPath()
  ctx.roundRect(0, 0, 1000, 620, 36)
  ctx.fill()
  ctx.save()
  ctx.clip()
  // Mown grass, shaded tree clusters and two small grandstands.
  for (let x = -600; x < 1000; x += 88) {
    ctx.fillStyle = '#77bd9d12'
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x + 44, 0)
    ctx.lineTo(x + 664, 620)
    ctx.lineTo(x + 620, 620)
    ctx.fill()
  }
  for (const [x, y] of [
    [52, 60],
    [924, 76],
    [57, 545],
    [935, 552],
    [265, 291],
    [711, 290],
    [102, 37],
    [862, 575]
  ]) {
    for (let i = 0; i < 5; i++) {
      const cx = x + Math.cos(i * 2.3) * i * 9,
        cy = y + Math.sin(i * 2.3) * i * 7,
        r = 10 + i
      for (const [dx, dy, scale, fill] of [
        [3, 5, 1.04, '#37785842'],
        [0, 0, 1, i % 2 ? '#499b77' : '#65b48a'],
        [-3, -3, 0.63, i % 2 ? '#6fc393' : '#8dce98']
      ]) {
        ctx.fillStyle = fill
        ctx.beginPath()
        ctx.arc(cx + dx, cy + dy, r * scale, 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }
  for (const [x, y] of [
    [360, 17],
    [460, 17],
    [560, 17],
    [365, 577],
    [465, 577],
    [565, 577]
  ]) {
    ctx.fillStyle = '#67888a'
    ctx.fillRect(x, y, 85, 25)
    for (let i = 0; i < 12; i++)
      for (let j = 0; j < 3; j++) {
        ctx.fillStyle = ['#ffe2a4', '#cadfe6', '#fff', '#f18173', '#9bb6ea'][(i * i + j + x) % 5]
        ctx.fillRect(x + 3 + i * 6.7, y + 3 + j * 7, 5, 5)
      }
  }
  ctx.restore()
  capsule(ctx)
  ctx.strokeStyle = '#fff'
  ctx.lineWidth = 158
  ctx.stroke()
  ctx.strokeStyle = '#e86a64'
  ctx.setLineDash([16, 16])
  ctx.lineWidth = 156
  ctx.stroke()
  ctx.setLineDash([])
  ctx.strokeStyle = '#334959'
  ctx.lineWidth = 144
  ctx.stroke()
  ctx.strokeStyle = '#d7e0da'
  ctx.lineWidth = 2
  ctx.setLineDash([13, 16])
  ctx.stroke()
  ctx.setLineDash([])
  for (let y = 0; y < 12; y++)
    for (let x = 0; x < 2; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#253742' : '#fff'
      ctx.fillRect(498 + x * 8, track.cy + track.radius - track.half + y * 12, 8, 12)
    }
  ctx.strokeStyle = '#ffffff42'
  ctx.lineWidth = 2
  for (let i = 0; i < 8; i++) {
    const { x, y } = createRaceState(i)
    ctx.beginPath()
    ctx.moveTo(x + 15, y - 14)
    ctx.lineTo(x - 20, y - 14)
    ctx.lineTo(x - 20, y + 14)
    ctx.lineTo(x + 15, y + 14)
    ctx.stroke()
  }
  ctx.fillStyle = '#377760'
  ctx.font = '700 28px system-ui'
  ctx.textAlign = 'center'
  ctx.fillText('AirPad Circuit', 500, 300)
  ctx.font = '15px system-ui'
  ctx.fillStyle = '#5b9270'
  ctx.fillText('顺时针行驶 · 通过起点计圈', 500, 328)
  ctx.fillStyle = '#d9e5e1'
  ctx.font = '700 25px system-ui'
  ctx.fillText('←', 380, 492)
  ctx.fillText('→', 620, 138)
  ctx.fillText('↑', 120, 317)
  ctx.fillText('↓', 880, 317)
}
function tiltBoard(ctx) {
  ctx.fillStyle = '#deefea'
  ctx.beginPath()
  ctx.roundRect(20, 20, 960, 580, 35)
  ctx.fill()
  ctx.fillStyle = '#f5fbf8'
  ctx.beginPath()
  ctx.roundRect(38, 38, 924, 544, 25)
  ctx.fill()
  ctx.setLineDash([3, 14])
  ctx.strokeStyle = '#cae7d6'
  ctx.lineWidth = 5
  ctx.beginPath()
  ctx.moveTo(120, 120)
  ctx.bezierCurveTo(150, 500, 720, 130, 875, 500)
  ctx.stroke()
  ctx.setLineDash([])
  for (const [x, y, r] of obstacles) {
    ctx.beginPath()
    ctx.arc(x * 1000, y * 620, r * 620, 0, Math.PI * 2)
    const glow = ctx.createLinearGradient(0, y * 620 - r * 620, 0, y * 620 + r * 620)
    glow.addColorStop(0, '#9ed9cd')
    glow.addColorStop(1, '#509e99')
    ctx.shadowColor = '#27596044'
    ctx.shadowBlur = 7
    ctx.shadowOffsetY = 5
    ctx.fillStyle = glow
    ctx.fill()
    ctx.shadowBlur = ctx.shadowOffsetY = 0
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 5
    ctx.stroke()
  }
  ctx.beginPath()
  ctx.arc(875, 500, 33, 0, Math.PI * 2)
  ctx.fillStyle = '#e4fbac'
  ctx.fill()
  ctx.strokeStyle = '#64b278'
  ctx.lineWidth = 4
  ctx.stroke()
  ctx.fillStyle = '#378c5c'
  ctx.textAlign = 'center'
  ctx.font = '700 15px system-ui'
  ctx.fillText('终点', 875, 505)
  ctx.fillStyle = '#45736f'
  ctx.fillText('起点', 120, 73)
}
function label(ctx, v, name) {
  ctx.font = '600 12px system-ui'
  const text = String(name).slice(0, 12),
    w = ctx.measureText(text).width + 12
  ctx.fillStyle = '#233845'
  ctx.beginPath()
  ctx.roundRect(v.x - w / 2, v.y - 33, w, 17, 8)
  ctx.fill()
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'center'
  ctx.fillText(text, v.x, v.y - 21)
}
function car(ctx, v, color) {
  ctx.save()
  ctx.translate(v.x, v.y)
  ctx.rotate(v.angle)
  ctx.fillStyle = 'rgba(20,35,45,.22)'
  ctx.beginPath()
  ctx.roundRect(-14, -6, 32, 18, 5)
  ctx.fill()
  ctx.fillStyle = '#18252d'
  for (const x of [-10, 7]) for (const y of [-11, 8]) ctx.fillRect(x, y, 8, 4)
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(-15, -9, 30, 18, 6)
  ctx.fill()
  ctx.fillStyle = '#b9e3eb'
  ctx.fillRect(1, -6, 5, 12)
  ctx.fillStyle = '#fff2bc'
  ctx.fillRect(12, -6, 3, 4)
  ctx.fillRect(12, 2, 3, 4)
  ctx.restore()
}
export function createGame(scene) {
  if (!['race', 'tilt'].includes(scene)) throw new Error('Unknown game scene')
  let vehicles = new Map(),
    previous = 0
  function reset() {
    vehicles = new Map()
    previous = 0
  }
  function draw(ctx, width, height, players, now) {
    const dt = previous ? clamp((now - previous) / 1000, 0, 0.05) : 0
    previous = now
    const w = Math.max(1, width),
      h = Math.max(1, height)
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = '#f4f7f6'
    ctx.fillRect(0, 0, w, h)
    const scale = Math.max(0.01, Math.min((w - 32) / 1000, (h - 150) / 620)),
      ox = (w - 1000 * scale) / 2,
      oy = 75 + Math.max(0, (h - 150 - 620 * scale) / 2)
    ctx.save()
    ctx.translate(ox, oy)
    ctx.scale(scale, scale)
    const list = players.slice(0, 8),
      active = new Set(list.map((p) => p.id))
    for (const id of vehicles.keys()) if (!active.has(id)) vehicles.delete(id)
    if (scene === 'race') raceTrack(ctx)
    else tiltBoard(ctx)
    list.forEach((p, i) => {
      let v = vehicles.get(p.id)
      if (!v) {
        v = scene === 'race' ? createRaceState(i) : createTiltState(i)
        v.startX = v.x
        v.startY = v.y
        vehicles.set(p.id, v)
      }
      const color = p.color || colors[i]
      if (scene === 'race') {
        stepRace(v, p.state, dt)
        car(ctx, v, color)
      } else {
        stepTilt(v, p.state, dt)
        ctx.beginPath()
        ctx.arc(v.x + 2, v.y + 3, 14, 0, 7)
        ctx.fillStyle = 'rgba(20,35,45,.2)'
        ctx.fill()
        const g = ctx.createRadialGradient(v.x - 5, v.y - 6, 1, v.x, v.y, 16)
        g.addColorStop(0, '#fff')
        g.addColorStop(0.3, color)
        g.addColorStop(1, '#304759')
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(v.x, v.y, 14, 0, 7)
        ctx.fill()
        ctx.strokeStyle = '#fff'
        ctx.lineWidth = 2
        ctx.stroke()
      }
      label(ctx, v, p.name || p.id.slice(0, 4))
    })
    ctx.restore()
    ctx.fillStyle = '#203044'
    ctx.textAlign = 'left'
    ctx.font = '700 16px system-ui'
    ctx.fillText(scene === 'race' ? '圈数' : '得分', 20, h - 32)
    ctx.font = '12px system-ui'
    ctx.fillStyle = '#627487'
    ctx.fillText(
      !list.length
        ? '等待设备加入'
        : list
            .map((p) => {
              const v = vehicles.get(p.id)
              return `${p.name || p.id.slice(0, 4)} ${scene === 'race' ? v.laps + ' 圈' : v.score + ' 分'}`
            })
            .join('  ·  '),
      20,
      h - 12,
      w - 40
    )
  }
  return { draw, reset }
}
