# PhotoZine

本地优先的个人杂志编辑器：把照片和文字排成可打印的私人杂志。

- 所有数据都保存在本地项目文件夹，不联网、无遥测
- 原图只读：`photos/` 里的字节永不改写，缩略图、预览图、打印档都是可丢弃缓存
- 版面与导出共用同一份实现，预览里看到的就是 PDF 里的结果

## 功能

- **项目**：新建、打开、保存；单实例与项目锁，抢锁失败降级只读并常驻提示
- **导入**：拖放导入、EXIF 方向摆正、HEIC 支持、重复哈希确认、缩略图生成
- **素材区**：虚拟滚动照片列表、排序、照片详情、重命名（文档与磁盘文件同步）
- **工作区**：A4 纵向/横向自由版面、手动加页；页面缩略图栏可跳页、拖拽调整页序；照片拖入后自由移动与等比缩放，描述可就地编辑（加粗、斜体、对齐、插入拍摄信息）
- **导出**：PDF 分档（屏幕 / 300DPI）、分批进度与取消、字体嵌入、导出前可查看元数据

## 技术栈

Electron 45 · React 19 · TypeScript（strict）· Zustand · zod · sharp · electron-vite · Vitest

## 环境要求

- Node.js ≥ 22（Vite 8 的运行时要求）
- Windows / macOS / Linux；当前主要在 Windows 上开发与验证
- `sharp`、`heic-decode` 等原生依赖只允许出现在主进程侧

## 快速开始

```bash
npm install
npm run dev
```

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发模式（渲染进程热更新） |
| `npm run build` | 构建主进程、preload 与渲染进程到 `out/` |
| `npm run check` | 类型检查 + ESLint + 全部单元测试 |
| `npm test` | 只跑单元测试（Vitest） |
| `npm run smoke` | 构建后用真实项目目录跑冒烟（CDP 驱动构建产物） |
| `npm run smoke:packaged` | 对打包产物跑冒烟 |
| `npm run dist` | 用 electron-builder 打包安装包 |
| `npm run proof` | 生成版面视觉稿 |
| `npm run fonts` | 生成内置可嵌入字体的子集 |

## 目录结构

```text
src/main      主进程：磁盘读写、项目锁、图像管线、PDF 导出
src/preload   类型化的 IPC 桥（contextIsolation，不暴露 Node）
src/renderer  React 编辑器：素材区、工作区、信息区
src/shared    跨进程共享：领域模型与 zod schema、版面唯一实现、IPC 契约
scripts/      冒烟、字体子集、版面视觉稿等脚本
```

## 数据模型

每个项目就是一个普通文件夹，`project.json` 是唯一事实来源：

- `project.json`：项目元数据、照片列表、页面与元素、项目级版面设置
- `photos/`：导入后的原图拷贝，只读
- `thumbnails/`、`derived/`、`export/`、`.tmp/`：可丢弃的缓存与产物，缺失即重建

契约与类型同源，定义在 `src/shared/domain/project/schema.ts`（zod schema 即类型来源）。

## 文档索引

- [总体设计稿](总体设计稿.md)：模块边界、契约、关键决策与取舍
- [需求文档（初稿）](需求文档（初稿）.md)：功能清单与验收口径
- [AGENTS.md](AGENTS.md)：开发规范与硬约束
- [交接-T7后开发.md](交接-T7后开发.md)：交接说明

## 开发约定

遵循 [AGENTS.md](AGENTS.md)：单一事实源与唯一写入口、TDD、中文产物、禁止在源码里硬编码阈值与凭据、开发中只跑相关测试。

## 许可

私有项目，未附带开源许可证。
