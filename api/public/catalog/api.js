/** JSON client for /admin/api; reads ADMIN_TOKEN from the shared page input on every call, never stores it. */
export function createAdminApi(tokenInput, fetchImpl = fetch) {
  return async function request(path, method = 'GET', body) {
    if (!tokenInput.reportValidity()) throw new Error('請先輸入管理金鑰');
    const headers = { Authorization: 'Bearer ' + tokenInput.value.trim() };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetchImpl('/admin/api/' + path, {
      method, headers, cache: 'no-store', body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 204) return undefined;
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || '請求失敗（HTTP ' + response.status + '）');
    return result;
  };
}
