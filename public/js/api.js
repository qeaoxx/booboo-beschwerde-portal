export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const GENERIC = 'Da ist etwas schiefgelaufen. Bitte versuch es noch einmal.';
const OFFLINE = 'Keine Verbindung. Prüf dein Internet und versuch es noch einmal.';

/** Ist der Zugang zum ganzen Portal abgelaufen, hilft nur die Anmeldeseite. */
function leaveIfLoggedOut(error) {
  if (error.code === 'portal_session') location.assign('/login');
  return error;
}

export async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined || body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined || body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(OFFLINE, 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw leaveIfLoggedOut(new ApiError(data?.error || GENERIC, response.status, data?.code));
  return data;
}

/** XMLHttpRequest, weil fetch keinen Fortschritt beim Hochladen meldet. */
export function upload(path, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', path);
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    request.addEventListener('load', () => {
      let data = null;
      try { data = JSON.parse(request.responseText); } catch { /* Unten als allgemeiner Fehler behandelt. */ }
      if (request.status >= 200 && request.status < 300 && data) resolve(data);
      else reject(new ApiError(data?.error || GENERIC, request.status, data?.code));
    });
    request.addEventListener('error', () => reject(new ApiError(OFFLINE, 0)));
    request.addEventListener('abort', () => reject(new ApiError(OFFLINE, 0)));
    request.send(formData);
  });
}
