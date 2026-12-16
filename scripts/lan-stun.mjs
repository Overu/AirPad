// Local preview only. Reply to a STUN Binding request on the selected private subnet.
// RFC 8489 §14.2, IPv4 XOR-MAPPED-ADDRESS. No forwarding or relay.
const ipv4 = (address) => address.split('.').reduce((n, octet) => n * 256 + Number(octet), 0)
const cookie = 0x2112a442
export function bindingResponse(request, peer, address, netmask) {
  if ((ipv4(peer.address) & ipv4(netmask)) !== (ipv4(address) & ipv4(netmask))) return
  if (
    request.length < 20 ||
    request.length > 512 ||
    request.length % 4 ||
    request.readUInt16BE(0) !== 1 ||
    request.readUInt16BE(2) !== request.length - 20 ||
    request.readUInt32BE(4) !== cookie
  )
    return
  const response = Buffer.alloc(32)
  response.writeUInt16BE(0x101, 0)
  response.writeUInt16BE(12, 2)
  request.copy(response, 4, 4, 20)
  response.writeUInt16BE(0x20, 20)
  response.writeUInt16BE(8, 22)
  response[25] = 1
  response.writeUInt16BE(peer.port ^ (cookie >>> 16), 26)
  response.writeUInt32BE((ipv4(peer.address) ^ cookie) >>> 0, 28)
  return response
}
