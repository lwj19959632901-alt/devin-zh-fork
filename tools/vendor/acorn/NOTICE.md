# 第三方组件来源声明：acorn

| 项 | 值 |
|---|---|
| 组件 | `acorn`（JavaScript 解析器） |
| 版本 | **8.19.0** |
| 上游 | https://github.com/acornjs/acorn |
| License | MIT（见同目录 `LICENSE`，Copyright (C) 2012-2022 by various contributors） |
| 本仓落点 | `src/vendor/acorn/`（`acorn.mjs`、`acorn.js` 及同版本 `LICENSE`） |
| 用途 | 注入后语法门禁（`sourceType:"module"`），只在子进程里 `parse`，不执行被解析代码 |

## 复制来源（如实记录）

DESIGN v3 指定的来源路径是 `recon/upstream/node_modules/acorn`。实际落盘时该目录**不存在**（`recon/upstream` 是 `git clone --depth 1` 的裸源码树，未安装依赖）。

本仓因此从本机既有安装复制同版本包：

```
{{LOCAL_PATH}}
md5 4df9da441befcd43cd9c9a4eda49d0d5
```

## 完整性

| 文件 | sha256 |
|---|---|
| `src/vendor/acorn/dist/acorn.mjs` | 见 `dict/dict-manifest.json` 的 `vendor` 段（构建时计算） |
| `src/vendor/acorn/dist/acorn.js` | 同上 |

`src/vendor/acorn/package.json` 保留上游原样（`version: 8.19.0`、`license: MIT`），不做改写；本目录不含任何上游之外的新增代码。
