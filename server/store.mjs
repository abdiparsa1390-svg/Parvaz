import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Desktop builds (Electron) point these to the user's AppData folder so data persists.
export const DATA_DIR = process.env.PARVAZ_DATA_DIR
  ? path.resolve(process.env.PARVAZ_DATA_DIR)
  : path.join(__dirname, 'data');
export const WORKSPACE_DIR = process.env.PARVAZ_WORKSPACE_DIR
  ? path.resolve(process.env.PARVAZ_WORKSPACE_DIR)
  : path.join(__dirname, 'workspace');
const FILE = path.join(DATA_DIR, 'store.json');

const DEFAULT_STORE = { keys: {}, baseUrls: {}, accountIds: {}, modelOrder: { mode: 'auto', order: [] }, modelWaitSec: 7 };

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
}

export function getStore() {
  ensureDirs();
  try {
    if (fs.existsSync(FILE)) {
      const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      const order = data.modelOrder && typeof data.modelOrder === 'object' ? data.modelOrder : {};
      const waitNum = Number(data.modelWaitSec);
      return {
        ...DEFAULT_STORE,
        ...data,
        keys: data.keys || {},
        baseUrls: data.baseUrls || {},
        accountIds: data.accountIds || {},
        modelOrder: {
          mode: order.mode === 'manual' ? 'manual' : 'auto',
          order: Array.isArray(order.order) ? order.order.filter((x) => typeof x === 'string') : [],
        },
        modelWaitSec: Number.isFinite(waitNum) && waitNum > 0 ? Math.min(120, Math.max(2, Math.round(waitNum))) : 7,
      };
    }
  } catch {
    // ignore corrupted file and fall back to defaults
  }
  return { ...DEFAULT_STORE, keys: {}, baseUrls: {}, accountIds: {}, modelOrder: { mode: 'auto', order: [] }, modelWaitSec: 7 };
}

export function saveStore(store) {
  ensureDirs();
  fs.writeFileSync(FILE, JSON.stringify(store, null, 2), 'utf8');
}
