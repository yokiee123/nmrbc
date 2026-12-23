const origins = new Set(['https://nmrbc-briefer.vercel.app', 'https://nmrbc.vercel.app']);
export async function activate(request, client) {
  const origin = request.headers.get('origin');
  const headers = {
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': origins.has(origin) ? origin : 'https://nmrbc-briefer.vercel.app',
    'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  const reply = (status, result) => Response.json({ result }, { status, headers });
  if (origin && !origins.has(origin)) return reply(403, 'origin');
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return reply(405, 'method');
  if (
    !request.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
    Number(request.headers.get('content-length')) > 4096
  )
    return reply(400, 'invalid');
  let body;
  try {
    body = await request.json();
  } catch {
    return reply(400, 'invalid');
  }
  const { code, password } = body ?? {};
  if (typeof code !== 'string' || !/^[a-f0-9]{64}$/.test(code)) return reply(403, 'link');
  if (
    typeof password !== 'string' ||
    password.trim().length < 10 ||
    new TextEncoder().encode(password).length > 72
  )
    return reply(400, 'password');
  // Never log the payload, service credentials, claim, or the response from Auth.
  try {
    const { data: claim, error } = await client.rpc('briefer_claim_setup', { p_code: code });
    if (error) return reply(503, 'retry');
    if (!claim) return reply(403, 'link');
    const finish = (id) =>
      client.rpc('briefer_finish_setup', {
        p_code: code,
        p_claim: claim,
        p_user: id,
      });
    // Internal login alias only. No submitted contact address can be confirmed
    // or linked, and this function can never modify an existing user's password.
    const auth = await client.auth.admin.createUser({
      email: claim + '@briefer.nmrbc.invalid',
      password,
      email_confirm: true,
    });
    if (auth.error || !auth.data?.user?.id) {
      await finish(null);
      return auth.error?.code === 'weak_password' ? reply(400, 'password') : reply(503, 'retry');
    }
    const result = await finish(auth.data.user.id);
    if (result.error || result.data !== true) return reply(503, 'retry');
    return reply(200, 'active');
  } catch {
    return reply(503, 'retry');
  }
}
