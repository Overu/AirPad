# 开发指南

本指南供获授权的协作者使用。请从仓库根目录运行命令，使用 .nvmrc 指定的 Node 版本和 npm 工作区。先运行 `npm ci`，再运行 `npm run verify`。

## 命名与品牌资产

- 产品名称写作 **AirPad**。界面、文档和无障碍文本统一使用此拼写。完整标志使用 [airpad.svg](apps/playground/src/brand/airpad.svg)，图标已充当首字母 A。页眉只显示标志，不附加副标题或版本号。仅需图标时使用 [airpad-icon.svg](apps/playground/src/brand/airpad-icon.svg)。
- 交互角色统一称为 Host（主机端）和 Controller（控制端）。描述扫码、握持和校准等具体操作时，可直接使用手机、电脑、屏幕等设备名称。
- npm 包使用 `@airpad/` 作用域。文件名和资源路径使用小写及连字符，例如 `airpad-icon.svg`。浏览器约定的文件名保留，例如 `apple-touch-icon.png`。
- SDK 类和类型使用 `AirPad`、`AirPadOptions`，浏览器全局对象使用 `AirPadSDK`。环境变量使用 `AIRPAD_` 前缀，WebRTC 协商字段使用 `airpad` 前缀和小驼峰命名，通道名使用 `airpad-` 前缀。

## 本地开发

- 修改 SDK 时在 `packages/sdk/src` 内按功能组织代码，公开 API 从 index.ts 导出。更新声明消费用例和 [接入指南](docs/guide.md)。
- Demo 通过 `@airpad/sdk` 导入。界面样式和玩法留在应用内。修改浏览器代码后重新执行构建或重启预览。
- 变更依赖时从根目录用 npm 的 `-w` 指定工作区，提交同一份根锁文件。不要提交生成物、密钥、开发证书和本地状态。
- 运行 `npm run format` 自动整理格式，使用 `npm run lint` 和 `npm run typecheck` 检查代码。vendor 目录保留第三方原貌。

## TypeScript 工作区

- 根目录的 `tsconfig.json` 只列出项目引用，`tsconfig.base.json` 保存通用编译选项。每个 TypeScript 工作区用自己的 `tsconfig.json` 声明源码范围和直接依赖，新增工作区时同步更新根项目引用。
- 库继承 `packages/tsconfig.base.json`，按 NodeNext 规则解析包并生成声明。应用继承 `apps/tsconfig.base.json`，使用 Bundler 解析，由 esbuild 生成浏览器代码。跨包导入通过 npm workspaces 和包的 `exports` 解析，不用 `paths` 指向其他包的源码。
- `npm run typecheck` 按引用顺序增量检查所有项目，并生成所需的库产物。单独检查一个工作区可用 `npm run typecheck -w @airpad/host`，它会先构建所依赖的 TypeScript 项目。

## 测试层次

1. 单包测试按工作区存放在 test 目录，可运行 `npm test -w @airpad/sdk`、`npm test -w @airpad/playground` 或 `npm test -w @airpad/signaling`。
2. 根目录 `npm test` 会重新构建并运行单元测试与 tests/integration 中的集成用例。调试时可以先 `npm run build`，再执行 `node --test tests/integration/groups.test.mjs`。
3. `npm run dev:browser` 启动本地 Wrangler。使用终端显示的地址打开以下页面，查看页面顶部或日志末尾的 PASS。浏览器需要可用的 WebRTC 连接环境，必要时设置 AIRPAD_STUN。测试只使用测试房间。
   - `/webrtc` 检查双向指令、并发设备、转发、隔离与重连。
   - `/demo` 用模拟传感器和实际页面检查指针、波纹及邀请。
   - `/play?scene=race` 和 `/play?scene=tilt` 检查模拟重力输入、手机横竖屏布局和触摸回中。
4. `npm run pack:sdk` 将本地包安装到工作区之外的临时目录，离线验证包内容、ESM、全局脚本以及严格类型声明。
5. 修改手势或权限相关逻辑后，用 `npm run lan` 在 iPhone Safari 验证授权、横竖屏、切到后台再恢复、双指操作和断线释放。模拟样本无法验证真机的传感器方向和手感。

## 合并检查

在变更说明中写清用户可见行为、兼容性、已运行的测试和未验证项。提交前执行 `npm run verify`。CI 只运行本地检查和 Worker 部署预检。浏览器与真机步骤需要单独记录。涉及权限或隐私的问题按 [安全说明](SECURITY.md) 处理。
