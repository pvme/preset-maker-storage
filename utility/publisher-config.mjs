import { pathToFileURL } from 'node:url';

export async function readPublisher(url, fetchResource = fetch) {
  const response = await fetchResource(url, { cache: 'no-store', signal: AbortSignal.timeout(30000) });
  if (response.status === 404) return 'pages'; // Old backend predates the GCP trial.
  if (!response.ok) throw new Error('Publisher configuration unavailable');
  const record = await response.json();
  if (!['pages', 'gcp', 'filesystem'].includes(record.publisher)) throw new Error('Invalid publisher configuration');
  return record.publisher;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const publisher = await readPublisher(process.argv[2]);
  if (process.argv.includes('--require-pages') && publisher !== 'pages') throw new Error('Pages deployment was disabled');
  console.log(`mode=${publisher}`);
}
