import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * 本地文件存储层（第九批，可复用）：文件落在服务器本地目录
 *   <UPLOADS_DIR 或 ../../uploads>/<<area>/<tenantId>/<uuid>.<ext>
 * blob_key 即相对路径（正斜杠）。部署/热更新不得覆盖该目录（见 deploy.sh 说明）。
 */
export function uploadsRoot(): string {
  return process.env.UPLOADS_DIR || path.join(__dirname, '../../uploads');
}

/** 保存二进制，返回 blob_key（相对路径）。 */
export function saveUpload(area: string, tenantId: string, ext: string, data: Buffer): string {
  const safeArea = area.replace(/[^a-z0-9_-]/gi, '');
  const key = `${safeArea}/${tenantId}/${crypto.randomUUID()}${ext}`;
  const abs = resolveUploadPath(key);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
  return key;
}

/** 把 blob_key 解析为绝对路径；越界（.. 等）抛错。 */
export function resolveUploadPath(key: string): string {
  const root = uploadsRoot();
  const abs = path.resolve(root, key);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('文件路径不合法');
  return abs;
}

export function deleteUpload(key: string): void {
  try {
    fs.unlinkSync(resolveUploadPath(key));
  } catch {
    /* 文件不存在时忽略 */
  }
}

export function uploadExists(key: string): boolean {
  try {
    return fs.existsSync(resolveUploadPath(key));
  } catch {
    return false;
  }
}
