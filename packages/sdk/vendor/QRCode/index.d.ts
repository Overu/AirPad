declare class QRCode {
  constructor(version: number, level: number)
  addData(text: string): void
  make(): void
  getModuleCount(): number
  isDark(row: number, column: number): boolean
}
export = QRCode
