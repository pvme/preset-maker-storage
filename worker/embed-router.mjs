const prefix = '/preset-maker-storage/embeds/';
const idPattern = /^[A-Za-z0-9_-]{1,160}$/;
const hashPattern = /^[a-f0-9]{64}$/;

export function pagesSupersedes(record, pointer) {
  if (!record?.current) return false;
  if (Number.isSafeInteger(record.sourceOrder) && Number.isSafeInteger(pointer.sourceOrder)) {
    return record.sourceOrder > pointer.sourceOrder || (record.sourceOrder === pointer.sourceOrder && Boolean(record.sourceCommit)
      && record.sourceCommit === pointer.sourceCommit && Boolean(record.sourceRevision) && record.sourceRevision === pointer.sourceRevision);
  }
  // Legacy records are only equivalent when their actual source matches.
  // Equal timestamps/zero sequences never establish version ordering.
  return Boolean(record.sourceRevision && record.sourceRevision === pointer.sourceRevision);
}

export async function routeEmbed(request, env, fetchResource = fetch) {
  const incoming = new URL(request.url);
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method not allowed', { status: 405 });
  if (!incoming.pathname.startsWith(prefix)) return new Response('Not found', { status: 404 });
  const relative = incoming.pathname.slice(prefix.length);
  const image = /^images\/(?:([A-Za-z0-9_-]{1,160})\/)?[a-f0-9]{64}\.webp$/.exec(relative);
  const match = /^([A-Za-z0-9_-]{1,160})(?:\/(7x4|4x7))?(?:\/(?:index\.html)?)?$/.exec(relative);
  const status = /^([A-Za-z0-9_-]{1,160})\/status\.json$/.exec(relative);
  if (!image && !match && !status) return new Response('Not found', { status: 404 });
  const pagePath = match ? `${match[1]}/${match[2] ? `${match[2]}/` : ''}` : relative;
  const pages = new URL(pagePath, env.PAGES_EMBED_ORIGIN);
  const get = async (url, method = request.method, immutable = false) => {
    try {
      return await fetchResource(url, { method, redirect: 'manual', signal: AbortSignal.timeout(8000),
        ...(immutable ? { cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 31536000, '300-599': -1 } } }
          : { cache: 'no-store', cf: { cacheTtlByStatus: { '100-599': -1 } } }) });
    } catch { return new Response('Origin unavailable', { status: 503 }); }
  };
  const deliver = response => {
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    // Owned images must pass the deletion tombstone check on every browser
    // request. Their successful immutable origin fetch is still edge-cached.
    headers.set('Cache-Control', image && response.ok && !image[1] ? 'public, max-age=31536000, immutable' : 'no-store');
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers });
  };
  const fail = () => new Response('Publication temporarily unavailable', { status: 503 });
  const fallback = async original => {
    const response = await get(pages, request.method, Boolean(image));
    return response.ok || original.status === 404 ? response : original;
  };
  const json = async response => { try { return response.ok ? await response.json() : null; } catch { return null; } };
  if (image) {
    if (image[1]) {
      const pointer = await get(new URL(`pointers/${image[1]}.json`, env.GCS_EMBED_ORIGIN), 'GET');
      const record = await json(pointer);
      if (record?.deleted) return deliver(new Response('Preset deleted', { status: 410 }));
      if (!pointer.ok && pointer.status !== 404) return deliver(await fallback(fail()));
    }
    const response = await get(new URL(relative, env.GCS_EMBED_ORIGIN), request.method, true);
    return deliver(response.ok ? response : await fallback(response));
  }
  const id = (match || status)[1];
  if (!idPattern.test(id)) return new Response('Not found', { status: 404 });
  const pointerResponse = await get(new URL(`pointers/${id}.json`, env.GCS_EMBED_ORIGIN), 'GET');
  const pointer = await json(pointerResponse);
  if (!pointer && pointerResponse.status !== 404) return deliver(await fallback(fail()));
  let fallbackPage;
  if (!pointer && !status) {
    fallbackPage = await get(pages);
    if (fallbackPage.ok) return deliver(fallbackPage);
  }
  const pagesStatus = pointer || status ? await json(await get(new URL(`${id}/status.json`, env.PAGES_EMBED_ORIGIN), 'GET')) : null;
  if (status || !pointer || pointer.deleted) {
    const state = await json(await get(new URL(`states/${id}.json`, env.GCS_EMBED_ORIGIN), 'GET'));
    if (state?.state === 'pending' && state.deadlineAt <= Date.now()) { state.state = 'failed'; state.error = 'Publication retry window expired'; }
    const superseded = pagesStatus?.current && (Boolean(state?.sourceCommit) && pagesStatus.sourceCommit === state.sourceCommit
      || Number.isSafeInteger(pagesStatus.sourceOrder) && pagesStatus.sourceOrder > state?.sourceOrder);
    const newState = state && !superseded && (!pointer || state.sourceOrder > (pointer.sourceOrder || 0));
    if (newState && (state.state === 'failed' || state.state === 'pending')) {
      if (status) return deliver(Response.json(state, { status: state.state === 'failed' ? 503 : 202 }));
      if (pointer?.deleted) return deliver(Response.json(state, { status: state.state === 'failed' ? 503 : 202 }));
      const previous = fallbackPage || await get(pages);
      if (previous.ok) return deliver(previous);
      return deliver(Response.json(state, { status: state.state === 'failed' ? 503 : 202 }));
    }
  }
  if (pointer && pagesSupersedes(pagesStatus, pointer)) {
    const response = await get(pages);
    if (response.ok) return deliver(response);
    // A broken/incomplete Pages response must not hide a working GCP release.
  }
  if (pointer?.deleted) return deliver(new Response('Preset deleted', { status: 410 }));
  if (!pointer) return deliver(fallbackPage || await get(pages));
  if (!hashPattern.test(pointer.revision)) return deliver(await fallback(fail()));
  const file = status ? 'status.json' : match[2] ? `${match[2]}/index.html` : 'index.html';
  const key = pointer.schema === 2 ? `releases/${id}/${pointer.revision}/${file}` : `releases/${pointer.revision}/${id}/${file}`;
  const response = await get(new URL(key, env.GCS_EMBED_ORIGIN), status ? 'GET' : request.method);
  if (status && response.ok) {
    const record = await json(response);
    if (!record) return deliver(await fallback(fail()));
    return deliver(Response.json({ ...record, sourceCommit: pointer.sourceCommit, sourceOrder: pointer.sourceOrder }));
  }
  return deliver(response.ok ? response : await fallback(response));
}
export default { async fetch(request, env) {
  try { return await routeEmbed(request, env); }
  catch { return new Response('Publication temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
} };
