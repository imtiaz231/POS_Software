/* All pages talk to the server through this file. It now works offline too (see ./offline). */
import { route, routeBlob } from './offline/router';
export { ApiError, getToken, setToken } from './http';

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  return route<T>(path, opts);
}
export const apiBlob = (path: string): Promise<Blob> => routeBlob(path);
