interface Env {
  BASIC_AUTH_USER?: string;
  BASIC_AUTH_PASS?: string;
}

interface EventContext {
  request: Request;
  next: () => Promise<Response>;
  env: Env;
}

export async function onRequest(context: EventContext): Promise<Response> {
  const { request, next, env } = context;

  const targetUser = env?.BASIC_AUTH_USER || 'radi';
  const targetPass = env?.BASIC_AUTH_PASS || 'byte';

  const authHeader = request.headers.get('Authorization');

  if (authHeader) {
    const [scheme, encoded] = authHeader.split(' ');
    if (scheme && scheme.toLowerCase() === 'basic' && encoded) {
      try {
        const decoded = atob(encoded);
        const [username, ...passwordParts] = decoded.split(':');
        const password = passwordParts.join(':');

        if (username === targetUser && password === targetPass) {
          return next();
        }
      } catch {
        // Fall through to 401 on malformed base64
      }
    }
  }

  return new Response('Access denied: Authentication required.', {
    status: 401,
    headers: {
      'WWW-Authenticate': 'Basic realm="MMGA Access Required"',
    },
  });
}
