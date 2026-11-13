// 带退出码的错误类型：任何模块抛出后由 cli 统一映射到 EXIT。
import { EXIT } from './consts.mjs';

export class PatchError extends Error {
  constructor(message, code = EXIT.VALIDATE, detail = null) {
    super(message);
    this.name = 'PatchError';
    this.code = code;
    this.detail = detail;
  }
}

export const usageError = (m, d) => new PatchError(m, EXIT.USAGE, d);
export const gateError = (m, d) => new PatchError(m, EXIT.GATE, d);
export const anchorError = (m, d) => new PatchError(m, EXIT.ANCHOR, d);
export const validateError = (m, d) => new PatchError(m, EXIT.VALIDATE, d);
export const envError = (m, d) => new PatchError(m, EXIT.ENV, d);
