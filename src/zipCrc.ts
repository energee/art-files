const table = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});

/** ZIP CRC-32, starting at zero. Pass the result into the next chunk. */
export function updateZipCrc(crc: number, chunk: Uint8Array): number {
  let value = ~crc;
  for (const byte of chunk) value = (value >>> 8) ^ table[(value ^ byte) & 255];
  return ~value >>> 0;
}
