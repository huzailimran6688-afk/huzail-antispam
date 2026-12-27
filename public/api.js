export class ApiError extends Error {
  constructor(message, { status = 0, code = 'REQUEST_FAILED' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function messageForStatus(status) {
  if (status === 404) return 'The requested item was not found.';
  if (status === 413) return 'The upload is larger than the configured limit.';
  if (status >= 500) return 'The engine hit an error while handling the request.';
  return 'The engine could not complete the request.';
}

async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers ?? {}) },
    });
  } catch {
    throw new ApiError('Could not reach the engine. Check that the server is still running on this address.', { code: 'NETWORK_ERROR' });
  }
  let payload = null;
  const text = await response.text();
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    throw new ApiError(payload?.error?.message || messageForStatus(response.status), {
      status: response.status,
      code: payload?.error?.code || 'REQUEST_FAILED',
    });
  }
  if (payload === null) throw new ApiError('The engine returned a response that was not readable JSON.', { status: response.status, code: 'BAD_RESPONSE' });
  return payload;
}

export const api = {
  health() {
    return request('/api/health');
  },
  meta() {
    return request('/api/meta');
  },
  library({ kind = null, q = '' } = {}) {
    const params = new URLSearchParams();
    if (kind && kind !== 'all') params.set('kind', kind);
    if (q) params.set('q', q);
    const query = params.toString();
    return request(`/api/library${query ? `?${query}` : ''}`);
  },
  item(label) {
    return request(`/api/library/${encodeURIComponent(label)}`);
  },
  scans(limit = 30) {
    return request(`/api/scans?limit=${encodeURIComponent(limit)}`);
  },
  remove(label) {
    return request(`/api/library/${encodeURIComponent(label)}`, { method: 'DELETE' });
  },
  scanFile(file, { interval = null, register = true, onProgress = null, onUploaded = null } = {}) {
    return new Promise((resolve, reject) => {
      const params = new URLSearchParams({ filename: file.name || 'unnamed' });
      if (interval !== null && interval !== undefined && interval !== '') params.set('interval', String(interval));
      if (register === false) params.set('register', 'false');
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/scan?${params.toString()}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.responseType = 'text';
      let uploadFinished = false;
      const markUploaded = () => {
        if (uploadFinished) return;
        uploadFinished = true;
        onUploaded?.();
      };
      if (xhr.upload && onProgress) {
        xhr.upload.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) onProgress(Math.min(1, event.loaded / event.total));
        };
      }
      xhr.upload.onload = markUploaded;
      xhr.onerror = () => reject(new ApiError('Could not reach the engine. Check that the server is still running on this address.', { code: 'NETWORK_ERROR' }));
      xhr.onabort = () => reject(new ApiError('The scan request was cancelled.', { code: 'ABORTED' }));
      xhr.onload = () => {
        let payload = null;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          payload = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && payload) {
          resolve(payload);
          return;
        }
        reject(new ApiError(payload?.error?.message || messageForStatus(xhr.status), {
          status: xhr.status,
          code: payload?.error?.code || 'SCAN_FAILED',
        }));
      };
      xhr.send(file);
    });
  },
};
