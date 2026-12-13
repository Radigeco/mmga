interface Env {
  TURNSTILE_SECRET_KEY?: string;
}

interface EventContext {
  request: Request;
  env: Env;
}

interface SiteverifyResponse {
  success: boolean;
  'error-codes'?: string[];
}

export async function onRequestPost(context: EventContext): Promise<Response> {
  const { request, env } = context;
  const secret = env.TURNSTILE_SECRET_KEY;

  if (!secret) {
    return Response.json({ ok: false, error: 'Turnstile not configured' }, { status: 500 });
  }

  let token = '';
  try {
    const body = (await request.json()) as { token?: string };
    token = (body.token || '').trim();
  } catch {
    return Response.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  if (!token) {
    return Response.json({ ok: false, error: 'Missing token' }, { status: 400 });
  }

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) form.set('remoteip', ip);

  const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  const data = (await verifyRes.json()) as SiteverifyResponse;

  return Response.json({ ok: data.success === true, errors: data['error-codes'] ?? [] }, {
    status: data.success ? 200 : 403,
  });
}
