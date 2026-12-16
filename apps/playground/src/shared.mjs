const el = (id) => document.getElementById(id)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const report = (id, message, style = '') => {
  const node = el(id)
  if (node.textContent !== message) node.textContent = message
  node.className = 'connection ' + style
}
const feelNames = { fast: '极速', balanced: '均衡', predict: '预测' }
const feelText = {
  fast: '不加平滑，响应最快',
  balanced: '慢速防抖，快速跟随',
  predict: '快速跟随，急停时抑制过冲'
}

function explain(error) {
  if (error.status === 429) return '尝试次数过多，请稍后重试'
  if (error.status === 409) return '房间已满、已锁定或配对码已使用'
  if ([403, 404].includes(error.status)) return '配对码无效、已使用或已过期'
  if (error.message === 'Pairing expired') return '配对码已过期，请重新配对'
  if (error.message === 'Pairing declined') return '已拒绝连接，请重新配对'
  return '连接失败，请检查网络和 WebRTC 支持'
}
function iceServers() {
  const url = document.querySelector?.('meta[name=stun]')?.content
  return url ? [{ urls: url }] : undefined
}
export { iceServers, el, wait, report, feelNames, feelText, explain }
